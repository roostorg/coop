import { vi } from 'vitest';

import submitContent from './submitContent.js';

function makeDeps(insertItem: () => Promise<void>) {
  const itemType = {
    id: 'type-1',
    name: 'post',
    kind: 'CONTENT',
    schema: [{ name: 'text', type: 'STRING', required: true, container: null }],
    schemaFieldRoles: {},
  };
  return {
    ContentApiLogger: { logContentApiRequest: vi.fn(async () => {}) },
    RuleEngine: {
      runEnabledRules: vi.fn(async () => ({
        getDerivedFieldValue: vi.fn(),
        actionsTriggered: Promise.resolve([]),
      })),
    },
    Tracer: {
      traced: (_descriptor: unknown, fn: unknown) => fn,
      getActiveSpan: () => undefined,
    },
    ModerationConfigService: {
      getItemTypes: async () => [itemType],
      getDefaultUserType: async () => ({ id: 'user-type-1' }),
    },
    Meter: { itemSubmissionsCounter: { add: vi.fn() } },
    ItemInvestigationService: { insertItem: vi.fn(insertItem) },
  };
}

async function postContent(deps: ReturnType<typeof makeDeps>) {
  const res = {
    status: vi.fn(() => res),
    send: vi.fn(),
    end: vi.fn(),
  };
  const next = vi.fn();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handler = submitContent(deps as any);
  await handler(
    {
      orgId: 'org-1',
      originalUrl: '/api/v1/content',
      body: {
        contentType: 'post',
        contentId: 'content-1',
        content: { text: 'hello' },
        sync: true,
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    res as any,
    next,
  );
  return { res, next };
}

describe('submitContent', () => {
  test('stores the submission before running rules', async () => {
    const deps = makeDeps(async () => {});
    const { res, next } = await postContent(deps);

    const { insertItem } = deps.ItemInvestigationService;
    const { runEnabledRules } = deps.RuleEngine;
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(insertItem).toHaveBeenCalledTimes(1);
    expect(insertItem).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 'org-1',
        itemSubmission: expect.objectContaining({
          itemId: 'content-1',
          submissionTime: expect.any(Date),
        }),
      }),
    );
    expect(insertItem.mock.invocationCallOrder[0]).toBeLessThan(
      runEnabledRules.mock.invocationCallOrder[0],
    );
  });

  test('still runs rules when storing the submission fails', async () => {
    const deps = makeDeps(async () => {
      throw new Error('storage unavailable');
    });
    const { res } = await postContent(deps);

    expect(deps.ItemInvestigationService.insertItem).toHaveBeenCalled();
    expect(deps.RuleEngine.runEnabledRules).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('runs rules after one second when storing has not finished', async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps(async () => new Promise<void>(() => {}));
      const posted = postContent(deps);

      await vi.advanceTimersByTimeAsync(999);
      expect(deps.RuleEngine.runEnabledRules).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      const { res } = await posted;

      expect(deps.RuleEngine.runEnabledRules).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
