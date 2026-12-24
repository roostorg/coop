import fc from 'fast-check';
import { assert, vi, type Mock } from 'vitest';

import createOrg from '../../test/fixtureHelpers/createOrg.js';
import { makeTransactionalTestWithFixture } from '../../test/harness/transactionalTest.js';
import { jsonParse, tryJsonParse } from '../../utils/encoding.js';
import { type CoopRequestQuery } from '../networkingService/index.js';
import type { HashBank } from './dbTypes.js';
import {
  HashBankService,
  HashBankUserError,
  HmaService,
  isClipEmbedding,
  type ExchangeInfo,
} from './index.js';

const MOCK_BANK: HashBank = {
  id: 1,
  name: 'test bank',
  hma_name: 'COOP_ORG1_TEST_BANK',
  description: 'desc',
  enabled_ratio: 1.0,
  org_id: 'org1',
  is_private: false,
  created_at: new Date(),
  updated_at: new Date(),
};

const SECRET = 'hunter2-super-secret';

const NCMEC_SCHEMA = {
  config_schema: { fields: [] },
  credentials_schema: {
    fields: [
      {
        name: 'user',
        type: 'string',
        required: true,
        default: null,
        help: '',
        choices: null,
      },
      {
        name: 'password',
        type: 'string',
        required: true,
        default: null,
        help: '',
        choices: null,
      },
    ],
  },
};

const NO_AUTH_SCHEMA = {
  config_schema: { fields: [] },
  credentials_schema: null,
};

type MockDbOpts = {
  // Makes inserts and updates reject.
  writesFail?: boolean;
  // hma_names already used by some bank, in any org.
  takenHmaNames?: string[];
};

/**
 * Minimal Kysely stand-in holding MOCK_BANK. Lookups apply their filters, so
 * a query only finds MOCK_BANK when it's scoped to MOCK_BANK's org.
 */
function makeMockKyselyPg(opts: MockDbOpts = {}) {
  const set = vi.fn();
  const makeChain = () => {
    let filters: Record<string, unknown> = {};
    const chain = {
      values: vi.fn().mockReturnThis(),
      returningAll: vi.fn().mockReturnThis(),
      executeTakeFirstOrThrow: opts.writesFail
        ? vi.fn().mockRejectedValue(new Error('write failed'))
        : vi.fn().mockResolvedValue(MOCK_BANK),
      selectAll: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      where: vi.fn((col: string, _op: string, val: unknown) => {
        filters = { ...filters, [col]: val };
        return chain;
      }),
      executeTakeFirst: vi.fn(async () => {
        if ('hma_name' in filters) {
          const hmaName = String(filters.hma_name);
          return hmaName === MOCK_BANK.hma_name ||
            (opts.takenHmaNames ?? []).includes(hmaName)
            ? { id: 99 }
            : undefined;
        }
        if (filters.org_id !== MOCK_BANK.org_id) {
          return undefined;
        }
        if ('name' in filters && filters.name !== MOCK_BANK.name) {
          return undefined;
        }
        return MOCK_BANK;
      }),
      execute: vi.fn().mockResolvedValue([]),
      set: vi.fn((values: unknown) => {
        set(values);
        return chain;
      }),
    };
    return chain;
  };
  const deleteFrom = vi.fn(() => makeChain());
  const insertInto = vi.fn(() => makeChain());
  return {
    db: {
      insertInto,
      selectFrom: vi.fn(() => makeChain()),
      updateTable: vi.fn(() => makeChain()),
      deleteFrom,
    } as unknown as ConstructorParameters<typeof HmaService>[1],
    deleteFrom,
    // Values passed to each UPDATE ... SET so far.
    updates: () => set.mock.calls.map(([values]) => values as unknown),
    // Rows passed to each INSERT ... VALUES so far.
    inserted: () =>
      insertInto.mock.results.flatMap(({ value }) =>
        (value as ReturnType<typeof makeChain>).values.mock.calls.map(
          ([row]) => row as unknown,
        ),
      ),
  };
}

function makeTracer() {
  return {
    logActiveSpanFailedIfAny: vi.fn(),
  } as unknown as ConstructorParameters<typeof HmaService>[2] & {
    logActiveSpanFailedIfAny: Mock;
  };
}

function makeService(
  fetchHTTP: Mock,
  opts: MockDbOpts & { tracer?: ReturnType<typeof makeTracer> } = {},
): HmaService {
  return new HmaService(
    fetchHTTP as never,
    makeMockKyselyPg(opts).db,
    opts.tracer ?? makeTracer(),
  );
}

type Res = { ok: boolean; status: number; body: unknown; headers: object };

function ok(body: unknown): Res {
  return { ok: true, status: 200, body, headers: {} };
}

function created(): Res {
  return { ok: true, status: 201, body: undefined, headers: {} };
}

function fail(status: number, body?: unknown): Res {
  return { ok: false, status, body, headers: {} };
}

/**
 * Routes fetchHTTP calls by "METHOD path" (path relative to the HMA URL).
 * Unless a test says otherwise, HMA has no bank named COOP_ORG1_MY_BANK or
 * COOP_ORG1_RENAMED, so those names are free.
 */
function routeFetch(routes: Partial<Record<string, Res | (() => Res)>>): Mock {
  const allRoutes: Partial<Record<string, Res | (() => Res)>> = {
    'GET /c/bank/COOP_ORG1_MY_BANK': fail(404),
    'GET /c/bank/COOP_ORG1_RENAMED': fail(404),
    ...routes,
  };
  return vi.fn(async (req: { url: string; method: string }) => {
    const path = new URL(req.url).pathname.replace(/^\/+/, '/');
    const key = `${req.method.toUpperCase()} ${path}`;
    const route = allRoutes[key];
    if (route === undefined) {
      throw new Error(`Unexpected request: ${key}`);
    }
    return typeof route === 'function' ? route() : route;
  });
}

function callsTo(fetchHTTP: Mock, method: string, pathPart: string) {
  return fetchHTTP.mock.calls
    .map(
      (c) =>
        c[0] as {
          url: string;
          method: string;
          body?: Parameters<typeof jsonParse>[0];
        },
    )
    .filter((c) => c.method === method && c.url.includes(pathPart));
}

async function errorText(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    return e instanceof Error ? `${e.name} ${e.message} ${e.stack}` : String(e);
  }
  throw new Error('Expected promise to reject');
}

describe('HmaService', () => {
  describe('isConfigured', () => {
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      [undefined, false],
      ['', false],
      ['   ', false],
      ['http://localhost:9876', true],
    ] as const)(
      'reports configuration for HMA_SERVICE_URL=%j',
      (url, expected) => {
        vi.stubEnv('HMA_SERVICE_URL', url);
        expect(makeService(vi.fn()).isConfigured).toBe(expected);
      },
    );
  });

  describe('createBank', () => {
    it('creates a standalone bank via POST /c/banks when no exchange is provided', async () => {
      const fetchHTTP = routeFetch({
        'POST /c/banks': ok({ name: 'COOP_ORG1_MY_BANK' }),
      });
      const svc = makeService(fetchHTTP);

      const result = await svc.createBank('org1', 'My Bank', 'desc', 1.0);

      expect(result).toMatchObject({ name: 'test bank' });
      const [call] = callsTo(fetchHTTP, 'post', '/c/banks');
      expect(jsonParse(call.body!)).toMatchObject({
        name: 'COOP_ORG1_MY_BANK',
      });
    });

    it('rejects a display name the org already uses without calling HMA', async () => {
      const fetchHTTP = routeFetch({});
      const svc = makeService(fetchHTTP);

      await expect(
        svc.createBank('org1', MOCK_BANK.name, 'desc', 1.0),
      ).rejects.toMatchObject({ name: 'MatchingBankNameExistsError' });
      expect(fetchHTTP).not.toHaveBeenCalled();
    });

    it('adds a suffix when the normalized HMA name is taken in Coop', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/bank/COOP_ORG1_MY_BANK_2': fail(404),
        'POST /c/banks': ok({}),
      });
      const svc = makeService(fetchHTTP, {
        takenHmaNames: ['COOP_ORG1_MY_BANK'],
      });

      await svc.createBank('org1', 'my-bank', 'desc', 1.0);

      const [call] = callsTo(fetchHTTP, 'post', '/c/banks');
      expect(jsonParse(call.body!)).toMatchObject({
        name: 'COOP_ORG1_MY_BANK_2',
      });
    });

    it('adds a suffix when HMA already has a bank with the normalized name', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/bank/COOP_ORG1_MY_BANK': ok({}),
        'GET /c/bank/COOP_ORG1_MY_BANK_2': fail(404),
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
        'POST /c/exchanges': created(),
      });
      const svc = makeService(fetchHTTP);

      await svc.createBank('org1', 'My Bank', 'desc', 1.0, {
        apiName: 'ncmec',
        apiJson: {},
        credentialJson: { user: 'u', password: 'p' },
      });

      const [call] = callsTo(fetchHTTP, 'post', '/c/exchanges');
      expect(jsonParse(call.body!)).toMatchObject({
        bank: 'COOP_ORG1_MY_BANK_2',
      });
    });

    it('sends credential_json in POST /c/exchanges when credentials are provided', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
        'POST /c/exchanges': created(),
      });
      const svc = makeService(fetchHTTP);

      await svc.createBank('org1', 'My Bank', 'desc', 1.0, {
        apiName: 'ncmec',
        apiJson: { environment: 'https://hashsharing.ncmec.org/npo' },
        credentialJson: { user: 'u', password: SECRET },
      });

      const [call] = callsTo(fetchHTTP, 'post', '/c/exchanges');
      const body = jsonParse(call.body!);
      expect(body).toEqual({
        bank: 'COOP_ORG1_MY_BANK',
        api: 'ncmec',
        api_json: { environment: 'https://hashsharing.ncmec.org/npo' },
        credential_json: { user: 'u', password: SECRET },
      });
      expect(callsTo(fetchHTTP, 'post', '/credentials')).toHaveLength(0);
      expect(callsTo(fetchHTTP, 'post', '/c/exchanges/api/')).toHaveLength(0);
    });

    it('omits credential_json when the API takes no credentials', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/fb_threatexchange/schema': ok(NO_AUTH_SCHEMA),
        'POST /c/exchanges': created(),
      });
      const svc = makeService(fetchHTTP);

      await svc.createBank('org1', 'My Bank', 'desc', 1.0, {
        apiName: 'fb_threatexchange',
        apiJson: { privacy_group: 123 },
      });

      const [call] = callsTo(fetchHTTP, 'post', '/c/exchanges');
      expect(jsonParse(call.body!)).not.toHaveProperty('credential_json');
    });

    it('drops empty optional credential fields before sending', async () => {
      const schema = {
        config_schema: { fields: [] },
        credentials_schema: {
          fields: [
            ...NCMEC_SCHEMA.credentials_schema.fields,
            {
              name: 'base_url_override',
              type: 'string',
              required: false,
              default: null,
              help: '',
              choices: null,
            },
          ],
        },
      };
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(schema),
        'POST /c/exchanges': created(),
      });
      const svc = makeService(fetchHTTP);

      await svc.createBank('org1', 'My Bank', 'desc', 1.0, {
        apiName: 'ncmec',
        apiJson: {},
        credentialJson: { user: 'u', password: 'p', base_url_override: '' },
      });

      const [call] = callsTo(fetchHTTP, 'post', '/c/exchanges');
      expect(jsonParse(call.body!)).toMatchObject({
        credential_json: { user: 'u', password: 'p' },
      });
    });

    it('requires credentials when the API has a credentials_schema', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
      });
      const svc = makeService(fetchHTTP);

      const promise = svc.createBank('org1', 'My Bank', 'desc', 1.0, {
        apiName: 'ncmec',
        apiJson: {},
      });

      await expect(promise).rejects.toBeInstanceOf(HashBankUserError);
      await expect(promise).rejects.toThrow('Missing: user, password');
      expect(callsTo(fetchHTTP, 'post', '/c/exchanges')).toHaveLength(0);
    });

    it('rejects missing required fields and names only the fields', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
      });
      const svc = makeService(fetchHTTP);

      const text = await errorText(
        svc.createBank('org1', 'My Bank', 'desc', 1.0, {
          apiName: 'ncmec',
          apiJson: {},
          credentialJson: { password: SECRET },
        }),
      );

      expect(text).toContain('Missing: user');
      expect(text).not.toContain(SECRET);
    });

    it('rejects unknown credential fields', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
      });
      const svc = makeService(fetchHTTP);

      await expect(
        svc.createBank('org1', 'My Bank', 'desc', 1.0, {
          apiName: 'ncmec',
          apiJson: {},
          credentialJson: { user: 'u', password: 'p', token: SECRET },
        }),
      ).rejects.toThrow('Unexpected credential fields');
    });

    it('rejects credentials for an API that does not use them', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/fb_threatexchange/schema': ok(NO_AUTH_SCHEMA),
      });
      const svc = makeService(fetchHTTP);

      await expect(
        svc.createBank('org1', 'My Bank', 'desc', 1.0, {
          apiName: 'fb_threatexchange',
          apiJson: {},
          credentialJson: { api_token: SECRET },
        }),
      ).rejects.toThrow('does not accept credentials');
    });

    it('updates enabled_ratio after exchange creation when not 1.0', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/fb_threatexchange/schema': ok(NO_AUTH_SCHEMA),
        'POST /c/exchanges': created(),
        'PUT /c/bank/COOP_ORG1_MY_BANK': ok({}),
      });
      const svc = makeService(fetchHTTP);

      await svc.createBank('org1', 'My Bank', 'desc', 0.5, {
        apiName: 'fb_threatexchange',
        apiJson: { privacy_group: 123 },
      });

      expect(
        callsTo(fetchHTTP, 'put', '/c/bank/COOP_ORG1_MY_BANK'),
      ).toHaveLength(1);
    });

    it.each([400, 500, 501])(
      'never includes credential values when HMA returns %i',
      async (status) => {
        const fetchHTTP = routeFetch({
          'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
          'POST /c/exchanges': fail(status, {
            message: `echo ${SECRET}`,
            request: { password: SECRET },
          }),
        });
        const svc = makeService(fetchHTTP);

        const text = await errorText(
          svc.createBank('org1', 'My Bank', 'desc', 1.0, {
            apiName: 'ncmec',
            apiJson: {},
            credentialJson: { user: 'u', password: SECRET },
          }),
        );

        expect(text).not.toContain(SECRET);
        expect(text).toMatch(/status=\d+|rejected the configuration/);
      },
    );

    it('throws when HMA returns an error for standalone bank creation', async () => {
      const fetchHTTP = routeFetch({ 'POST /c/banks': fail(409) });
      const svc = makeService(fetchHTTP);

      await expect(
        svc.createBank('org1', 'My Bank', 'desc', 1.0),
      ).rejects.toThrow('Failed to create HMA bank');
    });

    it('rolls back the exchange when the enabled_ratio update fails', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
        'POST /c/exchanges': created(),
        'PUT /c/bank/COOP_ORG1_MY_BANK': fail(500),
        'DELETE /c/exchange/COOP_ORG1_MY_BANK': ok({}),
      });
      const { db, deleteFrom } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await expect(
        svc.createBank('org1', 'My Bank', 'desc', 0.5, {
          apiName: 'ncmec',
          apiJson: {},
          credentialJson: { user: 'u', password: 'p' },
        }),
      ).rejects.toThrow('enabled_ratio');

      expect(
        callsTo(fetchHTTP, 'delete', '/c/exchange/COOP_ORG1_MY_BANK'),
      ).toHaveLength(1);
      expect(deleteFrom).not.toHaveBeenCalled();
    });

    it('still surfaces the original error when the rollback delete fails', async () => {
      const tracer = makeTracer();
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
        'POST /c/exchanges': created(),
        'DELETE /c/exchange/COOP_ORG1_MY_BANK': fail(500),
      });
      const svc = makeService(fetchHTTP, { writesFail: true, tracer });

      await expect(
        svc.createBank('org1', 'My Bank', 'desc', 1.0, {
          apiName: 'ncmec',
          apiJson: {},
          credentialJson: { user: 'u', password: SECRET },
        }),
      ).rejects.toThrow('write failed');

      expect(tracer.logActiveSpanFailedIfAny).toHaveBeenCalledTimes(1);
      const [logged] = tracer.logActiveSpanFailedIfAny.mock.calls[0];
      expect(String(logged)).toContain('status=500');
      expect(String(logged)).not.toContain(SECRET);
    });

    it.each([
      [
        'a network error',
        async () => {
          throw new Error('socket hang up');
        },
      ],
      ['a 5xx', async () => fail(502)],
    ])(
      'rolls back the exchange when its creation fails with %s',
      async (_label, createResponse) => {
        const fetchHTTP = vi.fn(
          async (req: { url: string; method: string }) => {
            if (req.url.endsWith('/schema')) return ok(NCMEC_SCHEMA);
            if (req.method === 'get') return fail(404);
            if (req.method === 'post') return createResponse();
            return ok({});
          },
        );
        const svc = makeService(fetchHTTP);

        await expect(
          svc.createBank('org1', 'My Bank', 'desc', 1.0, {
            apiName: 'ncmec',
            apiJson: {},
            credentialJson: { user: 'u', password: 'p' },
          }),
        ).rejects.toThrow();

        expect(
          callsTo(fetchHTTP, 'delete', '/c/exchange/COOP_ORG1_MY_BANK'),
        ).toHaveLength(1);
      },
    );

    it.each([400, 409])(
      'does not delete by name when HMA rejects the creation with %i',
      async (status) => {
        const fetchHTTP = routeFetch({
          'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
          'POST /c/exchanges': fail(status),
        });
        const svc = makeService(fetchHTTP);

        await expect(
          svc.createBank('org1', 'My Bank', 'desc', 1.0, {
            apiName: 'ncmec',
            apiJson: {},
            credentialJson: { user: 'u', password: 'p' },
          }),
        ).rejects.toThrow();

        expect(callsTo(fetchHTTP, 'delete', '/')).toHaveLength(0);
      },
    );

    it('rolls back through DELETE /c/exchange when the local insert fails', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
        'POST /c/exchanges': created(),
        'DELETE /c/exchange/COOP_ORG1_MY_BANK': ok({}),
      });
      const svc = makeService(fetchHTTP, { writesFail: true });

      await expect(
        svc.createBank('org1', 'My Bank', 'desc', 1.0, {
          apiName: 'ncmec',
          apiJson: {},
          credentialJson: { user: 'u', password: 'p' },
        }),
      ).rejects.toThrow('write failed');

      expect(
        callsTo(fetchHTTP, 'delete', '/c/exchange/COOP_ORG1_MY_BANK'),
      ).toHaveLength(1);
      expect(callsTo(fetchHTTP, 'delete', '/c/bank/')).toHaveLength(0);
    });
  });

  describe('private banks', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function enablePrivacy() {
      vi.stubEnv('HMA_CLIP_ENABLED', 'true');
      vi.stubEnv('HMA_PRIVACY_ENABLED', 'true');
    }

    it('is only enabled when the operator sets HMA_PRIVACY_ENABLED to true', () => {
      vi.stubEnv('HMA_CLIP_ENABLED', 'true');
      const enabled = (value: string | undefined) => {
        vi.stubEnv('HMA_PRIVACY_ENABLED', value);
        return makeService(vi.fn()).isPrivacyEnabled();
      };
      expect(enabled(undefined)).toBe(false);
      expect(enabled('1')).toBe(false);
      expect(enabled('true')).toBe(true);
    });

    it('refuses to start with private hashing on and CLIP off', () => {
      vi.stubEnv('HMA_CLIP_ENABLED', '');
      vi.stubEnv('HMA_PRIVACY_ENABLED', 'true');
      expect(() => makeService(vi.fn())).toThrow(
        'HMA_PRIVACY_ENABLED requires HMA_CLIP_ENABLED',
      );
    });

    it('creates a plain HMA bank and records it as private', async () => {
      enablePrivacy();
      const fetchHTTP = routeFetch({ 'POST /c/banks': ok({}) });
      const pg = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, pg.db, makeTracer());

      await svc.createBank('org1', 'My Bank', 'desc', 1.0, undefined, true);

      expect(callsTo(fetchHTTP, 'post', '/c/banks')).toHaveLength(1);
      expect(pg.inserted()).toEqual([
        expect.objectContaining({ name: 'My Bank', is_private: true }),
      ]);
    });

    it('records other banks as not private', async () => {
      const pg = makeMockKyselyPg();
      const svc = new HmaService(
        routeFetch({ 'POST /c/banks': ok({}) }) as never,
        pg.db,
        makeTracer(),
      );

      await svc.createBank('org1', 'My Bank', 'desc', 1.0);

      expect(pg.inserted()).toEqual([
        expect.objectContaining({ is_private: false }),
      ]);
    });

    it('refuses a private bank when private hashing is off, without calling HMA', async () => {
      vi.stubEnv('HMA_CLIP_ENABLED', 'true');
      const fetchHTTP = routeFetch({});
      const svc = makeService(fetchHTTP);

      await expect(
        svc.createBank('org1', 'My Bank', 'desc', 1.0, undefined, true),
      ).rejects.toBeInstanceOf(HashBankUserError);
      expect(fetchHTTP).not.toHaveBeenCalled();
    });

    it('refuses a private bank filled from an exchange, without calling HMA', async () => {
      enablePrivacy();
      const fetchHTTP = routeFetch({});
      const svc = makeService(fetchHTTP);

      await expect(
        svc.createBank(
          'org1',
          'My Bank',
          'desc',
          1.0,
          { apiName: 'ncmec', apiJson: {} },
          true,
        ),
      ).rejects.toThrow(/exchange cannot be private/);
      expect(fetchHTTP).not.toHaveBeenCalled();
    });

    it('gets the private embedding through GET /p/hash', async () => {
      const fetchHTTP = routeFetch({
        'GET /p/hash': ok({ clip_float: 'redacted' }),
      });
      const svc = makeService(fetchHTTP);

      const hashes = await svc.hashContentPrivatelyFromUrl(
        'https://x.test/a b.png',
      );

      expect(hashes).toEqual({ clip_float: 'redacted' });
      const [call] = callsTo(fetchHTTP, 'get', '/p/hash');
      expect(new URL(call.url).searchParams.get('url')).toBe(
        'https://x.test/a b.png',
      );
    });

    const PRIVATE_BANK = { hma_name: 'COOP_ORG1_PRIVATE', is_private: true };
    const photo = new File([new Uint8Array([1])], 'a.jpg', {
      type: 'image/jpeg',
    });

    it('adds a photo to a private bank only through POST /p/bank, with its metadata', async () => {
      const fetchHTTP = routeFetch({
        'POST /p/bank/COOP_ORG1_PRIVATE': ok({ id: 9, signals: {} }),
      });

      const result = await makeService(fetchHTTP).addContentToBank(
        PRIVATE_BANK,
        { file: photo, contentType: 'photo', metadata: { content_id: 'abc' } },
      );

      expect(result).toEqual({ id: 9, signals: {} });
      const [call] = callsTo(fetchHTTP, 'post', '/p/bank/COOP_ORG1_PRIVATE');
      const form = call.body as unknown as FormData;
      expect([...form.keys()].sort()).toEqual(['metadata', 'photo']);
      expect(
        jsonParse(form.get('metadata') as Parameters<typeof jsonParse>[0]),
      ).toEqual({ content_id: 'abc' });
    });

    it('fails with the status HMA answered when it cannot add an image privately', async () => {
      const svc = makeService(
        routeFetch({ 'POST /p/bank/COOP_ORG1_PRIVATE': fail(500) }),
      );

      await expect(
        svc.addContentToBank(PRIVATE_BANK, {
          file: photo,
          contentType: 'photo',
        }),
      ).rejects.toMatchObject({ name: 'HmaRequestError', status: 500 });
    });

    it.each([
      ['a URL', { url: 'https://x.test/a.png' }],
      ['a video', { file: photo, contentType: 'video' as const }],
    ])(
      'refuses %s for a private bank, which only HMA can fill with redacted embeddings',
      async (_name, options) => {
        const fetchHTTP = routeFetch({});

        await expect(
          makeService(fetchHTTP).addContentToBank(PRIVATE_BANK, options),
        ).rejects.toThrow('A private bank accepts only an uploaded photo');
        expect(fetchHTTP).not.toHaveBeenCalled();
      },
    );

    it('fails with the status HMA answered when it cannot hash privately', async () => {
      const svc = makeService(routeFetch({ 'GET /p/hash': fail(500) }));

      await expect(
        svc.hashContentPrivatelyFromUrl('https://x.test/a.png'),
      ).rejects.toMatchObject({ name: 'HmaRequestError', status: 500 });
    });
  });

  describe('setBankExchangeCredentials', () => {
    const exchangeRoutes = {
      'GET /c/exchange/COOP_ORG1_TEST_BANK': ok({ api: 'ncmec' }),
      'GET /c/exchanges/api/ncmec/schema': ok(NCMEC_SCHEMA),
    };

    const testWithBanks = makeTransactionalTestWithFixture(async ({ deps }) => {
      const orgs = [await createOrg(deps), await createOrg(deps)];
      const hashBankService = new HashBankService(deps.KyselyPg);
      const banks = await Promise.all(
        [0, 1, 2, 3].map(async (index) =>
          hashBankService.create({
            org_id: orgs[index % 2].org.id,
            name: `bank-${Math.floor(index / 2)}`,
            hma_name: `EXCHANGE_${orgs[index % 2].org.id}_${index}`,
            enabled_ratio: 1,
          }),
        ),
      );
      return { orgs, banks };
    });

    testWithBanks(
      'credential updates change only the selected tenant-owned exchange',
      async ({ deps, orgs, banks }) => {
        const initialState = Object.fromEntries([
          [
            '/c/exchanges/api/ncmec/credentials',
            { credential_json: { user: 'shared', password: 'shared' } },
          ],
          ...banks.map((bank) => [
            `/c/exchange/${bank.hma_name}/credentials`,
            { credential_json: { user: bank.hma_name, password: 'initial' } },
          ]),
        ]);
        let remoteState: Record<string, unknown> = initialState;
        const fetchHTTP = vi.fn(async (req: CoopRequestQuery<'as-json'>) => {
          const path = new URL(req.url).pathname.replace(/^\/+/, '/');
          if (req.method === 'post') {
            // Record every write, including an accidental provider-global route.
            assert(typeof req.body === 'string');
            remoteState = { ...remoteState, [path]: tryJsonParse(req.body) };
            return ok({ has_credentials: true, source: 'exchange' });
          }
          if (req.method === 'get') {
            if (path === '/c/exchanges/api/ncmec/schema') {
              return ok(NCMEC_SCHEMA);
            }
            if (banks.some((bank) => path === `/c/exchange/${bank.hma_name}`)) {
              return ok({ api: 'ncmec' });
            }
          }
          throw new Error(`Unexpected request: ${req.method} ${path}`);
        });
        const service = new HmaService(
          fetchHTTP as never,
          deps.KyselyPg,
          deps.Tracer,
        );
        const operation = fc.record({
          actor: fc.integer({ min: 0, max: 1 }),
          bank: fc.integer({ min: 0, max: 3 }),
          password: fc.string({ minLength: 1, maxLength: 32 }),
        });
        await fc.assert(
          fc.asyncProperty(
            fc.array(operation, { minLength: 1, maxLength: 10 }),
            async (operations) => {
              remoteState = initialState;
              let expected = initialState;
              for (const { actor, bank: index, password } of operations) {
                const bank = banks[index];
                const orgId = orgs[actor].org.id;
                const credentials = { user: `user-${actor}`, password };
                const result = service.setBankExchangeCredentials(
                  orgId,
                  bank.id,
                  credentials,
                );
                if (bank.org_id === orgId) {
                  await expect(result).resolves.toEqual({
                    has_credentials: true,
                    has_own_credentials: true,
                  });
                  expected = {
                    ...expected,
                    [`/c/exchange/${bank.hma_name}/credentials`]: {
                      credential_json: credentials,
                    },
                  };
                } else {
                  await expect(result).rejects.toThrow('Hash bank not found');
                }
                expect(remoteState).toEqual(expected);
              }
            },
          ),
          {
            numRuns: 25,
            examples: [
              [
                [
                  { actor: 0, bank: 0, password: 'first' },
                  { actor: 1, bank: 1, password: 'second' },
                  { actor: 0, bank: 1, password: 'forbidden' },
                  { actor: 0, bank: 2, password: 'third' },
                  { actor: 0, bank: 0, password: 'replacement' },
                ],
              ],
            ],
          },
        );
      },
      20_000,
    );

    it('refuses banks that are not connected to an exchange', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
      });
      const svc = makeService(fetchHTTP);

      await expect(
        svc.setBankExchangeCredentials('org1', 1, { user: 'u' }),
      ).rejects.toThrow('not connected to an exchange');
      expect(callsTo(fetchHTTP, 'post', '/credentials')).toHaveLength(0);
    });

    it.each([
      ['missing required fields', { user: 'u' }, 'Missing: password'],
      [
        'unknown fields',
        { user: 'u', password: 'p', token: SECRET },
        'Unexpected credential fields',
      ],
      ['an all-empty submission', { user: '', password: '' }, 'Missing'],
    ])(
      'validates against the API schema and rejects %s',
      async (_label, credentials, message) => {
        const fetchHTTP = routeFetch(exchangeRoutes);
        const svc = makeService(fetchHTTP);

        const text = await errorText(
          svc.setBankExchangeCredentials('org1', 1, credentials),
        );

        expect(text).toContain(message);
        expect(text).not.toContain(SECRET);
        expect(callsTo(fetchHTTP, 'post', '/credentials')).toHaveLength(0);
      },
    );

    it.each([400, 404, 500, 501])(
      'never includes credential values when HMA returns %i',
      async (status) => {
        const fetchHTTP = routeFetch({
          ...exchangeRoutes,
          'POST /c/exchange/COOP_ORG1_TEST_BANK/credentials': fail(status, {
            message: SECRET,
          }),
        });
        const svc = makeService(fetchHTTP);

        const text = await errorText(
          svc.setBankExchangeCredentials('org1', 1, {
            user: 'u',
            password: SECRET,
          }),
        );

        expect(text).not.toContain(SECRET);
      },
    );
  });

  describe('getExchangeApis', () => {
    it('does not report the shared API-level credential state', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchanges/apis': ok(['ncmec']),
        'GET /c/exchanges/api/ncmec': ok({
          supports_authentification: true,
          has_set_authentification: true,
        }),
      });
      const svc = makeService(fetchHTTP);

      expect(await svc.getExchangeApis()).toEqual([
        { name: 'ncmec', supports_auth: true },
      ]);
    });
  });

  describe('getExchangeForBank', () => {
    const fetchStatus = {
      last_fetch_succeeded: true,
      last_fetch_complete_ts: 1700000000,
      up_to_date: true,
      fetched_items: 42,
      running_fetch_start_ts: null,
      checkpoint_ts: 1700000000,
    };

    it('returns null when HMA returns 404 (no exchange configured)', async () => {
      const fetchHTTP = vi.fn().mockResolvedValue(fail(404));
      const svc = makeService(fetchHTTP);

      expect(await svc.getExchangeForBank('COOP_ORG1_BANK')).toBeNull();
    });

    it('returns error info when HMA returns a non-404 error', async () => {
      const fetchHTTP = vi.fn().mockResolvedValue(fail(500));
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeForBank('COOP_ORG1_BANK');

      expect(result!.error).toContain('status 500');
    });

    it('returns error info when HMA is unreachable', async () => {
      const fetchHTTP = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeForBank('COOP_ORG1_BANK');

      expect(result!.error).toContain('ECONNREFUSED');
    });

    it('maps credential_status to has_auth and has_own_credentials', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_BANK': ok({
          api: 'ncmec',
          enabled: true,
          name: 'COOP_ORG1_BANK',
          credential_status: {
            supports_auth: true,
            has_credentials: true,
            source: 'exchange',
          },
        }),
        'GET /c/exchange/COOP_ORG1_BANK/status': ok(fetchStatus),
      });
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeForBank('COOP_ORG1_BANK');

      expect(result).toEqual<ExchangeInfo>({
        api: 'ncmec',
        enabled: true,
        has_auth: true,
        has_own_credentials: true,
        last_fetch_succeeded: true,
        last_fetch_time: new Date(1700000000 * 1000).toISOString(),
        up_to_date: true,
        fetched_items: 42,
        is_fetching: false,
      });
      expect(callsTo(fetchHTTP, 'get', '/c/exchanges/api/')).toHaveLength(0);
    });

    it.each(['api', 'environment', 'file'] as const)(
      'reports shared credentials with source %s',
      async (source) => {
        const fetchHTTP = routeFetch({
          'GET /c/exchange/COOP_ORG1_BANK': ok({
            api: 'ncmec',
            enabled: true,
            credential_status: {
              supports_auth: true,
              has_credentials: true,
              source,
            },
          }),
          'GET /c/exchange/COOP_ORG1_BANK/status': ok(fetchStatus),
        });
        const svc = makeService(fetchHTTP);

        const result = await svc.getExchangeForBank('COOP_ORG1_BANK');

        expect(result!.has_auth).toBe(true);
        expect(result!.has_own_credentials).toBe(false);
      },
    );

    it('reports no credentials when credential_status is missing or unknown', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_BANK': ok({
          api: 'ncmec',
          enabled: true,
          credential_status: { has_credentials: 'yes', source: 'elsewhere' },
        }),
        'GET /c/exchange/COOP_ORG1_BANK/status': ok(fetchStatus),
      });
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeForBank('COOP_ORG1_BANK');

      expect(result!.has_auth).toBe(false);
      expect(result!.has_own_credentials).toBe(false);
    });

    it('detects active fetch in progress', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_BANK': ok({ api: 'ncmec', enabled: true }),
        'GET /c/exchange/COOP_ORG1_BANK/status': ok({
          ...fetchStatus,
          running_fetch_start_ts: 1700001000,
        }),
      });
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeForBank('COOP_ORG1_BANK');

      expect(result!.is_fetching).toBe(true);
    });

    it('gracefully handles status endpoint failure', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_BANK': ok({
          api: 'ncmec',
          enabled: true,
          credential_status: {
            supports_auth: true,
            has_credentials: true,
            source: 'exchange',
          },
        }),
        'GET /c/exchange/COOP_ORG1_BANK/status': () => {
          throw new Error('timeout');
        },
      });
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeForBank('COOP_ORG1_BANK');

      expect(result!.has_auth).toBe(true);
      expect(result!.last_fetch_succeeded).toBeUndefined();
    });
  });

  describe('deleteBank', () => {
    it('deletes exchange-backed banks through DELETE /c/exchange', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': ok({ api: 'ncmec' }),
        'DELETE /c/exchange/COOP_ORG1_TEST_BANK': ok({}),
      });
      const svc = makeService(fetchHTTP);

      await svc.deleteBank('org1', '1');

      expect(callsTo(fetchHTTP, 'delete', '/c/exchange/')).toHaveLength(1);
      expect(callsTo(fetchHTTP, 'delete', '/c/bank/')).toHaveLength(0);
    });

    it('deletes standalone banks through DELETE /c/bank', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
        'DELETE /c/bank/COOP_ORG1_TEST_BANK': ok({}),
      });
      const svc = makeService(fetchHTTP);

      await svc.deleteBank('org1', '1');

      expect(callsTo(fetchHTTP, 'delete', '/c/bank/')).toHaveLength(1);
      expect(callsTo(fetchHTTP, 'delete', '/c/exchange/')).toHaveLength(0);
    });

    it('keeps the local row when HMA fails to delete', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': ok({ api: 'ncmec' }),
        'DELETE /c/exchange/COOP_ORG1_TEST_BANK': fail(500),
      });
      const { db, deleteFrom } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await expect(svc.deleteBank('org1', '1')).rejects.toThrow(
        'Failed to delete HMA bank',
      );
      expect(deleteFrom).not.toHaveBeenCalled();
    });

    it("refuses another org's bank without calling HMA", async () => {
      const fetchHTTP = routeFetch({});
      const svc = makeService(fetchHTTP);

      await expect(svc.deleteBank('org2', '1')).rejects.toThrow(
        'Bank not found',
      );
      expect(fetchHTTP).not.toHaveBeenCalled();
    });
  });

  describe('banks missing from HMA', () => {
    it('deletes any leftover exchange before dropping the local row', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/bank/COOP_ORG1_TEST_BANK': fail(404),
        'DELETE /c/exchange/COOP_ORG1_TEST_BANK': ok({}),
      });
      const { db, deleteFrom } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      expect(await svc.getBankById('org1', 1)).toBeNull();
      expect(
        callsTo(fetchHTTP, 'delete', '/c/exchange/COOP_ORG1_TEST_BANK'),
      ).toHaveLength(1);
      expect(deleteFrom).toHaveBeenCalledTimes(1);
    });

    it('keeps the local row when the leftover exchange cannot be deleted', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/bank/COOP_ORG1_TEST_BANK': fail(404),
        'DELETE /c/exchange/COOP_ORG1_TEST_BANK': fail(500),
      });
      const { db, deleteFrom } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      expect(await svc.getBankById('org1', 1)).toEqual(MOCK_BANK);
      expect(deleteFrom).not.toHaveBeenCalled();
    });
  });

  describe('updateBank', () => {
    it('renames a plain bank in place in HMA so it keeps its content', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
        'PUT /c/bank/COOP_ORG1_TEST_BANK': ok({}),
      });
      const { db, updates } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await svc.updateBank('org1', '1', { name: 'renamed' });

      const [call] = callsTo(fetchHTTP, 'put', '/c/bank/COOP_ORG1_TEST_BANK');
      expect(jsonParse(call.body!)).toEqual({ name: 'COOP_ORG1_RENAMED' });
      expect(callsTo(fetchHTTP, 'post', '/')).toHaveLength(0);
      expect(callsTo(fetchHTTP, 'delete', '/')).toHaveLength(0);
      expect(updates()).toEqual([
        { name: 'renamed', hma_name: 'COOP_ORG1_RENAMED' },
      ]);
    });

    it('renames only the display name of an exchange-backed bank', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': ok({ api: 'ncmec' }),
      });
      const { db, updates } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await svc.updateBank('org1', '1', { name: 'renamed' });

      expect(callsTo(fetchHTTP, 'put', '/')).toHaveLength(0);
      expect(updates()).toEqual([{ name: 'renamed' }]);
    });

    it('adds a suffix when the new normalized HMA name is taken', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
        'GET /c/bank/COOP_ORG1_RENAMED_2': fail(404),
        'PUT /c/bank/COOP_ORG1_TEST_BANK': ok({}),
      });
      const { db, updates } = makeMockKyselyPg({
        takenHmaNames: ['COOP_ORG1_RENAMED'],
      });
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await svc.updateBank('org1', '1', { name: 'Renamed!' });

      const [call] = callsTo(fetchHTTP, 'put', '/c/bank/COOP_ORG1_TEST_BANK');
      expect(jsonParse(call.body!)).toEqual({ name: 'COOP_ORG1_RENAMED_2' });
      expect(updates()).toEqual([
        { name: 'Renamed!', hma_name: 'COOP_ORG1_RENAMED_2' },
      ]);
    });

    it('keeps its HMA name when a rename normalizes to the same one', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
      });
      const { db, updates } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await svc.updateBank('org1', '1', { name: 'Test Bank' });

      expect(callsTo(fetchHTTP, 'put', '/')).toHaveLength(0);
      expect(updates()).toEqual([{ name: 'Test Bank' }]);
    });

    it('maps HMA’s 403 for a taken bank name to the name-exists error', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
        'PUT /c/bank/COOP_ORG1_TEST_BANK': fail(403),
      });
      const { db, updates } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await expect(
        svc.updateBank('org1', '1', { name: 'renamed' }),
      ).rejects.toMatchObject({ name: 'MatchingBankNameExistsError' });
      expect(updates()).toHaveLength(0);
    });

    it('renames the HMA bank back if the local update fails', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
        'PUT /c/bank/COOP_ORG1_TEST_BANK': ok({}),
        'PUT /c/bank/COOP_ORG1_RENAMED': ok({}),
      });
      const svc = makeService(fetchHTTP, { writesFail: true });

      await expect(
        svc.updateBank('org1', '1', { name: 'renamed' }),
      ).rejects.toThrow('write failed');

      const [revert] = callsTo(fetchHTTP, 'put', '/c/bank/COOP_ORG1_RENAMED');
      expect(jsonParse(revert.body!)).toEqual({ name: 'COOP_ORG1_TEST_BANK' });
    });

    it('rejects renaming to a name the org already uses', async () => {
      const fetchHTTP = routeFetch({});
      const { db, updates } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());
      const otherBank = { ...MOCK_BANK, id: 2, name: 'other' };
      vi.spyOn(
        (svc as unknown as { hashBankService: HashBankService })
          .hashBankService,
        'findById',
      ).mockResolvedValue(otherBank);

      await expect(
        svc.updateBank('org1', '2', { name: MOCK_BANK.name }),
      ).rejects.toMatchObject({ name: 'MatchingBankNameExistsError' });
      expect(updates()).toHaveLength(0);
    });

    it('sends the rename and enabled_ratio to HMA in one update', async () => {
      const fetchHTTP = routeFetch({
        'GET /c/exchange/COOP_ORG1_TEST_BANK': fail(404),
        'PUT /c/bank/COOP_ORG1_TEST_BANK': ok({}),
      });
      const { db, updates } = makeMockKyselyPg();
      const svc = new HmaService(fetchHTTP as never, db, makeTracer());

      await svc.updateBank('org1', '1', {
        name: 'renamed',
        enabled_ratio: 0.5,
      });

      const calls = callsTo(fetchHTTP, 'put', '/c/bank/COOP_ORG1_TEST_BANK');
      expect(calls).toHaveLength(1);
      expect(jsonParse(calls[0].body!)).toEqual({
        name: 'COOP_ORG1_RENAMED',
        enabled_ratio: 0.5,
      });
      expect(updates()).toEqual([
        {
          name: 'renamed',
          hma_name: 'COOP_ORG1_RENAMED',
          enabled_ratio: 0.5,
        },
      ]);
    });
  });

  describe('getExchangeApiSchema', () => {
    it('returns schema from HMA when endpoint is available', async () => {
      const fetchHTTP = vi.fn().mockResolvedValue(ok(NCMEC_SCHEMA));
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeApiSchema('ncmec');

      expect(result.credentials_schema!.fields).toHaveLength(2);
    });

    it('falls back to built-in schema when HMA endpoint fails', async () => {
      const fetchHTTP = vi.fn().mockResolvedValue(fail(404));
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeApiSchema('fb_threatexchange');

      expect(result.config_schema.fields).toHaveLength(1);
      expect(result.config_schema.fields[0].name).toBe('privacy_group');
    });

    it('falls back to built-in schema on network error', async () => {
      const fetchHTTP = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeApiSchema('ncmec');

      expect(result.config_schema.fields.length).toBeGreaterThan(0);
      expect(result.credentials_schema).not.toBeNull();
    });

    it('returns empty schema for unknown exchange type with no fallback', async () => {
      const fetchHTTP = vi.fn().mockResolvedValue(fail(404));
      const svc = makeService(fetchHTTP);

      const result = await svc.getExchangeApiSchema('unknown_exchange');

      expect(result.config_schema.fields).toHaveLength(0);
      expect(result.credentials_schema).toBeNull();
    });
  });
  describe('addContentToBank', () => {
    const BANK = 'COOP_ORG1_MY_BANK';
    const file = new File([new Uint8Array([1, 2, 3])], 'a.jpg', {
      type: 'image/jpeg',
    });
    const upload = async (metadata?: Record<string, unknown>) => {
      const fetchHTTP = routeFetch({
        [`POST /c/bank/${BANK}/content`]: ok({ id: 7, signals: {} }),
      });
      const result = await makeService(fetchHTTP).addContentToBank(
        { hma_name: BANK, is_private: false },
        { file, contentType: 'photo', metadata },
      );
      const [call] = callsTo(fetchHTTP, 'post', '/content');
      return { result, form: call.body as unknown as FormData };
    };

    it('uploads the file under its content type', async () => {
      const { result, form } = await upload();
      expect(result).toEqual({ id: 7, signals: {} });
      expect([...form.keys()]).toEqual(['photo']);
    });

    it('sends metadata as the one JSON form field HMA reads, with only the keys HMA accepts', async () => {
      const { form } = await upload({
        content_id: 'abc',
        json: { file_name: 'a.jpg' },
      });
      expect([...form.keys()].sort()).toEqual(['metadata', 'photo']);
      expect(
        jsonParse(form.get('metadata') as Parameters<typeof jsonParse>[0]),
      ).toEqual({
        content_id: 'abc',
        json: { file_name: 'a.jpg' },
      });
    });
  });

  describe('checkImageMatchWithDetails', () => {
    const BANKS = ['COOP_ORG1_A', 'COOP_ORG1_B'];

    it("restricts the lookup to the given banks, so HMA does not search other orgs'", async () => {
      const fetchHTTP = routeFetch({
        'GET /m/lookup': ok({ COOP_ORG1_B: [{ bank_content_id: 1 }] }),
      });
      const result = await makeService(fetchHTTP).checkImageMatchWithDetails(
        BANKS,
        'pdq',
        'abc',
      );
      const [call] = callsTo(fetchHTTP, 'get', '/m/lookup');
      expect(new URL(call.url).searchParams.get('banks')).toBe(BANKS.join(','));
      expect(result).toEqual({ matched: true, matchedBanks: ['COOP_ORG1_B'] });
    });

    it('asks HMA nothing when there are no banks to check', async () => {
      const fetchHTTP = routeFetch({});
      const result = await makeService(fetchHTTP).checkImageMatchWithDetails(
        [],
        'pdq',
        'abc',
      );
      expect(fetchHTTP).not.toHaveBeenCalled();
      expect(result).toEqual({ matched: false, matchedBanks: [] });
    });
  });

  describe('CLIP', () => {
    const HASH = 'ab'.repeat(2048);
    const BANKS = ['COOP_ORG1_A', 'COOP_ORG1_B'];

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('is only enabled when the operator sets HMA_CLIP_ENABLED to true', () => {
      const enabled = (value: string | undefined) => {
        vi.stubEnv('HMA_CLIP_ENABLED', value);
        return makeService(vi.fn()).isClipEnabled();
      };
      expect(enabled(undefined)).toBe(false);
      expect(enabled('false')).toBe(false);
      expect(enabled('1')).toBe(false);
      expect(enabled('true')).toBe(true);
    });

    describe('isClipEmbedding', () => {
      it('accepts a hex string', () => {
        expect(isClipEmbedding(HASH)).toBe(true);
      });

      it.each([
        ['undefined', undefined],
        ['a number', 12],
        ['a list', [1, 2]],
        ['an empty string', ''],
        ['a non-hex string', 'not hex!'],
        ['a shorter hex string', 'ab'.repeat(8)],
        ['a longer hex string', 'a'.repeat(4097)],
      ])('rejects %s', (_name, value) => {
        expect(isClipEmbedding(value)).toBe(false);
      });
    });

    describe('findClosestClipMatch', () => {
      const find = async (body: unknown, banks = BANKS) => {
        const fetchHTTP = routeFetch({ 'GET /m/lookup': ok(body) });
        const result = await makeService(fetchHTTP).findClosestClipMatch(
          banks,
          HASH,
        );
        return { result, fetchHTTP };
      };

      it('returns the closest distance across the banks, and the banks that matched', async () => {
        const { result } = await find({
          COOP_ORG1_A: [
            { bank_content_id: 1, distance: '0.08' },
            { bank_content_id: 2, distance: '0.05' },
          ],
          COOP_ORG1_B: [{ bank_content_id: 3, distance: '0.03' }],
        });
        expect(result).toEqual({
          matchedBanks: ['COOP_ORG1_A', 'COOP_ORG1_B'],
          closestDistance: 0.03,
        });
      });

      it('ignores matches beyond the 0.10 cutoff even if HMA returns them', async () => {
        const { result } = await find({
          COOP_ORG1_A: [{ bank_content_id: 1, distance: '0.25' }],
          COOP_ORG1_B: [
            { bank_content_id: 2, distance: '0.30' },
            { bank_content_id: 3, distance: '0.10' },
          ],
        });
        expect(result).toEqual({
          matchedBanks: ['COOP_ORG1_B'],
          closestDistance: 0.1,
        });
      });

      it('looks the embedding up with a GET, which HMA accepts at this length', async () => {
        const { fetchHTTP } = await find({});
        const [call] = callsTo(fetchHTTP, 'get', '/m/lookup');
        const params = new URL(call.url).searchParams;
        expect(params.get('signal_type')).toBe('clip_float');
        expect(params.get('signal')).toBe(HASH);
      });

      it("restricts the lookup to the org's banks", async () => {
        const { fetchHTTP } = await find({});
        const [call] = callsTo(fetchHTTP, 'get', '/m/lookup');
        expect(new URL(call.url).searchParams.get('banks')).toBe(
          BANKS.join(','),
        );
      });

      it('reports no match and no distance when nothing is close enough', async () => {
        const { result } = await find({});
        expect(result).toEqual({
          matchedBanks: [],
          closestDistance: undefined,
        });
      });

      it('ignores banks it was not asked about', async () => {
        const { result } = await find({
          OTHER_BANK: [{ bank_content_id: 9, distance: '0.01' }],
          COOP_ORG1_A: [{ bank_content_id: 1, distance: '0.07' }],
        });
        expect(result).toEqual({
          matchedBanks: ['COOP_ORG1_A'],
          closestDistance: 0.07,
        });
      });

      it('ignores matches without a usable distance, since they cannot be scored', async () => {
        const { result } = await find({
          COOP_ORG1_A: [
            { bank_content_id: 1, distance: '' },
            { bank_content_id: 2, distance: null },
            { bank_content_id: 3, distance: 'n/a' },
          ],
          COOP_ORG1_B: [
            { bank_content_id: 4, distance: 'NaN' },
            { bank_content_id: 5, distance: '0.09' },
          ],
        });
        expect(result).toEqual({
          matchedBanks: ['COOP_ORG1_B'],
          closestDistance: 0.09,
        });
      });

      it('copes with a bank entry that is not a list', async () => {
        const { result } = await find({ COOP_ORG1_A: 'unexpected' });
        expect(result.matchedBanks).toEqual([]);
      });

      it('does not call HMA when there are no banks to look in', async () => {
        const { result, fetchHTTP } = await find({}, []);
        expect(result).toEqual({
          matchedBanks: [],
          closestDistance: undefined,
        });
        expect(fetchHTTP).not.toHaveBeenCalled();
      });

      it('throws when HMA rejects the lookup', async () => {
        const fetchHTTP = routeFetch({ 'GET /m/lookup': fail(503) });
        await expect(
          makeService(fetchHTTP).findClosestClipMatch(BANKS, HASH),
        ).rejects.toThrow('Failed to lookup content: 503');
      });
    });
  });
});
