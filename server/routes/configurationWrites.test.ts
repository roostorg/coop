import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { vi } from 'vitest';

import { type Dependencies } from '../iocContainer/index.js';
import { makeItemTypeNameAlreadyExistsError } from '../services/moderationConfigService/index.js';
import { createBodySchemaValidator } from '../utils/bodySchemaValidation.js';
import { makeNotFoundError, sanitizeError } from '../utils/errors.js';
import actions from './action/ActionRoutes.js';
import itemTypes from './item_types/ItemTypeRoutes.js';
import policies from './policies/PoliciesRoutes.js';

const orgId = 'org-1';
const apiKey = 'valid-key';
const readOnlyKey = 'read-only-key';
const callbackEditorKey = 'callback-editor-key';
const callbackOnlyKey = 'callback-only-key';
const newCallbackUrl = 'https://example.com/new-callback';
const field = {
  name: 'title',
  type: 'STRING',
  required: true,
  container: null,
} as const;
const item = {
  id: 'item-type-1',
  orgId,
  kind: 'CONTENT',
  name: 'Post',
  description: null,
  schema: [field],
  schemaFieldRoles: { displayName: 'title' },
  version: 'version-1',
  schemaVariant: 'original',
} as const;
const { orgId: _itemOrgId, ...publicItem } = item;
const policy = {
  id: 'policy-1',
  orgId,
  name: 'Spam',
  parentId: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  policyText: null,
  enforcementGuidelines: null,
  policyType: null,
  semanticVersion: 1,
  userStrikeCount: 0,
  applyUserStrikeCountConfigToChildren: false,
  penalty: 'NONE',
} as const;
const action = {
  id: 'action-1',
  orgId,
  name: 'Remove',
  description: null,
  actionType: 'CUSTOM_ACTION',
  callbackUrl: 'https://example.com/remove',
  callbackUrlHeaders: null,
  callbackUrlBody: null,
  customMrtApiParams: null,
  applyUserStrikes: false,
  penalty: 'NONE',
} as const;

function harness() {
  const trx = { transaction: 'item-type' };
  const config = {
    createContentType: vi.fn().mockResolvedValue(item),
    createThreadType: vi.fn().mockResolvedValue(item),
    createUserType: vi.fn().mockResolvedValue(item),
    updateContentType: vi.fn().mockResolvedValue(item),
    updateThreadType: vi.fn().mockResolvedValue(item),
    updateUserType: vi.fn().mockResolvedValue(item),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const review = {
    setHiddenFieldsForItemType: vi.fn().mockResolvedValue(undefined),
  };
  const service = {
    getItemType: vi.fn().mockResolvedValue(item),
    createPolicy: vi.fn().mockResolvedValue(policy),
    updatePolicy: vi.fn().mockResolvedValue(policy),
    createAction: vi.fn().mockResolvedValue(action),
    updateCustomAction: vi.fn().mockResolvedValue(action),
    getActionItemTypeIds: vi
      .fn()
      .mockResolvedValue(new Map([[action.id, [item.id]]])),
    getActions: vi.fn().mockResolvedValue([]),
    forTransaction: vi.fn().mockReturnValue(config),
    invalidateLatestItemTypesCache: vi.fn().mockResolvedValue(undefined),
  };
  const manualReviewTool = {
    forTransaction: vi.fn().mockReturnValue(review),
  };
  const executeTransaction = vi
    .fn()
    .mockImplementation(async (run: (transaction: unknown) => unknown) =>
      run(trx),
    );
  const kysely = {
    transaction: vi.fn().mockReturnValue({ execute: executeTransaction }),
  };
  const permissionsByKey = new Map([
    [apiKey, ['config:write']],
    [readOnlyKey, ['config:read']],
    [callbackEditorKey, ['config:write', 'actions:configure-callbacks']],
    [callbackOnlyKey, ['actions:configure-callbacks']],
    ['execute-key', ['actions:execute']],
  ]);
  const apiKeys = {
    validateApiKey: vi.fn().mockImplementation(async (key: string) => {
      const permissions = permissionsByKey.get(key);
      return permissions ? { orgId, permissions } : null;
    }),
  };
  const deps = {
    ApiKeyService: apiKeys,
    Tracer: { getActiveSpan: () => undefined },
    KyselyPg: kysely,
    ModerationConfigService: service,
    ManualReviewToolService: manualReviewTool,
  } as unknown as Dependencies;
  const app = express();
  app.use(express.json());
  for (const controller of [itemTypes, policies, actions]) {
    for (const definition of controller.routes) {
      const handler = definition.handler(deps);
      const handlers = Array.isArray(handler) ? handler : [handler];
      app[definition.method](
        `/api/v1${controller.pathPrefix}${definition.path}`,
        ...(definition.bodySchema
          ? [createBodySchemaValidator(definition.bodySchema), ...handlers]
          : handlers),
      );
    }
  }
  app.use(((error, _req, res, _next) => {
    const safe = sanitizeError(error);
    res.status(safe.status).json({ errors: [safe] });
  }) satisfies ErrorRequestHandler);
  return {
    app,
    service,
    config,
    manualReviewTool,
    review,
    apiKeys,
    trx,
    executeTransaction,
  };
}

// Supertest's chainable Test is thenable, but awaiting it would execute the request.

const auth = (testRequest: request.Test, key = apiKey) =>
  testRequest.set('x-api-key', key);

describe('configuration write REST routes', () => {
  it.each([
    [
      'post',
      '/actions/custom',
      { name: 'Custom', callbackUrl: 'https://example.com' },
    ],
    ['patch', '/actions/action-1', { name: 'Updated' }],
    [
      'post',
      '/item_types',
      { kind: 'CONTENT', name: 'Post', schema: [field], schemaFieldRoles: {} },
    ],
    ['patch', '/item_types/item-type-1', { name: 'Updated' }],
    ['post', '/policies', { name: 'Spam' }],
    ['patch', '/policies/policy-1', { name: 'Updated' }],
  ] as const)(
    'rejects a read-only key for %s %s',
    async (method, path, body) => {
      const { app } = harness();
      await request(app)
        [method](`/api/v1${path}`)
        .set('x-api-key', readOnlyKey)
        .send(body)
        .expect(403);
    },
  );

  it.each([
    ['CONTENT', 'createContentType'],
    ['THREAD', 'createThreadType'],
    ['USER', 'createUserType'],
  ] as const)(
    'creates a %s item type and its hidden fields in the same transaction',
    async (kind, method) => {
      const { app, service, config, manualReviewTool, review, trx } = harness();
      config[method].mockResolvedValueOnce({ ...item, kind });
      const response = await auth(request(app).post('/api/v1/item_types/'))
        .send({
          kind,
          name: 'Post',
          schema: [field],
          schemaFieldRoles: { displayName: 'title' },
          hiddenFields: ['title'],
        })
        .expect(201);

      expect(response.body).toEqual({ ...publicItem, kind });
      expect(service.forTransaction).toHaveBeenCalledWith(trx);
      expect(manualReviewTool.forTransaction).toHaveBeenCalledWith(trx);
      expect(config[method]).toHaveBeenCalledWith(orgId, {
        name: 'Post',
        description: null,
        schema: [field],
        schemaFieldRoles: { displayName: 'title' },
      });
      expect(review.setHiddenFieldsForItemType).toHaveBeenCalledWith({
        orgId,
        itemTypeId: item.id,
        hiddenFields: ['title'],
      });
      expect(service.invalidateLatestItemTypesCache).toHaveBeenCalledWith(
        orgId,
      );
      expect(config.close).toHaveBeenCalledOnce();
    },
  );

  it('patches an item type, omitting roles or completely clearing supplied roles', async () => {
    const { app, service, config, review } = harness();
    await auth(request(app).patch(`/api/v1/item_types/${item.id}`))
      .send({ name: 'Renamed', hiddenFields: [] })
      .expect(200, publicItem);
    expect(config.updateContentType).toHaveBeenLastCalledWith(orgId, {
      id: item.id,
      name: 'Renamed',
    });
    expect(review.setHiddenFieldsForItemType).toHaveBeenCalledWith({
      orgId,
      itemTypeId: item.id,
      hiddenFields: [],
    });

    await auth(request(app).patch(`/api/v1/item_types/${item.id}`))
      .send({ schemaFieldRoles: {} })
      .expect(200);
    expect(config.updateContentType).toHaveBeenLastCalledWith(orgId, {
      id: item.id,
      schemaFieldRoles: {
        displayName: null,
        createdAt: null,
        creatorId: null,
        isDeleted: null,
        ipAddress: null,
        parentId: null,
        threadId: null,
      },
    });
    expect(review.setHiddenFieldsForItemType).toHaveBeenCalledTimes(1);
    expect(config.close).toHaveBeenCalledTimes(2);
    expect(service.invalidateLatestItemTypesCache.mock.calls).toEqual([
      [orgId],
      [orgId],
    ]);
  });

  it.each([
    ['THREAD', 'updateThreadType'],
    ['USER', 'updateUserType'],
  ] as const)(
    'patches a %s item type and its hidden fields in the same transaction',
    async (kind, method) => {
      const { app, service, config, review } = harness();
      service.getItemType.mockResolvedValueOnce({ ...item, kind });

      await auth(request(app).patch(`/api/v1/item_types/${item.id}`))
        .send({ hiddenFields: ['title'] })
        .expect(200);

      expect(config[method]).toHaveBeenCalledWith(orgId, { id: item.id });
      expect(review.setHiddenFieldsForItemType).toHaveBeenCalledWith({
        orgId,
        itemTypeId: item.id,
        hiddenFields: ['title'],
      });
      expect(service.invalidateLatestItemTypesCache).toHaveBeenCalledWith(
        orgId,
      );
    },
  );

  it('propagates hidden-field setter errors from an item-type transaction', async () => {
    const { app, service, config, review } = harness();
    review.setHiddenFieldsForItemType.mockRejectedValueOnce(
      new Error('hidden field failure'),
    );

    await auth(request(app).post('/api/v1/item_types/'))
      .send({
        kind: 'CONTENT',
        name: 'Post',
        schema: [field],
        schemaFieldRoles: {},
        hiddenFields: ['title'],
      })
      .expect(500);
    expect(service.invalidateLatestItemTypesCache).not.toHaveBeenCalled();
    expect(config.close).toHaveBeenCalledOnce();
  });

  it('does not invalidate the item-type cache when the transaction commit fails', async () => {
    const { app, service, trx, executeTransaction } = harness();
    executeTransaction.mockImplementationOnce(
      async (run: (transaction: unknown) => unknown) => {
        await run(trx);
        throw new Error('commit failure');
      },
    );

    await auth(request(app).post('/api/v1/item_types/'))
      .send({
        kind: 'CONTENT',
        name: 'Post',
        schema: [field],
        schemaFieldRoles: {},
      })
      .expect(500);
    expect(service.invalidateLatestItemTypesCache).not.toHaveBeenCalled();
  });

  it('creates a policy with the API-key invoker and exact public output', async () => {
    const { app, service } = harness();
    const response = await auth(request(app).post('/api/v1/policies/'))
      .send({ name: 'Spam' })
      .expect(201);
    expect(response.body).toEqual({
      id: 'policy-1',
      name: 'Spam',
      parentId: null,
      policyText: null,
      enforcementGuidelines: null,
      policyType: null,
      semanticVersion: 1,
      userStrikeCount: 0,
      applyUserStrikeCountConfigToChildren: false,
      penalty: 'NONE',
    });
    expect(service.createPolicy).toHaveBeenCalledWith({
      orgId,
      policy: {
        name: 'Spam',
        parentId: null,
        policyText: null,
        enforcementGuidelines: null,
        policyType: null,
      },
      invokedBy: { type: 'organizationApiKey', orgId },
    });
  });

  it('patches a policy for its organization with the API-key invoker', async () => {
    const { app, service } = harness();
    await auth(request(app).patch(`/api/v1/policies/${policy.id}`))
      .send({ policyText: null })
      .expect(200);
    expect(service.updatePolicy).toHaveBeenCalledWith({
      orgId,
      policy: { id: policy.id, policyText: null },
      invokedBy: { type: 'organizationApiKey', orgId },
    });
  });

  it('creates a custom action with defaults and exact public output', async () => {
    const { app, service } = harness();
    const response = await auth(
      request(app).post('/api/v1/actions/custom'),
      callbackEditorKey,
    )
      .send({ name: 'Remove', callbackUrl: action.callbackUrl })
      .expect(201);
    expect(response.body).toEqual({
      id: action.id,
      name: 'Remove',
      description: null,
      actionType: 'CUSTOM_ACTION',
      applyUserStrikes: false,
      penalty: 'NONE',
      itemTypeIds: [],
      parameters: [],
    });
    expect(service.createAction).toHaveBeenCalledWith(orgId, {
      name: 'Remove',
      description: null,
      itemTypeIds: [],
      callbackUrl: action.callbackUrl,
      callbackUrlHeaders: null,
      callbackUrlBody: null,
      applyUserStrikes: false,
      parameters: [],
      type: 'CUSTOM_ACTION',
    });
  });

  it('patches custom action nullable objects and replaces arrays', async () => {
    const { app, service } = harness();
    const parameters = [
      {
        name: 'reason',
        displayName: 'Reason',
        type: 'STRING',
        required: false,
      },
    ];
    await auth(
      request(app).patch(`/api/v1/actions/${action.id}`),
      callbackEditorKey,
    )
      .send({
        callbackUrl: newCallbackUrl,
        callbackUrlHeaders: null,
        callbackUrlBody: { reason: '{{reason}}' },
        itemTypeIds: [],
        parameters,
      })
      .expect(200);
    expect(service.updateCustomAction).toHaveBeenCalledWith(orgId, {
      actionId: action.id,
      patch: {
        callbackUrl: newCallbackUrl,
        callbackUrlHeaders: null,
        callbackUrlBody: { reason: '{{reason}}' },
        parameters,
      },
      itemTypeIds: [],
    });
    expect(service.getActionItemTypeIds).toHaveBeenCalledWith({ orgId });
  });

  it('rejects creating a custom action with only config:write', async () => {
    const { app } = harness();
    await auth(request(app).post('/api/v1/actions/custom'))
      .send({ name: 'Remove', callbackUrl: action.callbackUrl })
      .expect(403);
  });

  it.each([
    ['URL', { callbackUrl: newCallbackUrl, callbackUrlHeaders: null }],
    ['headers', { callbackUrlHeaders: null }],
    ['body', { callbackUrlBody: null }],
  ] as const)(
    'rejects changing callback %s with only config:write',
    async (_, body) => {
      const { app } = harness();
      await auth(request(app).patch(`/api/v1/actions/${action.id}`))
        .send(body)
        .expect(403);
    },
  );

  it('does not let the callback grant replace config:write', async () => {
    const { app } = harness();
    await auth(
      request(app).patch(`/api/v1/actions/${action.id}`),
      callbackOnlyKey,
    )
      .send({ callbackUrlHeaders: null })
      .expect(403);
  });

  it('allows action metadata edits with only config:write', async () => {
    const { app } = harness();
    await auth(request(app).patch(`/api/v1/actions/${action.id}`))
      .send({ name: 'Updated' })
      .expect(200);
  });

  it('rejects a callback URL patch without explicit headers', async () => {
    const { app, service } = harness();
    const response = await auth(
      request(app).patch(`/api/v1/actions/${action.id}`),
      callbackEditorKey,
    )
      .send({ callbackUrl: newCallbackUrl })
      .expect(400);
    expect(response.body.errors[0].detail).toContain('callbackUrlHeaders');
    expect(service.updateCustomAction).not.toHaveBeenCalled();
  });

  it.each([
    [
      'post',
      '/api/v1/actions/custom',
      { name: 'Remove', callbackUrl: 'not a URL' },
    ],
    [
      'patch',
      `/api/v1/actions/${action.id}`,
      { callbackUrl: 'ftp://example.com/callback', callbackUrlHeaders: null },
    ],
  ] as const)(
    'rejects an invalid callback URL on %s',
    async (method, url, body) => {
      const { app } = harness();
      const response = await auth(request(app)[method](url), callbackEditorKey)
        .send(body)
        .expect(400);
      expect(response.body.errors[0].detail).toContain('/callbackUrl');
    },
  );

  it.each([
    [
      'post',
      '/api/v1/item_types/',
      { kind: 'CONTENT', name: 'Post', schema: [field], schemaFieldRoles: {} },
    ],
    ['patch', `/api/v1/item_types/${item.id}`, { name: 'Post' }],
    ['post', '/api/v1/policies/', { name: 'Spam' }],
    ['patch', `/api/v1/policies/${policy.id}`, { name: 'Spam' }],
    [
      'post',
      '/api/v1/actions/custom',
      { name: 'Remove', callbackUrl: action.callbackUrl },
    ],
    ['patch', `/api/v1/actions/${action.id}`, { name: 'Remove' }],
  ] as const)(
    '%s %s rejects missing authentication',
    async (method, url, body) => {
      const { app, service } = harness();
      const response = await request(app)[method](url).send(body).expect(401);
      expect(response.body.errors[0]).toMatchObject({
        status: 401,
        title: 'Invalid API Key',
        type: ['/errors/authentication-failed-or-missing'],
      });
      expect(
        Object.values(service).every((mock) => mock.mock.calls.length === 0),
      ).toBe(true);
    },
  );

  it.each([
    [
      'item create missing required roles',
      'post',
      '/api/v1/item_types/',
      { kind: 'CONTENT', name: 'Post', schema: [field] },
    ],
    [
      'item patch immutable kind',
      'patch',
      `/api/v1/item_types/${item.id}`,
      { kind: 'USER' },
    ],
    [
      'policy create unknown orgId',
      'post',
      '/api/v1/policies/',
      { name: 'Spam', orgId: 'other' },
    ],
    [
      'policy patch unknown id field',
      'patch',
      `/api/v1/policies/${policy.id}`,
      { id: 'other' },
    ],
    [
      'action create malformed callback object',
      'post',
      '/api/v1/actions/custom',
      { name: 'Remove', callbackUrl: action.callbackUrl, callbackUrlBody: [] },
    ],
    [
      'action patch malformed parameters',
      'patch',
      `/api/v1/actions/${action.id}`,
      { parameters: {} },
    ],
  ] as const)(
    'rejects %s before calling a service',
    async (_name, method, url, body) => {
      const { app, service } = harness();
      const response = await auth(request(app)[method](url))
        .send(body)
        .expect(400);
      expect(response.body.errors[0]).toMatchObject({
        status: 400,
        title: 'Request body failed schema validation.',
      });
      expect(
        Object.values(service).every((mock) => mock.mock.calls.length === 0),
      ).toBe(true);
    },
  );

  it('returns 404 for a missing item type before mutation', async () => {
    const { app, service, config } = harness();
    service.getItemType.mockResolvedValueOnce(undefined);
    await auth(request(app).patch(`/api/v1/item_types/${item.id}`))
      .send({ name: 'Renamed' })
      .expect(404);
    expect(service.getItemType).toHaveBeenCalledWith(
      expect.objectContaining({ orgId }),
    );
    expect(config.updateContentType).not.toHaveBeenCalled();
  });

  it('propagates a missing policy from the update service as 404', async () => {
    const { app, service } = harness();
    service.updatePolicy.mockRejectedValueOnce(
      makeNotFoundError('Policy not found', { shouldErrorSpan: true }),
    );
    await auth(request(app).patch(`/api/v1/policies/${policy.id}`))
      .send({ name: 'Renamed' })
      .expect(404);
  });

  it('propagates a service conflict response', async () => {
    const { app, config } = harness();
    config.createContentType.mockRejectedValueOnce(
      makeItemTypeNameAlreadyExistsError({ shouldErrorSpan: false }),
    );
    const response = await auth(request(app).post('/api/v1/item_types/'))
      .send({
        kind: 'CONTENT',
        name: 'Post',
        schema: [field],
        schemaFieldRoles: {},
      })
      .expect(409);
    expect(response.body.errors).toEqual([
      {
        status: 409,
        type: ['/errors/unique-violation'],
        title:
          'An item type with that name already exists in this organization.',
      },
    ]);
  });

  it('keeps POST /actions mapped to submitAction rather than createAction', async () => {
    const { app, service } = harness();
    const response = await request(app)
      .post('/api/v1/actions/')
      .set('x-api-key', 'execute-key')
      .send({ actionId: action.id, itemId: 'post-1', itemTypeId: item.id })
      .expect(400);
    expect(response.body.errors[0].title).toBe('Invalid Action');
    expect(service.getActions).toHaveBeenCalledWith({
      orgId,
      ids: [action.id],
      readFromReplica: true,
    });
    expect(service.createAction).not.toHaveBeenCalled();
  });
});
