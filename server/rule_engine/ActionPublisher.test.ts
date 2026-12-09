import { vi, type Mock } from 'vitest';

/**
 * Unit tests for ActionPublisher to verify action execution logging behavior.
 *
 * This test file specifically verifies the fix for the double-logging bug where
 * N triggered actions would result in N² log entries due to logging all actions
 * on each iteration instead of just the current one.
 */

import getBottle, { type Dependencies } from '../iocContainer/index.js';
import { ActionType } from '../services/moderationConfigService/index.js';
import { type CorrelationId } from '../utils/correlationIds.js';
import { jsonParse, type JsonOf } from '../utils/encoding.js';
import {
  ActionPublisher,
  WEBHOOK_DELIVERY_BUDGET_MS,
} from './ActionPublisher.js';
import { RuleEnvironment } from './RuleEngine.js';

/** The dispatch outcome passed with the only logged execution. */
function loggedDispatch(logActionExecutions: Mock) {
  expect(logActionExecutions).toHaveBeenCalledTimes(1);
  return logActionExecutions.mock.calls[0]?.[0].dispatch as {
    webhookId: string;
    attemptLog: Array<Record<string, unknown>>;
  };
}

/** A fetchHTTP response with a real header set and body stream. */
function fakeResponse(
  status: number,
  body = '',
  headers: Record<string, string> = {},
) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        if (body !== '') {
          controller.enqueue(new TextEncoder().encode(body));
        }
        controller.close();
      },
    }),
  };
}

type IsolatedPublisherOptions = {
  fetchHTTP: Mock;
  manualReviewToolService?: Partial<Dependencies['ManualReviewToolService']>;
  ncmecService?: Partial<Dependencies['NcmecService']>;
  itemInvestigationService?: Partial<Dependencies['ItemInvestigationService']>;
  getItemTypeEventuallyConsistent?: Dependencies['getItemTypeEventuallyConsistent'];
  userStrikeService?: Partial<Dependencies['UserStrikeService']>;
};

function makeNoopTracer(): Dependencies['Tracer'] {
  return {
    addActiveSpan: (_meta: unknown, fn: (span: unknown) => unknown) =>
      fn({
        setAttribute: () => {},
        recordException: () => {},
        isRecording: () => false,
      }),
    getActiveSpan: () => undefined,
  } as unknown as Dependencies['Tracer'];
}

function makeIsolatedPublisher(opts: IsolatedPublisherOptions) {
  const logActionExecutions = vi.fn().mockResolvedValue(undefined);
  const actionExecutionLogger = {
    logActionExecutions,
  } as unknown as Dependencies['ActionExecutionLogger'];
  const signingKeyPairService = {
    sign: vi.fn().mockResolvedValue(undefined),
  } as unknown as Dependencies['SigningKeyPairService'];
  const itemInvestigationService = (opts.itemInvestigationService ?? {
    getItemByIdentifier: vi.fn().mockResolvedValue(undefined),
  }) as Dependencies['ItemInvestigationService'];
  const userStrikeService = {
    applyUserStrikeFromPublishedActions: vi.fn().mockResolvedValue(undefined),
    getUserStrikeValue: vi.fn().mockResolvedValue(0),
    findMostSeverePolicyViolationFromActions: vi
      .fn()
      .mockReturnValue(undefined),
    ...opts.userStrikeService,
  } as unknown as Dependencies['UserStrikeService'];
  const getItemTypeEventuallyConsistent =
    opts.getItemTypeEventuallyConsistent ??
    vi.fn().mockResolvedValue(undefined);
  const publisher = new ActionPublisher(
    actionExecutionLogger,
    makeNoopTracer(),
    opts.fetchHTTP,
    signingKeyPairService,
    (opts.manualReviewToolService ??
      {}) as Dependencies['ManualReviewToolService'],
    (opts.ncmecService ?? {}) as Dependencies['NcmecService'],
    itemInvestigationService,
    userStrikeService,
    getItemTypeEventuallyConsistent,
  );
  return { publisher, logActionExecutions };
}

describe('ActionPublisher', () => {
  let container: Dependencies;
  let actionPublisher: ActionPublisher;

  beforeAll(async () => {
    ({ container } = await getBottle());
    actionPublisher = container.ActionPublisher;
  });

  afterAll(async () => {
    await container.closeSharedResourcesForShutdown();
  });

  describe('publishActions', () => {
    it('should log each action execution exactly once (not N² times)', async () => {
      const logSpy = vi.spyOn(
        container.ActionExecutionLogger,
        'logActionExecutions',
      );

      // Use 2 actions to catch the N² bug
      // With the bug: 2 actions → 2² = 4 log entries
      // With the fix: 2 actions → 2 log entries
      const triggeredActions = [
        {
          action: {
            id: 'action-1',
            orgId: 'org-123',
            name: 'Action 1',
            description: null,
            applyUserStrikes: false,
            penalty: 'NONE' as const,
            actionType: ActionType.CUSTOM_ACTION,
            callbackUrl: 'https://example.com/action1',
            callbackUrlHeaders: null,
            callbackUrlBody: null,
            customMrtApiParams: null,
          },
          policies: [
            {
              id: 'policy-1',
              name: 'Policy 1',
              penalty: 'NONE' as const,
              userStrikeCount: 0,
            },
          ],
          matchingRules: [
            {
              id: 'rule-1',
              name: 'Rule 1',
              version: '1',
              tags: [],
              policies: [],
            },
          ],
          ruleEnvironment: RuleEnvironment.LIVE,
        },
        {
          action: {
            id: 'action-2',
            orgId: 'org-123',
            name: 'Action 2',
            description: null,
            applyUserStrikes: false,
            penalty: 'NONE' as const,
            actionType: ActionType.CUSTOM_ACTION,
            callbackUrl: 'https://example.com/action2',
            callbackUrlHeaders: null,
            callbackUrlBody: null,
            customMrtApiParams: null,
          },
          policies: [
            {
              id: 'policy-2',
              name: 'Policy 2',
              penalty: 'NONE' as const,
              userStrikeCount: 0,
            },
          ],
          matchingRules: [
            {
              id: 'rule-2',
              name: 'Rule 2',
              version: '1',
              tags: [],
              policies: [],
            },
          ],
          ruleEnvironment: RuleEnvironment.LIVE,
        },
      ];

      const executionContext = {
        orgId: 'org-123',
        correlationId: 'post-content:abc123' as CorrelationId<'post-content'>,
        targetItem: {
          itemId: 'item-123',
          itemType: {
            id: 'type-123',
            kind: 'CONTENT' as const,
            name: 'Social Post',
          },
        },
      };

      await actionPublisher.publishActions(triggeredActions, executionContext);

      // With the fix: called 2 times (once per action)
      expect(logSpy).toHaveBeenCalledTimes(2);

      // Each call should log exactly one execution
      logSpy.mock.calls.forEach((call) => {
        expect(call[0].executions).toHaveLength(1);
      });

      logSpy.mockRestore();
    });

    it('builds the CUSTOM_ACTION webhook body with parameters merged into `custom` and actorNote at the top level', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const { publisher } = makeIsolatedPublisher({ fetchHTTP });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-webhook',
              orgId: 'org-789',
              name: 'Ban User',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: { source: 'mrt' },
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
            customMrtApiParamDecisionPayload: {
              num_days: 30,
              reason: 'spam',
            },
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:body-shape' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'item-789',
            itemType: {
              id: 'type-789',
              kind: 'CONTENT' as const,
              name: 'Social Post',
            },
          },
          actorEmail: 'mod@example.com',
          actorNote: 'Repeat offender',
        },
      );

      expect(fetchHTTP).toHaveBeenCalledTimes(1);
      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);

      expect(sentBody.custom).toEqual({
        source: 'mrt',
        num_days: 30,
        reason: 'spam',
      });
      // `actorNote` is a top-level field, NOT under `custom`, so it can't
      // collide with a user-defined parameter named `actorNote`.
      expect(sentBody.actorNote).toBe('Repeat offender');
      expect(sentBody.custom.actorNote).toBeUndefined();
      expect(sentBody.actorEmail).toBe('mod@example.com');
    });

    it('includes the resolved creator for a USER target (the target itself)', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const { publisher } = makeIsolatedPublisher({ fetchHTTP });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-user-target',
              orgId: 'org-789',
              name: 'Ban User',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:user-target' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'user-123',
            itemType: {
              id: 'user-type-1',
              kind: 'USER' as const,
              name: 'User',
            },
          },
        },
      );

      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect(sentBody.creator).toEqual({
        id: 'user-123',
        typeId: 'user-type-1',
      });
    });

    it('resolves and includes the creator for a CONTENT identifier-only target by fetching the submission', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const getItemByIdentifier = vi.fn().mockResolvedValue({
        latestSubmission: {
          itemId: 'message-456',
          submissionId: 'sub-1',
          data: { text: 'hi' },
          creator: { id: 'author-9', typeId: 'user-type-1' },
        },
      });
      const { publisher } = makeIsolatedPublisher({
        fetchHTTP,
        itemInvestigationService: { getItemByIdentifier },
      });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-content-target',
              orgId: 'org-789',
              name: 'Remove Message',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:content-target' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'message-456',
            itemType: {
              id: 'content-type-1',
              kind: 'CONTENT' as const,
              name: 'Message',
            },
          },
        },
      );

      expect(getItemByIdentifier).toHaveBeenCalledTimes(1);
      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect(sentBody.creator).toEqual({
        id: 'author-9',
        typeId: 'user-type-1',
      });
    });

    it('omits the creator when a CONTENT target has no resolvable submission', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const { publisher } = makeIsolatedPublisher({
        fetchHTTP,
        itemInvestigationService: {
          getItemByIdentifier: vi.fn().mockResolvedValue(undefined),
        },
      });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-no-creator',
              orgId: 'org-789',
              name: 'Action',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:no-creator' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'phantom-content-id',
            itemType: {
              id: 'content-type-1',
              kind: 'CONTENT' as const,
              name: 'Message',
            },
          },
        },
      );

      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect('creator' in sentBody).toBe(false);
    });

    it('still delivers the webhook (with creator omitted) when the creator lookup rejects', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const { publisher } = makeIsolatedPublisher({
        fetchHTTP,
        itemInvestigationService: {
          getItemByIdentifier: vi
            .fn()
            .mockRejectedValue(new Error('lookup failed')),
        },
      });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-lookup-fail',
              orgId: 'org-789',
              name: 'Action',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:lookup-fail' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'phantom-content-id',
            itemType: {
              id: 'content-type-1',
              kind: 'CONTENT' as const,
              name: 'Message',
            },
          },
        },
      );

      expect(fetchHTTP).toHaveBeenCalledTimes(1);
      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect('creator' in sentBody).toBe(false);
    });

    it('omits actorNote from the webhook body entirely when no note is supplied', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const { publisher } = makeIsolatedPublisher({ fetchHTTP });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-no-note',
              orgId: 'org-789',
              name: 'Action',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:no-note' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'item-no-note',
            itemType: {
              id: 'type-789',
              kind: 'CONTENT' as const,
              name: 'Social Post',
            },
          },
        },
      );

      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect('actorNote' in sentBody).toBe(false);
    });

    it('includes the decision reason as a top-level `decisionReason` field', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const { publisher } = makeIsolatedPublisher({ fetchHTTP });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-reason',
              orgId: 'org-789',
              name: 'Remove',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId: 'mrt-decision:reason' as CorrelationId<'mrt-decision'>,
          targetItem: {
            itemId: 'item-reason',
            itemType: {
              id: 'type-789',
              kind: 'CONTENT' as const,
              name: 'Social Post',
            },
          },
          decisionReason: 'Violated spam policy',
        },
      );

      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect(sentBody.decisionReason).toBe('Violated spam policy');
      // Top-level, not nested under `custom`.
      expect(sentBody.custom.decisionReason).toBeUndefined();
    });

    it('omits `decisionReason` from the webhook body when no decision reason is supplied', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const { publisher } = makeIsolatedPublisher({ fetchHTTP });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-no-reason',
              orgId: 'org-789',
              name: 'Remove',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:no-reason' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'item-no-reason',
            itemType: {
              id: 'type-789',
              kind: 'CONTENT' as const,
              name: 'Social Post',
            },
          },
        },
      );

      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect('decisionReason' in sentBody).toBe(false);
    });

    it('includes the user strike total (current total plus strikes this event applies)', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const getUserStrikeValue = vi.fn().mockResolvedValue(2);
      const findMostSeverePolicyViolationFromActions = vi
        .fn()
        .mockReturnValue({ id: 'policy-1', userStrikeCount: 3 });
      const { publisher } = makeIsolatedPublisher({
        fetchHTTP,
        userStrikeService: {
          getUserStrikeValue,
          findMostSeverePolicyViolationFromActions,
        },
      });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-strikes',
              orgId: 'org-789',
              name: 'Strike',
              description: null,
              applyUserStrikes: true,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [
              {
                id: 'policy-1',
                name: 'Policy 1',
                penalty: 'NONE' as const,
                userStrikeCount: 3,
              },
            ],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:strikes' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'user-123',
            itemType: {
              id: 'user-type-1',
              kind: 'USER' as const,
              name: 'User',
            },
          },
        },
      );

      expect(getUserStrikeValue).toHaveBeenCalledWith('org-789', {
        id: 'user-123',
        typeId: 'user-type-1',
      });
      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      // 2 existing + 3 applied this event = 5
      expect(sentBody.userStrikeCount).toBe(5);
    });

    it('omits the user strike total when there is no resolvable target user', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const getUserStrikeValue = vi.fn();
      const { publisher } = makeIsolatedPublisher({
        fetchHTTP,
        userStrikeService: { getUserStrikeValue },
        itemInvestigationService: {
          getItemByIdentifier: vi.fn().mockResolvedValue(undefined),
        },
      });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-no-user',
              orgId: 'org-789',
              name: 'Action',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:no-user' as CorrelationId<'manual-action-run'>,
          targetItem: {
            // Identifier-only CONTENT with no submission => no resolvable user.
            itemId: 'phantom-content-id',
            itemType: {
              id: 'content-type-1',
              kind: 'CONTENT' as const,
              name: 'Message',
            },
          },
        },
      );

      expect(getUserStrikeValue).not.toHaveBeenCalled();
      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      expect('userStrikeCount' in sentBody).toBe(false);
    });

    it('reports the resolved creator strike total (no applied delta) for an identifier-only CONTENT target', async () => {
      const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
      const getUserStrikeValue = vi.fn().mockResolvedValue(4);
      // A strike weight exists, but for identifier-only CONTENT no strike is
      // actually applied, so it must not be added to the reported total.
      const findMostSeverePolicyViolationFromActions = vi
        .fn()
        .mockReturnValue({ id: 'policy-1', userStrikeCount: 3 });
      const getItemByIdentifier = vi.fn().mockResolvedValue({
        latestSubmission: {
          itemId: 'message-77',
          submissionId: 'sub-77',
          data: { text: 'hi' },
          creator: { id: 'author-77', typeId: 'user-type-1' },
        },
      });
      const { publisher } = makeIsolatedPublisher({
        fetchHTTP,
        userStrikeService: {
          getUserStrikeValue,
          findMostSeverePolicyViolationFromActions,
        },
        itemInvestigationService: { getItemByIdentifier },
      });

      await publisher.publishActions(
        [
          {
            action: {
              id: 'action-content-strike',
              orgId: 'org-789',
              name: 'Strike',
              description: null,
              applyUserStrikes: true,
              penalty: 'NONE' as const,
              actionType: ActionType.CUSTOM_ACTION,
              callbackUrl: 'https://example.com/webhook',
              callbackUrlHeaders: null,
              callbackUrlBody: null,
              customMrtApiParams: null,
            },
            policies: [
              {
                id: 'policy-1',
                name: 'Policy 1',
                penalty: 'NONE' as const,
                userStrikeCount: 3,
              },
            ],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-789',
          correlationId:
            'manual-action-run:content-strike' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'message-77',
            itemType: {
              id: 'content-type-1',
              kind: 'CONTENT' as const,
              name: 'Message',
            },
          },
        },
      );

      expect(getUserStrikeValue).toHaveBeenCalledWith('org-789', {
        id: 'author-77',
        typeId: 'user-type-1',
      });
      const sentBody = jsonParse(fetchHTTP.mock.calls[0]?.[0].body);
      // Current total (4) with no applied delta for identifier-only CONTENT.
      expect(sentBody.userStrikeCount).toBe(4);
      expect(sentBody.creator).toEqual({
        id: 'author-77',
        typeId: 'user-type-1',
      });
    });

    it('forwards moderator-supplied parameter values and actor note to the logger', async () => {
      const logSpy = vi.spyOn(
        container.ActionExecutionLogger,
        'logActionExecutions',
      );

      const triggeredActions = [
        {
          action: {
            id: 'action-with-params',
            orgId: 'org-456',
            name: 'Action With Params',
            description: null,
            applyUserStrikes: false,
            penalty: 'NONE' as const,
            actionType: ActionType.CUSTOM_ACTION,
            callbackUrl: 'https://example.com/action',
            callbackUrlHeaders: null,
            callbackUrlBody: null,
            customMrtApiParams: null,
          },
          policies: [],
          matchingRules: undefined,
          ruleEnvironment: undefined,
          // Mirrors what ActionApi.bulkExecuteActions hands to the publisher
          // after `validateActionParameterValues` runs.
          customMrtApiParamDecisionPayload: { num_days: 7, reason: 'spam' },
        },
      ];

      const executionContext = {
        orgId: 'org-456',
        correlationId:
          'manual-action-run:abc' as CorrelationId<'manual-action-run'>,
        targetItem: {
          itemId: 'item-456',
          itemType: {
            id: 'type-456',
            kind: 'CONTENT' as const,
            name: 'Social Post',
          },
        },
        actorId: 'actor-1',
        actorEmail: 'mod@example.com',
        actorNote: 'Repeat offender',
      };

      await container.ActionPublisher.publishActions(
        triggeredActions,
        executionContext,
      );

      expect(logSpy).toHaveBeenCalledTimes(1);
      const logged = logSpy.mock.calls[0]?.[0].executions[0];
      expect(logged?.parameterValues).toEqual({
        num_days: 7,
        reason: 'spam',
      });
      expect(logged?.actorNote).toBe('Repeat offender');

      logSpy.mockRestore();
    });

    it('enqueues to NCMEC for a synthetic USER target with no item submission record', async () => {
      const enqueueForHumanReviewIfApplicable = vi
        .fn()
        .mockResolvedValue({ status: 'ENQUEUED' });
      const userItemType = {
        id: 'user-type-1',
        kind: 'USER' as const,
        name: 'User',
        version: '1',
        schemaVariant: 'DEFAULT',
        schema: [],
        schemaFieldRoles: {},
      };
      const getItemTypeEventuallyConsistent = vi
        .fn()
        .mockResolvedValue(userItemType);
      const { publisher, logActionExecutions } = makeIsolatedPublisher({
        fetchHTTP: vi.fn(),
        ncmecService: { enqueueForHumanReviewIfApplicable },
        itemInvestigationService: {
          getItemByIdentifier: vi.fn().mockResolvedValue(undefined),
        },
        getItemTypeEventuallyConsistent,
      });

      const results = await publisher.publishActions(
        [
          {
            action: {
              id: 'action-ncmec',
              orgId: 'org-synth',
              name: 'Enqueue for NCMEC Review',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.ENQUEUE_TO_NCMEC,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-synth',
          correlationId:
            'manual-action-run:synthetic-ncmec' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'synthetic-user-id',
            itemType: {
              id: 'user-type-1',
              kind: 'USER' as const,
              name: 'User',
            },
          },
        },
      );

      expect(results).toEqual([
        expect.objectContaining({ success: true, actionId: 'action-ncmec' }),
      ]);
      expect(enqueueForHumanReviewIfApplicable).toHaveBeenCalledTimes(1);
      const enqueueArg = enqueueForHumanReviewIfApplicable.mock.calls[0]?.[0];
      expect(enqueueArg.item.itemId).toBe('synthetic-user-id');
      expect(enqueueArg.item.itemTypeIdentifier.id).toBe('user-type-1');
      expect(logActionExecutions).toHaveBeenCalledWith(
        expect.objectContaining({ failed: false }),
      );
    });

    it('enqueues to MRT for a synthetic USER target with no submission record', async () => {
      const enqueue = vi.fn().mockResolvedValue(undefined);
      const userItemType = {
        id: 'user-type-2',
        kind: 'USER' as const,
        name: 'User',
        version: '1',
        schemaVariant: 'DEFAULT',
        schema: [],
        schemaFieldRoles: {},
      };
      const getItemTypeEventuallyConsistent = vi
        .fn()
        .mockResolvedValue(userItemType);
      const { publisher, logActionExecutions } = makeIsolatedPublisher({
        fetchHTTP: vi.fn(),
        manualReviewToolService: { enqueue },
        itemInvestigationService: {
          getItemByIdentifier: vi.fn().mockResolvedValue(undefined),
        },
        getItemTypeEventuallyConsistent,
      });

      const results = await publisher.publishActions(
        [
          {
            action: {
              id: 'action-mrt',
              orgId: 'org-synth',
              name: 'Enqueue to MRT',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.ENQUEUE_TO_MRT,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-synth',
          correlationId:
            'manual-action-run:synthetic-mrt' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'synthetic-user-id',
            itemType: {
              id: 'user-type-2',
              kind: 'USER' as const,
              name: 'User',
            },
          },
        },
      );

      expect(results).toEqual([
        expect.objectContaining({ success: true, actionId: 'action-mrt' }),
      ]);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(logActionExecutions).toHaveBeenCalledWith(
        expect.objectContaining({ failed: false }),
      );
    });

    it('infers the creator and enqueues to NCMEC for a CONTENT target with no submission', async () => {
      const enqueueForHumanReviewIfApplicable = vi
        .fn()
        .mockResolvedValue({ status: 'ENQUEUED' });
      const userItemType = {
        id: 'user-type-3',
        kind: 'USER' as const,
        name: 'User',
        version: '1',
        schemaVariant: 'DEFAULT',
        schema: [],
        schemaFieldRoles: {},
      };
      // The real helper resolves the creator id from ACTION_EXECUTIONS and
      // then synthesizes a submission keyed on *the creator's* id (not the
      // content's id). The mock mirrors that shape so the test exercises a
      // payload production can actually produce.
      const synthesizeUserItemFromContentTarget = vi.fn().mockResolvedValue({
        latestSubmission: {
          itemId: 'creator-user-id-7',
          itemType: userItemType,
          data: {},
          submissionId: 'synthetic:creator-user-id-7',
          submissionTime: undefined,
          creator: undefined,
        },
      });
      const { publisher, logActionExecutions } = makeIsolatedPublisher({
        fetchHTTP: vi.fn(),
        ncmecService: { enqueueForHumanReviewIfApplicable },
        itemInvestigationService: {
          getItemByIdentifier: vi.fn().mockResolvedValue(undefined),
          synthesizeUserItemFromContentTarget,
        },
      });

      const results = await publisher.publishActions(
        [
          {
            action: {
              id: 'action-ncmec-inferred',
              orgId: 'org-synth',
              name: 'Enqueue for NCMEC Review',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.ENQUEUE_TO_NCMEC,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-synth',
          correlationId:
            'manual-action-run:inferred-ncmec' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'phantom-content-id',
            itemType: {
              id: 'content-type-1',
              kind: 'CONTENT' as const,
              name: 'Post',
            },
          },
        },
      );

      expect(results).toEqual([expect.objectContaining({ success: true })]);
      expect(synthesizeUserItemFromContentTarget).toHaveBeenCalledWith({
        orgId: 'org-synth',
        itemId: 'phantom-content-id',
        itemTypeId: 'content-type-1',
      });
      expect(enqueueForHumanReviewIfApplicable).toHaveBeenCalledTimes(1);
      const enqueueArg = enqueueForHumanReviewIfApplicable.mock.calls[0]?.[0];
      expect(enqueueArg.item.itemId).toBe('creator-user-id-7');
      expect(enqueueArg.item.itemTypeIdentifier.id).toBe('user-type-3');
      expect(logActionExecutions).toHaveBeenCalledWith(
        expect.objectContaining({ failed: false }),
      );
    });

    it('fails loudly when ENQUEUE_TO_NCMEC targets a CONTENT item with no submission and no inferable creator', async () => {
      using consoleSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const enqueueForHumanReviewIfApplicable = vi.fn();
      const synthesizeUserItemFromContentTarget = vi
        .fn()
        .mockResolvedValue(null);
      const { publisher, logActionExecutions } = makeIsolatedPublisher({
        fetchHTTP: vi.fn(),
        ncmecService: { enqueueForHumanReviewIfApplicable },
        itemInvestigationService: {
          getItemByIdentifier: vi.fn().mockResolvedValue(undefined),
          synthesizeUserItemFromContentTarget,
        },
      });

      const results = await publisher.publishActions(
        [
          {
            action: {
              id: 'action-ncmec-content',
              orgId: 'org-synth',
              name: 'Enqueue for NCMEC Review',
              description: null,
              applyUserStrikes: false,
              penalty: 'NONE' as const,
              actionType: ActionType.ENQUEUE_TO_NCMEC,
            },
            policies: [],
            matchingRules: undefined,
            ruleEnvironment: undefined,
          },
        ],
        {
          orgId: 'org-synth',
          correlationId:
            'manual-action-run:synthetic-ncmec-content' as CorrelationId<'manual-action-run'>,
          targetItem: {
            itemId: 'phantom-content-id',
            itemType: {
              id: 'content-type-1',
              kind: 'CONTENT' as const,
              name: 'Post',
            },
          },
        },
      );

      expect(results).toEqual([expect.objectContaining({ success: false })]);
      expect(synthesizeUserItemFromContentTarget).toHaveBeenCalled();
      expect(enqueueForHumanReviewIfApplicable).not.toHaveBeenCalled();
      expect(logActionExecutions).toHaveBeenCalledWith(
        expect.objectContaining({ failed: true }),
      );
      expect(consoleSpy).toHaveBeenCalled();
      const loggedLine = consoleSpy.mock.calls[0]?.[0];
      expect(loggedLine).toEqual(
        expect.stringContaining('action-ncmec-content'),
      );
      expect(loggedLine).toEqual(
        expect.stringContaining('actionPublisher.publishAction.failed'),
      );
    });

    describe('webhook-id idempotency', () => {
      const UUID_V4_REGEX =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

      const makeWebhookAction = (
        id: string,
        callbackUrlHeaders: Record<string, string> | null = null,
      ) => ({
        action: {
          id,
          orgId: 'org-789',
          name: `Webhook ${id}`,
          description: null,
          applyUserStrikes: false,
          penalty: 'NONE' as const,
          actionType: ActionType.CUSTOM_ACTION,
          callbackUrl: 'https://example.com/webhook',
          callbackUrlHeaders,
          callbackUrlBody: null,
          customMrtApiParams: null,
        },
        policies: [],
        matchingRules: undefined,
        ruleEnvironment: undefined,
      });

      const makeExecutionContext = (requestId: string) => ({
        orgId: 'org-789',
        correlationId:
          `manual-action-run:${requestId}` as CorrelationId<'manual-action-run'>,
        targetItem: {
          itemId: 'item-789',
          itemType: {
            id: 'type-789',
            kind: 'CONTENT' as const,
            name: 'Social Post',
          },
        },
      });

      // Each attempt gets the next reply (the last repeats); records start times.
      const fakeReceiver = (
        ...replies: Array<
          ReturnType<typeof fakeResponse> | Error | (() => Promise<never>)
        >
      ) => {
        let startTimes: readonly number[] = [];
        const fetchHTTP = vi.fn(async () => {
          startTimes = [...startTimes, Date.now()];
          const reply =
            replies[Math.min(startTimes.length, replies.length) - 1];
          if (reply instanceof Error) {
            throw reply;
          }
          return typeof reply === 'function' ? reply() : reply;
        });
        return {
          fetchHTTP,
          attemptTimes: () => startTimes.map((time) => time - startTimes[0]),
          gaps: () =>
            startTimes.slice(1).map((time, n) => time - startTimes[n]),
        };
      };

      const publishWithFakeTimers = async (
        publisher: ActionPublisher,
        ...args: Parameters<ActionPublisher['publishActions']>
      ) => {
        const resultsPromise = publisher.publishActions(...args);
        // A fixed span, not runAllTimersAsync: timers from other files (e.g. a
        // cache's cleanup job) can reschedule forever on the fake clock.
        await vi.advanceTimersByTimeAsync(2 * WEBHOOK_DELIVERY_BUDGET_MS);
        return resultsPromise;
      };

      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
        // Math.random and console.error stubs must not reach other tests.
        vi.restoreAllMocks();
      });

      it('includes a UUID v4 webhookId in the body and a matching webhook-id header', async () => {
        const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
        const { publisher } = makeIsolatedPublisher({ fetchHTTP });

        await publisher.publishActions(
          [makeWebhookAction('action-webhook-id')],
          makeExecutionContext('webhook-id-shape'),
        );

        expect(fetchHTTP).toHaveBeenCalledTimes(1);
        const call = fetchHTTP.mock.calls[0]?.[0];
        const sentBody = jsonParse(call.body);
        expect(sentBody.webhookId).toMatch(UUID_V4_REGEX);
        expect(sentBody.custom.webhookId).toBeUndefined();
        expect(call.headers['webhook-id']).toBe(sentBody.webhookId);
      });

      it('gives each attempt 30 seconds before it times out', async () => {
        const fetchHTTP: Mock = vi
          .fn(async () => fakeResponse(200))
          .mockImplementationOnce(async () => fakeResponse(500));
        const { publisher } = makeIsolatedPublisher({ fetchHTTP });

        const results = await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-timeout-limit')],
          makeExecutionContext('webhook-id-timeout-limit'),
        );

        expect(results).toEqual([expect.objectContaining({ success: true })]);
        expect(fetchHTTP.mock.calls.map((call) => call[0].timeoutMs)).toEqual([
          30_000, 30_000,
        ]);
      });

      it('keeps the same webhook-id across retry attempts of one logical dispatch', async () => {
        // Two 500s then a 200: three attempts of one delivery.
        const fetchHTTP = vi
          .fn()
          .mockImplementationOnce(async () => fakeResponse(500))
          .mockImplementationOnce(async () => fakeResponse(500))
          .mockImplementation(async () => fakeResponse(200));
        const { publisher, logActionExecutions } = makeIsolatedPublisher({
          fetchHTTP,
        });

        const results = await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-retries')],
          makeExecutionContext('webhook-id-retries'),
        );

        expect(results).toEqual([expect.objectContaining({ success: true })]);
        expect(fetchHTTP).toHaveBeenCalledTimes(3);
        const headerIds = fetchHTTP.mock.calls.map(
          (call) => call[0].headers['webhook-id'],
        );
        expect(headerIds[0]).toMatch(UUID_V4_REGEX);
        expect(new Set(headerIds).size).toBe(1);
        const bodyIds = fetchHTTP.mock.calls.map(
          (call) => jsonParse(call[0].body).webhookId,
        );
        expect(new Set(bodyIds)).toEqual(new Set(headerIds));
        expect(logActionExecutions).toHaveBeenCalledTimes(1);
        expect(logActionExecutions).toHaveBeenCalledWith(
          expect.objectContaining({ failed: false }),
        );
      });

      it('retries a network error (fetch rejection) and succeeds on the next attempt', async () => {
        const fetchHTTP = vi
          .fn()
          .mockRejectedValueOnce(new Error('ECONNRESET'))
          .mockImplementation(async () => fakeResponse(200));
        const { publisher, logActionExecutions } = makeIsolatedPublisher({
          fetchHTTP,
        });

        const results = await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-network-error')],
          makeExecutionContext('webhook-id-network-error'),
        );

        expect(results).toEqual([expect.objectContaining({ success: true })]);
        expect(fetchHTTP).toHaveBeenCalledTimes(2);
        expect(logActionExecutions).toHaveBeenCalledTimes(1);
        expect(logActionExecutions).toHaveBeenCalledWith(
          expect.objectContaining({
            failed: false,
            // A later success clears the earlier attempt's failure.
            dispatch: expect.objectContaining({
              attempts: 2,
              responseStatus: 200,
              failureReason: undefined,
            }),
          }),
        );
        const { webhookId, attemptLog } = loggedDispatch(logActionExecutions);
        expect(webhookId).toBe(
          fetchHTTP.mock.calls[0]?.[0].headers['webhook-id'],
        );
        expect(attemptLog).toMatchObject([
          { attempt: 1, outcome: 'network_error' },
          { attempt: 2, outcome: 'success', responseStatus: 200 },
        ]);
        // Successful bodies aren't kept.
        expect(attemptLog[1]).not.toHaveProperty('responseBody');
      });

      it('records a network failure with its error code after the retries run out', async () => {
        const fetchHTTP = vi.fn().mockRejectedValue(
          new TypeError('fetch failed', {
            cause: Object.assign(new Error('connect ECONNREFUSED'), {
              code: 'ECONNREFUSED',
            }),
          }),
        );
        const consoleSpy = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const { publisher, logActionExecutions } = makeIsolatedPublisher({
          fetchHTTP,
        });

        await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-network-down')],
          makeExecutionContext('webhook-id-network-down'),
        );

        expect(logActionExecutions).toHaveBeenCalledWith(
          expect.objectContaining({
            failed: true,
            dispatch: expect.objectContaining({
              attempts: 6,
              responseStatus: undefined,
              failureReason: 'fetch failed (ECONNREFUSED)',
            }),
          }),
        );
        const { attemptLog } = loggedDispatch(logActionExecutions);
        expect(
          attemptLog.map((it) => [it.attempt, it.outcome, it.error]),
        ).toEqual(
          [1, 2, 3, 4, 5, 6].map((n) => [
            n,
            'network_error',
            'fetch failed (ECONNREFUSED)',
          ]),
        );
        consoleSpy.mockRestore();
      });

      it('records a timed-out attempt as a timeout', async () => {
        const fetchHTTP = vi
          .fn()
          .mockRejectedValueOnce(
            new DOMException(
              'The operation was aborted due to timeout',
              'TimeoutError',
            ),
          )
          .mockImplementation(async () => fakeResponse(200));
        const { publisher, logActionExecutions } = makeIsolatedPublisher({
          fetchHTTP,
        });

        await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-timeout')],
          makeExecutionContext('webhook-id-timeout'),
        );

        expect(loggedDispatch(logActionExecutions).attemptLog).toMatchObject([
          {
            attempt: 1,
            outcome: 'timeout',
            error: 'The operation was aborted due to timeout',
          },
          { attempt: 2, outcome: 'success' },
        ]);
      });

      it('does not retry a 4xx response: one attempt, permanent failure, one analytics record', async () => {
        const fetchHTTP: Mock = vi.fn(async () =>
          fakeResponse(400, '{"error":"missing user_id"}', {
            'content-type': 'application/json',
          }),
        );
        using consoleSpy = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const { publisher, logActionExecutions } = makeIsolatedPublisher({
          fetchHTTP,
        });

        const results = await publisher.publishActions(
          [makeWebhookAction('action-4xx')],
          makeExecutionContext('webhook-id-4xx'),
        );

        expect(results).toEqual([expect.objectContaining({ success: false })]);
        expect(fetchHTTP).toHaveBeenCalledTimes(1);
        expect(logActionExecutions).toHaveBeenCalledTimes(1);
        expect(logActionExecutions).toHaveBeenCalledWith(
          expect.objectContaining({
            failed: true,
            dispatch: expect.objectContaining({
              attempts: 1,
              responseStatus: 400,
              failureReason: 'HTTP 400',
            }),
          }),
        );
        // What the receiver said is kept with the attempt.
        expect(loggedDispatch(logActionExecutions).attemptLog).toMatchObject([
          {
            attempt: 1,
            outcome: 'http_error',
            responseStatus: 400,
            responseContentType: 'application/json',
            responseBody: '{"error":"missing user_id"}',
            responseBodyTruncated: false,
          },
        ]);
        // A 4xx isn't retried, but operators still get one failure log
        // naming the status.
        const failureLogs = consoleSpy.mock.calls.filter((call) =>
          String(call[0]).includes('actionPublisher.publishAction.failed'),
        );
        expect(failureLogs).toHaveLength(1);
        expect(
          jsonParse(String(failureLogs[0]?.[0]) as JsonOf<unknown>),
        ).toMatchObject({
          actionId: 'action-4xx',
          error: 'HTTP 400',
          responseStatus: 400,
          attempts: 1,
        });
      });

      it('exhausts retries on persistent 5xx: initial attempt + 5 retries, one failure log, one analytics record', async () => {
        // An error page bigger than what's kept.
        const errorPage = 'x'.repeat(70 * 1024);
        const fetchHTTP: Mock = vi.fn(async () =>
          fakeResponse(500, errorPage, { 'retry-after': '2' }),
        );
        using consoleSpy = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const { publisher, logActionExecutions } = makeIsolatedPublisher({
          fetchHTTP,
        });

        const results = await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-all-5xx')],
          makeExecutionContext('webhook-id-all-5xx'),
        );

        expect(results).toEqual([expect.objectContaining({ success: false })]);
        expect(fetchHTTP).toHaveBeenCalledTimes(6);
        const headerIds = fetchHTTP.mock.calls.map(
          (call) => call[0].headers['webhook-id'],
        );
        expect(new Set(headerIds).size).toBe(1);
        const failureLogs = consoleSpy.mock.calls.filter((call) =>
          String(call[0]).includes('actionPublisher.publishAction.failed'),
        );
        expect(failureLogs).toHaveLength(1);
        expect(
          jsonParse(String(failureLogs[0]?.[0]) as JsonOf<unknown>),
        ).toMatchObject({
          actionId: 'action-all-5xx',
          webhookId: headerIds[0],
          error: 'HTTP 500',
          responseStatus: 500,
          attempts: 6,
        });
        // Exactly one analytics record, marked failed, with the reason.
        expect(logActionExecutions).toHaveBeenCalledTimes(1);
        expect(logActionExecutions).toHaveBeenCalledWith(
          expect.objectContaining({
            failed: true,
            dispatch: expect.objectContaining({
              attempts: 6,
              responseStatus: 500,
              failureReason: 'HTTP 500',
            }),
          }),
        );
        const { attemptLog } = loggedDispatch(logActionExecutions);
        expect(attemptLog.map((it) => it.attempt)).toEqual([1, 2, 3, 4, 5, 6]);
        for (const attempt of attemptLog) {
          expect(attempt).toMatchObject({
            outcome: 'http_error',
            responseStatus: 500,
            retryAfter: '2',
            responseBody: errorPage.slice(0, 64 * 1024),
            responseBodyTruncated: true,
          });
        }
        const starts = attemptLog.map((it) => (it.startedAt as Date).valueOf());
        expect(starts).toEqual([...starts].sort((a, b) => a - b));
      });

      it('waits 1, 2, 4, 8 and 16 seconds between attempts at most', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(1);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const receiver = fakeReceiver(fakeResponse(500));
        const { publisher } = makeIsolatedPublisher({
          fetchHTTP: receiver.fetchHTTP,
        });

        await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-gaps-max')],
          makeExecutionContext('webhook-gaps-max'),
        );

        expect(receiver.gaps()).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
      });

      it('waits at least half of each backoff step', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const receiver = fakeReceiver(fakeResponse(503));
        const { publisher } = makeIsolatedPublisher({
          fetchHTTP: receiver.fetchHTTP,
        });

        await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-gaps-min')],
          makeExecutionContext('webhook-gaps-min'),
        );

        expect(receiver.gaps()).toEqual([500, 1_000, 2_000, 4_000, 8_000]);
      });

      it.each([408, 429])(
        'retries a %i response and delivers on the next attempt',
        async (status) => {
          const receiver = fakeReceiver(
            fakeResponse(status),
            fakeResponse(200),
          );
          const { publisher } = makeIsolatedPublisher({
            fetchHTTP: receiver.fetchHTTP,
          });

          const results = await publishWithFakeTimers(
            publisher,
            [makeWebhookAction(`action-${status}`)],
            makeExecutionContext(`webhook-${status}`),
          );

          expect(results).toEqual([expect.objectContaining({ success: true })]);
          expect(receiver.fetchHTTP).toHaveBeenCalledTimes(2);
        },
      );

      it('waits for a Retry-After in seconds when it is longer than the backoff', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(1);
        const receiver = fakeReceiver(
          fakeResponse(429, '', { 'retry-after': '10' }),
          fakeResponse(200),
        );
        const { publisher } = makeIsolatedPublisher({
          fetchHTTP: receiver.fetchHTTP,
        });

        const results = await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-retry-after')],
          makeExecutionContext('webhook-retry-after'),
        );

        expect(results).toEqual([expect.objectContaining({ success: true })]);
        expect(receiver.gaps()).toEqual([10_000]);
      });

      it('waits for a Retry-After given as an HTTP date', async () => {
        vi.setSystemTime(new Date('2026-12-17T12:00:00Z'));
        vi.spyOn(Math, 'random').mockReturnValue(1);
        const receiver = fakeReceiver(
          fakeResponse(503, '', {
            'retry-after': 'Thu, 17 Dec 2026 12:00:05 GMT',
          }),
          fakeResponse(200),
        );
        const { publisher } = makeIsolatedPublisher({
          fetchHTTP: receiver.fetchHTTP,
        });

        await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-retry-after-date')],
          makeExecutionContext('webhook-retry-after-date'),
        );

        expect(receiver.gaps()).toEqual([5_000]);
      });

      it('waits no longer than 30 seconds whatever Retry-After asks', async () => {
        const receiver = fakeReceiver(
          fakeResponse(429, '', { 'retry-after': '3600' }),
          fakeResponse(200),
        );
        const { publisher } = makeIsolatedPublisher({
          fetchHTTP: receiver.fetchHTTP,
        });

        await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-retry-after-cap')],
          makeExecutionContext('webhook-retry-after-cap'),
        );

        expect(receiver.gaps()).toEqual([30_000]);
      });

      it('ignores Retry-After on a 4xx it does not retry', async () => {
        const receiver = fakeReceiver(
          fakeResponse(403, '', { 'retry-after': '5' }),
        );
        const { publisher } = makeIsolatedPublisher({
          fetchHTTP: receiver.fetchHTTP,
        });

        const results = await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-403')],
          makeExecutionContext('webhook-403'),
        );

        expect(results).toEqual([expect.objectContaining({ success: false })]);
        expect(receiver.fetchHTTP).toHaveBeenCalledTimes(1);
      });

      it('finishes every attempt within two minutes when each one times out', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(1);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const receiver = fakeReceiver(
          async () =>
            new Promise<never>((_resolve, reject) => {
              setTimeout(() => {
                reject(new Error('Timeout limit reached 30000ms'));
              }, 30_000);
            }),
        );
        const { publisher, logActionExecutions } = makeIsolatedPublisher({
          fetchHTTP: receiver.fetchHTTP,
        });

        const results = await publishWithFakeTimers(
          publisher,
          [makeWebhookAction('action-budget')],
          makeExecutionContext('webhook-budget'),
        );

        // Attempts start at 0 s, 31 s and 63 s; a fourth would start at
        // 97 s and could run past 120 s, so delivery stops after three.
        expect(receiver.attemptTimes()).toEqual([0, 31_000, 63_000]);
        expect(results).toEqual([expect.objectContaining({ success: false })]);
        expect(logActionExecutions).toHaveBeenCalledWith(
          expect.objectContaining({ failed: true }),
        );
      });

      it('uses a distinct webhook-id for each logical dispatch', async () => {
        const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
        const { publisher } = makeIsolatedPublisher({ fetchHTTP });

        await publisher.publishActions(
          [makeWebhookAction('action-a'), makeWebhookAction('action-b')],
          makeExecutionContext('webhook-id-unique-1'),
        );
        await publisher.publishActions(
          [makeWebhookAction('action-a')],
          makeExecutionContext('webhook-id-unique-2'),
        );

        expect(fetchHTTP).toHaveBeenCalledTimes(3);
        const webhookIds = fetchHTTP.mock.calls.map(
          (call) => call[0].headers['webhook-id'],
        );
        expect(new Set(webhookIds).size).toBe(3);
      });

      it('cannot be overridden by a user-configured webhook-id custom header', async () => {
        const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
        const { publisher } = makeIsolatedPublisher({ fetchHTTP });

        const actionWithHeader = makeWebhookAction('action-header-clash', {
          'webhook-id': 'user-supplied-value',
        });

        await publisher.publishActions(
          [actionWithHeader],
          makeExecutionContext('webhook-id-header-clash'),
        );

        const call = fetchHTTP.mock.calls[0]?.[0];
        expect(call.headers['webhook-id']).not.toBe('user-supplied-value');
        expect(call.headers['webhook-id']).toMatch(UUID_V4_REGEX);
      });

      it('drops custom headers that differ from a Coop header only in case', async () => {
        const fetchHTTP: Mock = vi.fn(async () => fakeResponse(200));
        const { publisher } = makeIsolatedPublisher({ fetchHTTP });

        await publisher.publishActions(
          [
            makeWebhookAction('action-header-case', {
              'Webhook-Id': 'user-supplied-id',
              'content-type': 'text/plain',
              'COOP-SIGNATURE': 'user-supplied-signature',
              'X-Platform-Key': 'kept',
            }),
          ],
          makeExecutionContext('webhook-id-header-case'),
        );

        const { headers } = fetchHTTP.mock.calls[0]?.[0];
        expect(headers).toEqual({
          'webhook-id': expect.stringMatching(UUID_V4_REGEX),
          'Content-Type': 'application/json',
          'X-Platform-Key': 'kept',
        });
      });
    });
  });
});
