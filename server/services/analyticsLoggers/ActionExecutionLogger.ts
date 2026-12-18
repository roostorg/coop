import _ from 'lodash';

import { type Dependencies } from '../../iocContainer/index.js';
import { inject } from '../../iocContainer/utils.js';
import {
  isFullSubmission,
  type ActionExecutionData,
} from '../../rule_engine/ActionPublisher.js';
import { type WebhookAttempt } from '../../rule_engine/webhookAttempts.js';
import {
  type ActionExecutionMatchingRule,
  type ActionExecutionPolicy,
} from '../../storage/dataWarehouse/warehouseSchema.js';
import {
  fromCorrelationId,
  getSourceType,
  type CorrelationId,
} from '../../utils/correlationIds.js';
import { jsonStringify } from '../../utils/encoding.js';
import { logErrorJson } from '../../utils/logging.js';
import { safePick } from '../../utils/misc.js';
import { getUtcDateOnlyString } from '../../utils/time.js';

export type ActionExecutionSourceType =
  | 'post-content'
  | 'manual-action-run'
  | 'user-rule-run'
  | 'retroaction'
  | 'post-items'
  | 'mrt-decision'
  | 'submit-report'
  | 'submit-appeal'
  | 'user-strike-action-execution'
  | 'post-actions';

export type ActionExecutionCorrelationId = {
  [K in ActionExecutionSourceType]: CorrelationId<K>;
}[ActionExecutionSourceType];

export type Policy = Required<ActionExecutionPolicy>;
export type MatchingRule = Omit<
  ActionExecutionMatchingRule,
  'tags' | 'policies'
> & {
  tags: string[];
  policies: Policy[];
};

// Constructor takes only the slice it actually uses so callers (incl. tests)
// can supply a narrower stub without casting.
type AnalyticsDep = Pick<Dependencies['DataWarehouseAnalytics'], 'bulkWrite'>;
type TracerDep = Pick<Dependencies['Tracer'], 'logActiveSpanFailedIfAny'>;

/**
 * How one logical action dispatch went, across its retries. Filled in by
 * ActionPublisher.publishAction and written next to the execution.
 */
export type DispatchOutcome = {
  /** Webhook attempts made so far; 0 for actions that aren't webhooks. */
  attempts: number;
  /** The `webhook-id` sent with every attempt of this dispatch. */
  webhookId?: string;
  /** Every webhook attempt, in order. */
  attemptLog?: WebhookAttempt[];
  /** HTTP status of the last webhook attempt, if it got a response. */
  responseStatus?: number;
  /** Short reason for the last failure, e.g. "HTTP 500". */
  failureReason?: string;
};

class ActionExecutionLogger {
  constructor(
    private readonly analytics: AnalyticsDep,
    private readonly tracer: TracerDep,
  ) {}
  async logActionExecutions<T extends ActionExecutionCorrelationId>(opts: {
    executions: ActionExecutionData<T>[];
    failed: boolean;
    /** How a webhook dispatch went; omitted for actions without one. */
    dispatch?: DispatchOutcome;
    sync?: boolean;
  }) {
    const { executions, failed, dispatch, sync } = opts;
    const now = new Date();
    await this.analytics.bulkWrite(
      'ACTION_EXECUTIONS',
      executions.map((data) => {
        // Remove excess properties from the matching rules and policies. We
        // need to do this, or all kinds of junk (including json null
        // values that cause perf problems) can end up in our warehouse table.
        const matchingRules = data.matchingRules?.map((rule) => ({
          ...safePick(rule, ['id', 'name', 'version', 'tags']),
          policies: rule.policies.map((it) =>
            safePick(it, ['id', 'name', 'userStrikeCount']),
          ),
        }));

        return {
          ds: getUtcDateOnlyString(now),
          ts: now.valueOf(),
          org_id: data.orgId,
          action_id: data.action.id,
          action_name: data.action.name,
          action_source: getSourceType(data.correlationId),
          correlation_id: fromCorrelationId(data.correlationId),
          item_id: data.targetItem.itemId,
          item_type_id: data.targetItem.itemType.id,
          item_type_kind: data.targetItem.itemType.kind,
          ...(isFullSubmission(data.targetItem)
            ? {
                item_submission_id: data.targetItem.submissionId,
                item_creator_id: data.targetItem.creator?.id,
                item_creator_type_id: data.targetItem.creator?.typeId,
              }
            : {}),
          ...(matchingRules
            ? {
                rule_environment: data.ruleEnvironment,
                rules: matchingRules,
                rule_tags: _.uniq(matchingRules.flatMap((it) => it.tags)),
              }
            : {}),
          policies: data.policies,
          actor_id: data.actorId,
          job_id: data.jobId,
          // Always set `parameters` (default `'{}'`) so columnar storage
          // doesn't get a mix of NULL and JSON-text values; readers can rely
          // on the column being a parseable JSON object.
          parameters: jsonStringify(data.parameterValues ?? {}),
          actor_note: data.actorNote,
          failed,
          failure_reason: failed ? (dispatch?.failureReason ?? null) : null,
          response_status: dispatch?.responseStatus ?? null,
          attempts:
            dispatch && dispatch.attempts > 0 ? dispatch.attempts : null,
          webhook_id:
            dispatch && dispatch.attempts > 0
              ? (dispatch.webhookId ?? null)
              : null,
        };
      }),
      { batchTimeout: sync ? 0 : undefined },
    );

    // A dispatch belongs to exactly one execution; its attempts are keyed by
    // that execution's org and action.
    const execution = executions.at(0);
    const { webhookId, attemptLog } = dispatch ?? {};
    if (execution && webhookId && attemptLog && attemptLog.length > 0) {
      // The attempt history is best-effort: the action has already run, so a
      // failed write (e.g. the table's migration hasn't run yet) is logged
      // rather than reported as a failed action.
      await this.analytics
        .bulkWrite(
          'ACTION_EXECUTION_ATTEMPTS',
          attemptLog.map((attempt) => ({
            ds: getUtcDateOnlyString(attempt.startedAt),
            ts: attempt.startedAt.valueOf(),
            org_id: execution.orgId,
            webhook_id: webhookId,
            action_id: execution.action.id,
            attempt: attempt.attempt,
            duration_ms: attempt.durationMs,
            outcome: attempt.outcome,
            response_status: attempt.responseStatus ?? null,
            response_content_type: attempt.responseContentType ?? null,
            retry_after: attempt.retryAfter ?? null,
            error: attempt.error ?? null,
            response_body: attempt.responseBody ?? null,
            response_body_truncated: attempt.responseBodyTruncated ?? false,
          })),
          { batchTimeout: sync ? 0 : undefined },
        )
        .catch((error: unknown) => {
          this.tracer.logActiveSpanFailedIfAny(error);
          // eslint-disable-next-line no-restricted-syntax -- a failed span alone isn't visible without tracing
          logErrorJson({
            message: `ACTION_EXECUTION_ATTEMPTS write failed orgId=${execution.orgId} actionId=${execution.action.id} webhookId=${webhookId}`,
            error,
          });
        });
    }
  }
}

export default inject(
  ['DataWarehouseAnalytics', 'Tracer'],
  ActionExecutionLogger,
);
export { ActionExecutionLogger };
