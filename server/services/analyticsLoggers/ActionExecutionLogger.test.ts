import { afterEach, vi, type Mock } from 'vitest';

import { type Dependencies } from '../../iocContainer/index.js';
import { type ActionExecutionData } from '../../rule_engine/ActionPublisher.js';
import { type AnalyticsSchema } from '../../storage/dataWarehouse/IDataWarehouseAnalytics.js';
import { type CorrelationId } from '../../utils/correlationIds.js';
import { jsonParse, type JsonOf } from '../../utils/encoding.js';
import { ActionExecutionLogger } from './ActionExecutionLogger.js';

const asJsonOf = (s: string) => s as JsonOf<unknown>;

type BulkWrite = Dependencies['DataWarehouseAnalytics']['bulkWrite'];
type BulkWriteMock = Mock<BulkWrite>;

function makeLogger() {
  const bulkWrite = vi.fn<BulkWrite>(async () => {});
  const tracer = { logActiveSpanFailedIfAny: vi.fn() };
  const logger = new ActionExecutionLogger({ bulkWrite }, tracer);
  return { logger, bulkWrite, tracer };
}

// `bulkWrite` is generic over `TableName`, so the recorded `rows` arg is a
// union across every analytics table. This logger only writes to
// ACTION_EXECUTIONS, so narrow once for the assertions.
function actionRows(
  bulkWrite: BulkWriteMock,
  callIndex = 0,
): readonly AnalyticsSchema['ACTION_EXECUTIONS'][] {
  const call = bulkWrite.mock.calls.at(callIndex);
  if (!call) throw new Error(`No bulkWrite call at index ${callIndex}`);
  return call[1] as readonly AnalyticsSchema['ACTION_EXECUTIONS'][];
}

const baseExecution: ActionExecutionData<CorrelationId<'manual-action-run'>> = {
  orgId: 'org-1',
  action: { id: 'action-1', name: 'Ban User' },
  targetItem: {
    itemId: 'item-1',
    itemType: { id: 'type-1', kind: 'CONTENT', name: 'Social Post' },
  },
  matchingRules: undefined,
  ruleEnvironment: undefined,
  correlationId: 'manual-action-run:abc' as CorrelationId<'manual-action-run'>,
  policies: [],
};

describe('ActionExecutionLogger', () => {
  it('JSON-stringifies parameterValues and writes actorNote straight through', async () => {
    const { logger, bulkWrite } = makeLogger();

    await logger.logActionExecutions({
      executions: [
        {
          ...baseExecution,
          parameterValues: { num_days: 7, reason: 'spam' },
          actorNote: 'Repeat offender',
        },
      ],
      failed: false,
    });

    expect(bulkWrite).toHaveBeenCalledTimes(1);
    expect(bulkWrite.mock.calls[0]?.[0]).toBe('ACTION_EXECUTIONS');
    const rows = actionRows(bulkWrite);
    expect(rows).toHaveLength(1);
    expect(jsonParse(asJsonOf(rows[0].parameters))).toEqual({
      num_days: 7,
      reason: 'spam',
    });
    expect(rows[0].actor_note).toBe('Repeat offender');
  });

  it("defaults parameters to '{}' and actor_note to undefined when both are absent", async () => {
    const { logger, bulkWrite } = makeLogger();

    await logger.logActionExecutions({
      executions: [baseExecution],
      failed: false,
    });

    const row = actionRows(bulkWrite)[0];
    // Mirrors the ClickHouse column's `DEFAULT '{}'` so readers always parse a JSON object.
    expect(row.parameters).toBe('{}');
    expect(jsonParse(asJsonOf(row.parameters))).toEqual({});
    expect(row.actor_note).toBeUndefined();
  });

  it('logs each execution as its own row, preserving per-execution params and notes', async () => {
    const { logger, bulkWrite } = makeLogger();

    await logger.logActionExecutions({
      executions: [
        {
          ...baseExecution,
          action: { id: 'action-a', name: 'A' },
          parameterValues: { x: 1 },
          actorNote: 'first',
        },
        {
          ...baseExecution,
          action: { id: 'action-b', name: 'B' },
          parameterValues: { y: 2 },
          actorNote: 'second',
        },
      ],
      failed: false,
    });

    const rows = actionRows(bulkWrite);
    expect(rows).toHaveLength(2);
    expect(jsonParse(asJsonOf(rows[0].parameters))).toEqual({ x: 1 });
    expect(rows[0].actor_note).toBe('first');
    expect(jsonParse(asJsonOf(rows[1].parameters))).toEqual({ y: 2 });
    expect(rows[1].actor_note).toBe('second');
  });

  it('records why a failed dispatch failed and how many attempts it took', async () => {
    const { logger, bulkWrite } = makeLogger();

    await logger.logActionExecutions({
      executions: [baseExecution],
      failed: true,
      dispatch: { attempts: 6, responseStatus: 503, failureReason: 'HTTP 503' },
    });

    expect(actionRows(bulkWrite)[0]).toMatchObject({
      failed: true,
      failure_reason: 'HTTP 503',
      response_status: 503,
      attempts: 6,
    });
  });

  it('keeps the status and attempts of a successful dispatch but no reason', async () => {
    const { logger, bulkWrite } = makeLogger();

    await logger.logActionExecutions({
      executions: [baseExecution],
      failed: false,
      // A failed first attempt followed by a success.
      dispatch: { attempts: 2, responseStatus: 200, failureReason: 'stale' },
    });

    expect(actionRows(bulkWrite)[0]).toMatchObject({
      failure_reason: null,
      response_status: 200,
      attempts: 2,
    });
  });

  it('leaves the dispatch columns null for actions without a webhook call', async () => {
    const { logger, bulkWrite } = makeLogger();

    await logger.logActionExecutions({
      executions: [baseExecution],
      failed: false,
    });

    expect(actionRows(bulkWrite)[0]).toMatchObject({
      failure_reason: null,
      response_status: null,
      attempts: null,
    });
  });

  it('writes each webhook attempt and links the execution to them', async () => {
    const { logger, bulkWrite } = makeLogger();
    const first = new Date('2026-12-09T23:59:59.900Z');
    const second = new Date('2026-12-10T00:00:00.100Z');

    await logger.logActionExecutions({
      executions: [baseExecution],
      failed: true,
      dispatch: {
        attempts: 2,
        responseStatus: 400,
        failureReason: 'HTTP 400',
        webhookId: 'wh-1',
        attemptLog: [
          {
            attempt: 1,
            startedAt: first,
            durationMs: 12,
            outcome: 'timeout',
            error: 'The operation was aborted due to timeout',
          },
          {
            attempt: 2,
            startedAt: second,
            durationMs: 30,
            outcome: 'http_error',
            responseStatus: 400,
            responseContentType: 'application/json',
            responseBody: '{"error":"missing user_id"}',
            responseBodyTruncated: false,
          },
        ],
      },
    });

    expect(actionRows(bulkWrite)[0]).toMatchObject({ webhook_id: 'wh-1' });
    expect(bulkWrite.mock.calls[1]?.[0]).toBe('ACTION_EXECUTION_ATTEMPTS');
    expect(bulkWrite.mock.calls[1]?.[1]).toEqual([
      {
        ds: '2026-12-09',
        ts: first.valueOf(),
        org_id: 'org-1',
        webhook_id: 'wh-1',
        action_id: 'action-1',
        attempt: 1,
        duration_ms: 12,
        outcome: 'timeout',
        response_status: null,
        response_content_type: null,
        retry_after: null,
        error: 'The operation was aborted due to timeout',
        response_body: null,
        response_body_truncated: false,
      },
      {
        // Dated by when the attempt started, not when the dispatch began.
        ds: '2026-12-10',
        ts: second.valueOf(),
        org_id: 'org-1',
        webhook_id: 'wh-1',
        action_id: 'action-1',
        attempt: 2,
        duration_ms: 30,
        outcome: 'http_error',
        response_status: 400,
        response_content_type: 'application/json',
        retry_after: null,
        error: null,
        response_body: '{"error":"missing user_id"}',
        response_body_truncated: false,
      },
    ]);
  });

  it('writes no attempts and no webhook id for an action that made no call', async () => {
    const { logger, bulkWrite } = makeLogger();

    await logger.logActionExecutions({
      executions: [baseExecution],
      failed: false,
      dispatch: { attempts: 0, webhookId: 'unused', attemptLog: [] },
    });

    expect(bulkWrite).toHaveBeenCalledTimes(1);
    expect(actionRows(bulkWrite)[0]).toMatchObject({ webhook_id: null });
  });

  describe('when a write fails', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const failedDispatch = {
      attempts: 1,
      responseStatus: 500,
      failureReason: 'HTTP 500',
      webhookId: 'wh-1',
      attemptLog: [
        {
          attempt: 1,
          startedAt: new Date('2026-12-18T10:00:00.000Z'),
          durationMs: 20,
          outcome: 'http_error' as const,
          responseStatus: 500,
        },
      ],
    };

    it('keeps the execution row and logs the error when the attempts write fails', async () => {
      const { logger, bulkWrite, tracer } = makeLogger();
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const writeError = Object.assign(
        new Error('Table analytics.ACTION_EXECUTION_ATTEMPTS does not exist.'),
        { code: '60', type: 'UNKNOWN_TABLE' },
      );
      bulkWrite.mockImplementation(async (table) => {
        if (table === 'ACTION_EXECUTION_ATTEMPTS') throw writeError;
      });

      await expect(
        logger.logActionExecutions({
          executions: [baseExecution],
          failed: true,
          dispatch: failedDispatch,
        }),
      ).resolves.toBeUndefined();

      expect(bulkWrite.mock.calls.map(([table]) => table)).toEqual([
        'ACTION_EXECUTIONS',
        'ACTION_EXECUTION_ATTEMPTS',
      ]);
      expect(actionRows(bulkWrite)[0]).toMatchObject({
        failed: true,
        failure_reason: 'HTTP 500',
        webhook_id: 'wh-1',
      });
      expect(tracer.logActiveSpanFailedIfAny).toHaveBeenCalledWith(writeError);
      expect(consoleError).toHaveBeenCalledTimes(1);
      const logged = String(consoleError.mock.calls[0]?.[0]);
      expect(logged).toContain(
        'ACTION_EXECUTION_ATTEMPTS write failed orgId=org-1 actionId=action-1 webhookId=wh-1',
      );
      expect(logged).toContain('UNKNOWN_TABLE');
    });

    it('still rejects when the execution row write fails', async () => {
      const { logger, bulkWrite } = makeLogger();
      bulkWrite.mockRejectedValueOnce(new Error('ACTION_EXECUTIONS is down'));

      await expect(
        logger.logActionExecutions({
          executions: [baseExecution],
          failed: true,
          dispatch: failedDispatch,
        }),
      ).rejects.toThrow('ACTION_EXECUTIONS is down');
      expect(bulkWrite).toHaveBeenCalledTimes(1);
    });
  });
});
