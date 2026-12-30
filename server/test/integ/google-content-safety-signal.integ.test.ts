/**
 * Integration test: Google Content Safety API image signal
 *
 * Runs the signal through the real IoC container, SignalsService.runSignal,
 * and the database-backed SignalAuthService. The image is downloaded from a
 * local HTTP server; only the Google classify request is stubbed.
 *
 * Run with: pnpm --filter server run test:integ
 * Requires: `pnpm run up && pnpm run db:update`
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { ScalarTypes } from '@roostorg/coop-types';
import { uid } from 'uid';
import { Headers } from 'undici';

import {
  fetchHTTP as realFetchHTTP,
  type CoopRequestQuery,
  type CoopResponse,
  type FetchHTTP,
  type HandleResponseBody,
} from '../../services/networkingService/index.js';
import {
  Integration,
  SignalType,
} from '../../services/signalsService/index.js';
import { jsonParse, type JsonOf } from '../../utils/encoding.js';
import createOrg from '../fixtureHelpers/createOrg.js';
import { type RecordedFetchHTTPCall } from '../fixtureHelpers/makeStubFetchHTTP.js';
import {
  makeIntegrationServer,
  type IntegrationServer,
} from './setupIntegrationServer.js';

const IMAGE_PATH = fileURLToPath(
  new URL('../fixtures/content-safety-test-image.png', import.meta.url),
);
const IMAGE_ROUTE = '/content-safety-test-image.png';
const CLASSIFY_URL =
  'https://contentsafety.googleapis.com/v1beta1/images:classify';
const API_KEY = 'integ-google-content-safety-key';

function makeGoogleContentSafetyFetchStub(delegate: () => FetchHTTP) {
  const calls: RecordedFetchHTTPCall[] = [];
  const respond = <T extends HandleResponseBody>(
    body: unknown,
  ): CoopResponse<T> =>
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the stub returns a canned body through a slot typed by the caller's T.
    ({
      status: 200,
      ok: true,
      headers: new Headers(),
      body,
    }) as CoopResponse<T>;
  const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
    query: CoopRequestQuery<T>,
  ): Promise<CoopResponse<T>> => {
    const { url, method, body, headers } = query;
    // eslint-disable-next-line functional/immutable-data -- request recorder mutates by design
    calls.push({ url, method, body, headers });

    if (url.startsWith(CLASSIFY_URL)) {
      if (method !== 'post' || !url.startsWith(`${CLASSIFY_URL}?key=`)) {
        throw new Error(`stub fetchHTTP: unexpected request ${method} ${url}`);
      }
      return respond<T>({
        reviewPriorities: ['HIGH'],
        model_version: 'integ-test',
      });
    }
    return delegate()(query);
  };
  return { fetchHTTP, calls };
}

async function startImageServer(): Promise<{
  url: string;
  bytes: Buffer;
  close: () => Promise<void>;
}> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test fixture path
  const bytes = await readFile(IMAGE_PATH);
  const server: Server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === IMAGE_ROUTE) {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(bytes);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}${IMAGE_ROUTE}`,
    bytes,
    close: async () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe('Google Content Safety image signal (integration)', () => {
  const orgId = uid();
  const orgWithoutKeyId = uid();
  let harness: IntegrationServer | undefined;
  let realFetch: FetchHTTP | undefined;
  let fetchStub: ReturnType<typeof makeGoogleContentSafetyFetchStub>;
  let imageServer: Awaited<ReturnType<typeof startImageServer>> | undefined;
  let imageUrl = '';
  let imageBytes: Buffer = Buffer.alloc(0);
  let orgCleanup: (() => Promise<unknown>) | undefined;
  let orgWithoutKeyCleanup: (() => Promise<unknown>) | undefined;
  const previousAllowLocalhost = process.env.ALLOW_USER_INPUT_LOCALHOST_URIS;

  beforeAll(async () => {
    // The image is served from loopback, which untrusted-URL fetches reject unless this is set.
    process.env.ALLOW_USER_INPUT_LOCALHOST_URIS = 'true';
    imageServer = await startImageServer();
    imageUrl = imageServer.url;
    imageBytes = imageServer.bytes;

    fetchStub = makeGoogleContentSafetyFetchStub(() => {
      if (realFetch == null) throw new Error('harness not initialized');
      return realFetch;
    });
    harness = await makeIntegrationServer({
      mockedDeps: { fetchHTTP: fetchStub.fetchHTTP },
    });
    realFetch = realFetchHTTP.bind(null, harness.deps.Tracer) as FetchHTTP;

    const orgFixture = await createOrg(
      {
        KyselyPg: harness.deps.KyselyPg,
        ModerationConfigService: harness.deps.ModerationConfigService,
        ApiKeyService: harness.deps.ApiKeyService,
      },
      orgId,
    );
    orgCleanup = orgFixture.cleanup;

    const otherOrgFixture = await createOrg(
      {
        KyselyPg: harness.deps.KyselyPg,
        ModerationConfigService: harness.deps.ModerationConfigService,
        ApiKeyService: harness.deps.ApiKeyService,
      },
      orgWithoutKeyId,
    );
    orgWithoutKeyCleanup = otherOrgFixture.cleanup;

    await harness.deps.SignalAuthService.set(
      Integration.GOOGLE_CONTENT_SAFETY_API,
      orgId,
      { apiKey: API_KEY },
    );
  });

  afterAll(async () => {
    await harness?.deps.SignalAuthService.delete(
      Integration.GOOGLE_CONTENT_SAFETY_API,
      orgId,
    );
    await orgCleanup?.();
    await orgWithoutKeyCleanup?.();
    await harness?.shutdown();
    await imageServer?.close();
    if (previousAllowLocalhost === undefined) {
      delete process.env.ALLOW_USER_INPUT_LOCALHOST_URIS;
    } else {
      process.env.ALLOW_USER_INPUT_LOCALHOST_URIS = previousAllowLocalhost;
    }
  });

  async function runImageSignal(targetOrgId: string) {
    if (!harness) throw new Error('harness not initialized');
    return harness.deps.SignalsService.runSignal({
      signal: {
        orgId: targetOrgId,
        signalId: { type: SignalType.GOOGLE_CONTENT_SAFETY_API_IMAGE },
      },
      input: {
        orgId: targetOrgId,
        value: { type: ScalarTypes.IMAGE, value: { url: imageUrl } },
        matchingValues: undefined,
        actionPenalties: undefined,
      },
    });
  }

  it('downloads the image and returns the Google priority using the org key', async () => {
    const callsBefore = fetchStub.calls.length;

    const result = await runImageSignal(orgId);

    expect(result.score).toBe('HIGH');
    const newCalls = fetchStub.calls.slice(callsBefore);
    expect(newCalls.map((c) => [c.method, c.url])).toEqual([
      ['get', imageUrl],
      ['post', `${CLASSIFY_URL}?key=${API_KEY}`],
    ]);
    const sent = jsonParse(newCalls[1].body as JsonOf<unknown>) as {
      images: string[];
    };
    expect(sent.images).toEqual([imageBytes.toString('base64')]);
  });

  it('fails when the org has no stored Google key', async () => {
    const callsBefore = fetchStub.calls.length;

    await expect(runImageSignal(orgWithoutKeyId)).rejects.toThrow(
      'Missing API credentials',
    );
    expect(fetchStub.calls.slice(callsBefore)).toHaveLength(0);
  });
});
