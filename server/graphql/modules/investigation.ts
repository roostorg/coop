/* eslint-disable max-lines */
import { isIP } from 'node:net';
import { type DateString } from '@roostorg/coop-types';
import _ from 'lodash';
import type { JsonObject } from 'type-fest';

import {
  getFieldValueForRole,
  type ItemSubmission,
} from '../../services/itemProcessingService/index.js';
import {
  parseStoredParameters,
  type ConditionSetWithResult,
} from '../../services/moderationConfigService/index.js';
import {
  abortableAsyncIterableToArray,
  asyncIterableToArray,
  filterNullOrUndefined,
} from '../../utils/collections.js';
import { jsonStringify } from '../../utils/encoding.js';
import {
  isCoopErrorOfType,
  makeNotFoundError,
  makeTimeoutError,
} from '../../utils/errors.js';
import { getOwn, setOwn } from '../../utils/misc.js';
import { MONTH_MS } from '../../utils/time.js';
import {
  type GQLQueryItemsWithIdArgs,
  type GQLQueryResolvers,
  type GQLRuleEnvironment,
  type GQLUserHistoryResolvers,
} from '../generated.js';
import { type Context } from '../resolvers.js';
import { formatItemSubmissionForGQL } from '../types.js';
import { requireAuthenticatedUser } from '../utils/authorization.js';
import { unauthenticatedError } from '../utils/errors.js';
import { gqlErrorResult, gqlSuccessResult } from '../utils/gqlResult.js';

// Upper bound on how many items an IP reverse-lookup can return in one call, so
// a caller-supplied `limit` can't trigger an unbounded index scan.
const MAX_ITEMS_BY_IP_LIMIT = 200;

const typeDefs = /* GraphQL */ `
  type Query {
    itemSubmissions(
      itemIdentifiers: [ItemIdentifierInput!]!
    ): [ItemSubmissions!]! @requiresPermissions(anyOf: [VIEW_INVESTIGATION])

    # Rule samples link to author investigations. Review jobs, including closed
    # job previews, link to item and IP investigations and load the same history.
    latestItemSubmissions(itemIdentifiers: [ItemIdentifierInput!]!): [Item!]!
      @requiresPermissions(
        anyOf: [
          VIEW_INVESTIGATION
          VIEW_RULES_DASHBOARD
          VIEW_MRT
          EDIT_MRT_QUEUES
          VIEW_MRT_DATA
        ]
      )
    latestItemsCreatedBy(
      itemIdentifier: ItemIdentifierInput!
      oldestReturnedSubmissionDate: DateTime
      earliestReturnedSubmissionDate: DateTime
    ): [ItemSubmissions!]!
      @requiresPermissions(
        anyOf: [
          VIEW_INVESTIGATION
          VIEW_RULES_DASHBOARD
          VIEW_MRT
          EDIT_MRT_QUEUES
          VIEW_MRT_DATA
        ]
      )
    latestItemsCreatedByWithThread(
      itemIdentifier: ItemIdentifierInput!
    ): [ThreadWithMessages!]! @requiresPermissions(anyOf: [VIEW_INVESTIGATION])

    # Reverse lookup of every item associated with a given IP address. Powers
    # the "other items from this IP" investigation view.
    latestItemsByIpAddress(
      ipAddress: String!
      limit: Int
      oldestReturnedSubmissionDate: DateTime
      earliestReturnedSubmissionDate: DateTime
    ): [ItemSubmissions!]!
      @requiresPermissions(
        anyOf: [
          VIEW_INVESTIGATION
          VIEW_RULES_DASHBOARD
          VIEW_MRT
          EDIT_MRT_QUEUES
          VIEW_MRT_DATA
        ]
      )

    userHistory(itemIdentifier: ItemIdentifierInput!): UserHistoryResponse!
      @requiresPermissions(anyOf: [VIEW_INVESTIGATION])

    # This query enables the caller to get all item submissions for a given
    # item ID, while remaining agnostic to the item type. As such, we query
    # all item types for items with the given ID and return all results.
    itemsWithId(
      itemId: ID!
      typeId: ID
      returnFirstResultOnly: Boolean
    ): [ItemSubmissions!]!
      @requiresPermissions(
        anyOf: [
          VIEW_INVESTIGATION
          VIEW_RULES_DASHBOARD
          VIEW_MRT
          EDIT_MRT_QUEUES
          VIEW_MRT_DATA
        ]
      )

    itemWithHistory(
      itemIdentifier: ItemIdentifierInput!
      submissionTime: DateTime
    ): ItemHistoryResponse!
      @requiresPermissions(
        anyOf: [
          VIEW_INVESTIGATION
          VIEW_RULES_DASHBOARD
          VIEW_MRT
          EDIT_MRT_QUEUES
          VIEW_MRT_DATA
        ]
      )

    threadHistory(
      threadIdentifier: ItemIdentifierInput!
      endDate: DateTime
    ): [ItemSubmissions!]!
      @requiresPermissions(
        anyOf: [
          VIEW_INVESTIGATION
          VIEW_RULES_DASHBOARD
          VIEW_MRT
          EDIT_MRT_QUEUES
          VIEW_MRT_DATA
        ]
      )

    itemActionHistory(
      itemIdentifier: ItemIdentifierInput!
      submissionTime: DateTime
    ): [ItemAction!]!
      @requiresPermissions(
        anyOf: [
          VIEW_INVESTIGATION
          VIEW_RULES_DASHBOARD
          VIEW_MRT
          EDIT_MRT_QUEUES
          VIEW_MRT_DATA
        ]
      )
  }

  type ItemHistoryResult {
    item: Item!
    executions: [RuleExecutionResult!]!
  }

  union ItemHistoryResponse = ItemHistoryResult | NotFoundError

  type PolicyActionCount {
    actionId: String!
    policyId: String
    actorId: String
    itemSubmissionIds: [String!]!
    count: Int!
  }

  type UserSubmissionCount {
    itemTypeId: String!
    count: Int!
  }

  type UserActionsHistory {
    countsByPolicy: [PolicyActionCount!]!
  }

  type UserSubmissionsHistory {
    countsByItemType: [UserSubmissionCount!]!
  }

  type UserHistory {
    id: ID!
    user: UserItem
    executions: [RuleExecutionResult!]!
    actions: UserActionsHistory!
    submissions: UserSubmissionsHistory!
  }

  type ThreadWithMessages {
    threadId: ID!
    threadTypeId: ID!
    messages: [ItemSubmissions!]!
  }

  union UserHistoryResponse = UserHistory | NotFoundError

  type ItemAction {
    itemId: ID!
    itemTypeId: ID!
    itemCreatorId: ID
    itemCreatorTypeId: ID
    actionId: ID!
    actorId: ID
    jobId: ID
    policies: [String!]!
    ruleIds: [ID!]!
    """
    Moderator-supplied parameter values this action ran with, keyed by the
    parameter's \`name\`. Empty when the action takes no parameters or the
    execution predates parameter capture.
    """
    parameters: JSONObject!
    ts: DateTime!
  }
`;

type FormattedItemSubmission = ReturnType<typeof formatItemSubmissionForGQL>;

type ItemsWithIdResultEntry = {
  latest: FormattedItemSubmission;
  prior?: ReadonlyArray<FormattedItemSubmission>;
  isSynthetic?: true;
};

type ItemInvestigationServiceForItemsWithId = Pick<
  Context['services']['ItemInvestigationService'],
  | 'getItemByIdentifier'
  | 'getItemByTypeAgnosticIdentifier'
  | 'synthesizeUserItemFromCreatorReferences'
>;

export type ItemsWithIdContext = {
  getUser: () => { orgId: string } | null | undefined;
  services: {
    ItemInvestigationService: ItemInvestigationServiceForItemsWithId;
  };
};

async function tryBuildSyntheticItemsWithIdResult(
  service: Pick<
    ItemInvestigationServiceForItemsWithId,
    'synthesizeUserItemFromCreatorReferences'
  >,
  orgId: string,
  itemId: string,
  knownUserTypeId?: string,
): Promise<ReadonlyArray<ItemsWithIdResultEntry> | null> {
  const synthetic = await service.synthesizeUserItemFromCreatorReferences({
    orgId,
    itemId,
    knownUserTypeId,
  });

  if (!synthetic) {
    return null;
  }

  return [
    {
      latest: formatItemSubmissionForGQL(synthetic.latestSubmission),
      prior: undefined,
      isSynthetic: true,
    },
  ];
}

const UserHistory: GQLUserHistoryResolvers = {
  async executions(it, _, context) {
    const user = context.getUser();
    if (user == null) {
      throw unauthenticatedError('Unauthenticated User');
    }

    const rows =
      await context.services.UserHistoryQueries.getUserRuleExecutionsHistory(
        user.orgId,
        { id: it.user.id, typeId: it.user.type.id },
      );
    return rows.map((row) => ({
      ...row,
      content:
        typeof row.content === 'string'
          ? row.content
          : jsonStringify(row.content as object),
      result: row.result as ConditionSetWithResult | null,
      environment: row.environment as GQLRuleEnvironment,
    }));
  },
  async actions(it, _, context) {
    const user = context.getUser();
    if (user == null) {
      throw unauthenticatedError('Unauthenticated User');
    }

    const actions =
      await context.services.UserStatisticsService.getUserActionCountsByPolicy(
        user.orgId,
        { id: it.user.id, typeId: it.user.type.id },
      );

    return { countsByPolicy: actions };
  },
  async submissions(it, _, context) {
    const user = context.getUser();
    if (user == null) {
      throw unauthenticatedError('Unauthenticated User');
    }

    const submissions =
      await context.services.UserStatisticsService.getUserSubmissionCount(
        user.orgId,
        { id: it.user.id, typeId: it.user.type.id },
      );

    return { countsByItemType: submissions };
  },
};

async function collectBeforeLookupDeadline<T>(
  items: AsyncIterable<T>,
  deadline: AbortSignal,
  limit?: number,
) {
  try {
    return await abortableAsyncIterableToArray(items, deadline, limit);
  } catch (e: unknown) {
    if (deadline.aborted && e === deadline.reason) {
      throw makeTimeoutError('Item lookup timed out', {
        detail:
          'Searching every item type for this ID took longer than 25 seconds.',
        shouldErrorSpan: true,
      });
    }
    throw e;
  }
}

export async function resolveItemsWithId(
  { itemId, typeId, returnFirstResultOnly }: GQLQueryItemsWithIdArgs,
  context: ItemsWithIdContext,
) {
  const user = context.getUser();
  if (user == null) {
    throw unauthenticatedError('Unauthenticated User');
  }

  if (typeId) {
    const item =
      await context.services.ItemInvestigationService.getItemByIdentifier({
        orgId: user.orgId,
        itemIdentifier: { id: itemId, typeId },
        latestSubmissionOnly: true,
      });

    if (item == null) {
      const synthetic = await tryBuildSyntheticItemsWithIdResult(
        context.services.ItemInvestigationService,
        user.orgId,
        itemId,
        typeId,
      );
      return synthetic ?? [];
    }

    return [
      {
        latest: formatItemSubmissionForGQL(item.latestSubmission),
        prior: item.priorSubmissions?.map((priorSubmission: ItemSubmission) =>
          formatItemSubmissionForGQL(priorSubmission),
        ),
      },
    ];
  }

  // 25s deadline caps slow upstream streams.
  const lookupDeadline = AbortSignal.timeout(25_000);
  const itemsAsyncIterator =
    context.services.ItemInvestigationService.getItemByTypeAgnosticIdentifier({
      orgId: user.orgId,
      itemId,
      latestSubmissionOnly: true,
      signal: lookupDeadline,
    });

  if (returnFirstResultOnly) {
    const items = await collectBeforeLookupDeadline(
      itemsAsyncIterator,
      lookupDeadline,
      1,
    );

    if (items.length === 0) {
      const synthetic = await tryBuildSyntheticItemsWithIdResult(
        context.services.ItemInvestigationService,
        user.orgId,
        itemId,
      );
      return synthetic ?? [];
    }

    const item = items[0];
    return [
      {
        latest: formatItemSubmissionForGQL(item.latestSubmission),
        prior: item.priorSubmissions?.map((priorSubmission: ItemSubmission) =>
          formatItemSubmissionForGQL(priorSubmission),
        ),
      },
    ];
  }

  const items = await collectBeforeLookupDeadline(
    itemsAsyncIterator,
    lookupDeadline,
  );

  if (items.length === 0) {
    const synthetic = await tryBuildSyntheticItemsWithIdResult(
      context.services.ItemInvestigationService,
      user.orgId,
      itemId,
    );
    return synthetic ?? [];
  }

  return items.map((it) => ({
    latest: formatItemSubmissionForGQL(it.latestSubmission),
    prior: it.priorSubmissions?.map((priorSubmission) =>
      formatItemSubmissionForGQL(priorSubmission),
    ),
  }));
}

const Query: GQLQueryResolvers = {
  async itemSubmissions(_, { itemIdentifiers }, context) {
    const user = requireAuthenticatedUser(context);
    const items = await Promise.all(
      itemIdentifiers.map(async (itemIdentifier) =>
        context.services.ItemInvestigationService.getItemByIdentifier({
          orgId: user.orgId,
          itemIdentifier,
          latestSubmissionOnly: false,
        }),
      ),
    );

    return filterNullOrUndefined(items).map((it) => ({
      latest: formatItemSubmissionForGQL(it.latestSubmission),
      prior: it.priorSubmissions?.map((priorSubmission) =>
        formatItemSubmissionForGQL(priorSubmission),
      ),
    }));
  },
  async latestItemSubmissions(_, { itemIdentifiers }, context) {
    const user = requireAuthenticatedUser(context);
    const items = await Promise.all(
      itemIdentifiers.map(async (itemIdentifier) =>
        context.services.ItemInvestigationService.getItemByIdentifier({
          orgId: user.orgId,
          itemIdentifier,
        }),
      ),
    );

    return filterNullOrUndefined(items).map((it) =>
      formatItemSubmissionForGQL(it.latestSubmission),
    );
  },
  async userHistory(_, { itemIdentifier }, context) {
    const user = requireAuthenticatedUser(context);
    try {
      const userItem =
        await context.services.ItemInvestigationService.getItemByIdentifier({
          orgId: user.orgId,
          itemIdentifier,
          latestSubmissionOnly: true,
        });

      if (userItem === null) {
        return gqlErrorResult(
          makeNotFoundError('User not found', { shouldErrorSpan: true }),
        );
      }

      return gqlSuccessResult(
        {
          id: itemIdentifier.id,
          user: formatItemSubmissionForGQL(userItem.latestSubmission),
        },
        'UserHistory',
      );
    } catch (e: unknown) {
      if (isCoopErrorOfType(e, 'NotFoundError')) {
        return gqlErrorResult(e);
      }

      throw e;
    }
  },
  async itemsWithId(_, args, context) {
    return resolveItemsWithId(args, context);
  },
  async itemWithHistory(_, { itemIdentifier, submissionTime }, context) {
    const { id: itemId, typeId } = itemIdentifier;
    const user = requireAuthenticatedUser(context);
    const item =
      await context.services.ItemInvestigationService.getItemByIdentifier({
        orgId: user.orgId,
        itemIdentifier: { id: itemId, typeId },
        latestSubmissionOnly: true,
      });

    if (item == null) {
      return gqlErrorResult(
        makeNotFoundError('Item not found', { shouldErrorSpan: true }),
      );
    }

    const itemExecutionHistory =
      await context.dataSources.investigationAPI.getItemHistory({
        itemId: item.latestSubmission.itemId,
        itemTypeId: item.latestSubmission.itemType.id,
        orgId: user.orgId,
        itemSubmissionTime: submissionTime
          ? new Date(submissionTime)
          : undefined,
      });

    const result = gqlSuccessResult(
      {
        item: formatItemSubmissionForGQL(item.latestSubmission),
        // TODO: Fix casting here
        executions: itemExecutionHistory,
      },
      'ItemHistoryResult',
    );

    return result;
  },

  async threadHistory(_, { threadIdentifier, endDate }, context) {
    const user = requireAuthenticatedUser(context);
    const threadSubmissions = await asyncIterableToArray(
      context.services.ItemInvestigationService.getThreadSubmissionsByTime({
        orgId: user.orgId,
        threadId: threadIdentifier,
        limit: 20,
        numParentLevels: 0,
        newestReturnedSubmissionDate: endDate ? new Date(endDate) : new Date(),
        // The ItemInvestigationService only has the last 30 days of submission
        // data, but it's possible that the createdAt date of items in a thread
        // is older than their submission date, so here we manually set the date
        // range to 12 months to account for new submissions of old date.
        oldestReturnedSubmissionDate: new Date(Date.now() - MONTH_MS * 12),
      }),
    );

    return threadSubmissions.map((itemSubmissions) => {
      const { latestSubmission, priorSubmissions = [] } = itemSubmissions;
      return {
        latest: formatItemSubmissionForGQL(latestSubmission),
        prior: priorSubmissions.map(formatItemSubmissionForGQL),
      };
    });
  },

  async latestItemsCreatedBy(
    _,
    {
      itemIdentifier,
      oldestReturnedSubmissionDate,
      earliestReturnedSubmissionDate,
    },
    context,
  ) {
    const user = requireAuthenticatedUser(context);
    const items = await asyncIterableToArray(
      context.services.ItemInvestigationService.getItemSubmissionsByCreator({
        orgId: user.orgId,
        itemCreatorIdentifier: itemIdentifier,
        oldestReturnedSubmissionDate: oldestReturnedSubmissionDate
          ? new Date(oldestReturnedSubmissionDate)
          : undefined,
        earliestReturnedSubmissionDate: earliestReturnedSubmissionDate
          ? new Date(earliestReturnedSubmissionDate)
          : undefined,
      }),
    );

    return items.map((contentItems) => {
      const { latestSubmission, priorSubmissions = [] } = contentItems;

      const formattedItem = formatItemSubmissionForGQL(latestSubmission);
      const formattedPriors = priorSubmissions.map(formatItemSubmissionForGQL);

      return {
        latest: formattedItem,
        prior: formattedPriors,
      };
    });
  },

  async latestItemsByIpAddress(
    _,
    {
      ipAddress,
      limit,
      oldestReturnedSubmissionDate,
      earliestReturnedSubmissionDate,
    },
    context,
  ) {
    const user = requireAuthenticatedUser(context);
    // Validate the IP server-side so we never run an index scan on arbitrary
    // attacker-controlled input. Return an empty result for anything that
    // isn't a well-formed IPv4/IPv6 address.
    const normalizedIp = ipAddress.trim();
    if (!isIP(normalizedIp)) {
      return [];
    }

    // Clamp the caller-supplied limit to a sane, bounded range.
    const validatedLimit =
      limit == null
        ? undefined
        : Math.min(Math.max(Math.trunc(limit), 1), MAX_ITEMS_BY_IP_LIMIT);

    const items = await asyncIterableToArray(
      context.services.ItemInvestigationService.getItemSubmissionsByIpAddress({
        orgId: user.orgId,
        ipAddress: normalizedIp,
        limit: validatedLimit,
        oldestReturnedSubmissionDate: oldestReturnedSubmissionDate
          ? new Date(oldestReturnedSubmissionDate)
          : undefined,
        earliestReturnedSubmissionDate: earliestReturnedSubmissionDate
          ? new Date(earliestReturnedSubmissionDate)
          : undefined,
      }),
    );

    return items.map((contentItems) => {
      const { latestSubmission, priorSubmissions = [] } = contentItems;
      return {
        latest: formatItemSubmissionForGQL(latestSubmission),
        prior: priorSubmissions.map(formatItemSubmissionForGQL),
      };
    });
  },

  async latestItemsCreatedByWithThread(__, { itemIdentifier }, context) {
    const user = requireAuthenticatedUser(context);
    const items = await asyncIterableToArray(
      context.services.ItemInvestigationService.getItemSubmissionsByCreator({
        orgId: user.orgId,
        itemCreatorIdentifier: itemIdentifier,
      }),
    );

    const threadsWithCreatedAt = filterNullOrUndefined(
      items.map((contextItem) => {
        const latestSubmission = contextItem.latestSubmission;
        if (latestSubmission.itemType.kind !== 'CONTENT') {
          return undefined;
        }
        const thread = getFieldValueForRole(
          latestSubmission.itemType.schema,
          latestSubmission.itemType.schemaFieldRoles,
          'threadId',
          latestSubmission.data,
        );
        if (thread == null) {
          return undefined;
        }
        return {
          thread,
          createdAt: getFieldValueForRole(
            latestSubmission.itemType.schema,
            latestSubmission.itemType.schemaFieldRoles,
            'createdAt',
            latestSubmission.data,
          ),
        };
      }),
    );

    const uniqueThreadsWithLatestDates = _.sortBy(
      Object.values(
        threadsWithCreatedAt.reduce<{
          [key: string]: {
            thread: { id: string; typeId: string };
            createdAt: DateString | undefined;
          };
        }>((result, threadWithDate) => {
          const key = `${threadWithDate.thread.id}-${threadWithDate.thread.typeId}`;
          const existing = getOwn(result, key);
          if (
            !existing ||
            !existing.createdAt ||
            (threadWithDate.createdAt &&
              existing.createdAt &&
              threadWithDate.createdAt > existing.createdAt)
          ) {
            setOwn(result, key, threadWithDate);
          }
          return result;
        }, {}),
      ),
      (threadWithCreatedAt) => threadWithCreatedAt.createdAt,
    )
      .reverse()
      .slice(0, 10);

    return Promise.all(
      uniqueThreadsWithLatestDates.map(async (threadWithCreatedAt) => {
        const date = threadWithCreatedAt.createdAt
          ? new Date(threadWithCreatedAt.createdAt)
          : new Date();
        const submissions = await asyncIterableToArray(
          context.services.ItemInvestigationService.getThreadSubmissionsByTime({
            orgId: user.orgId,
            threadId: {
              id: threadWithCreatedAt.thread.id,
              typeId: threadWithCreatedAt.thread.typeId,
            },
            limit: 50,
            numParentLevels: 0,
            // Add a buffer of 3 hours to get trailing context
            newestReturnedSubmissionDate: new Date(
              date.setHours(date.getHours() + 3),
            ),
          }),
        );
        return {
          threadId: threadWithCreatedAt.thread.id,
          threadTypeId: threadWithCreatedAt.thread.typeId,
          messages: submissions.map((contentItems) => {
            const { latestSubmission, priorSubmissions = [] } = contentItems;

            const formattedItem = formatItemSubmissionForGQL(latestSubmission);
            const formattedPriors = priorSubmissions.map(
              formatItemSubmissionForGQL,
            );

            return {
              latest: formattedItem,
              prior: formattedPriors,
            };
          }),
        };
      }),
    );
  },

  // Parent arg is `__` so it doesn't shadow the lodash import, matching
  // `latestItemsCreatedByWithThread` above.
  async itemActionHistory(__, { itemIdentifier, submissionTime }, context) {
    const user = requireAuthenticatedUser(context);
    const history =
      await context.services.ItemInvestigationService.getItemActionHistory({
        orgId: user.orgId,
        itemId: itemIdentifier.id,
        itemTypeId: itemIdentifier.typeId,
        itemSubmissionTime: submissionTime
          ? new Date(submissionTime)
          : undefined,
      });

    // Skip the Postgres round trip for an item with no action history, as
    // `ActionAPI.getGraphQLActionsFromIds` does for empty ids.
    if (history.length === 0) {
      return [];
    }

    const actions = await context.services.ModerationConfigService.getActions({
      orgId: user.orgId,
      ids: _.uniq(history.map((it) => it.actionId)),
    });
    const declaredNamesByAction = new Map(
      actions.map((action) => [
        action.id,
        new Set(
          (action.actionType === 'CUSTOM_ACTION'
            ? parseStoredParameters(action.customMrtApiParams)
            : []
          ).map((parameter) => parameter.name),
        ),
      ]),
    );

    return history.map((it) => ({
      ...it,
      parameters: narrowToDeclaredParameters(
        declaredNamesByAction.get(it.actionId),
        it.parameters,
      ),
    }));
  },
};

/**
 * Keys the DEFAULT manual-review decision path merges into the action payload
 * for the webhook's benefit (`iocContainer`, flagged there as temporary). They
 * are never moderator-supplied parameters.
 */
const CALLBACK_ONLY_PARAMETER_KEYS = ['reportHistory'] as const;

/**
 * Keep only the values the action declares as parameters.
 *
 * `ACTION_EXECUTIONS.parameters` is not limited to declared parameters: the
 * DEFAULT manual review decision path merges callback-only fields
 * (`reportHistory`, and a `reason` that shadows any declared one) into the
 * payload before it is logged — see the block in `iocContainer` flagged there
 * as temporary. Exposing the raw map would leak webhook plumbing through the
 * API as though a moderator had supplied it.
 *
 * Uses the action's *current* spec, not the one in force when the execution
 * was recorded, so a since-renamed parameter drops out. That is preferable to
 * showing it under a name that no longer means the same thing.
 *
 * When the action is unknown — deleted, most likely — there is no spec to
 * allowlist against, so the stored values are kept (this is an audit surface,
 * and hiding them would recreate the gap this field exists to close) minus the
 * known callback-only keys.
 */
function narrowToDeclaredParameters(
  declaredNames: ReadonlySet<string> | undefined,
  parameters: JsonObject,
): JsonObject {
  if (declaredNames === undefined) {
    // Without a spec there is no allowlist, but `reportHistory` is never a
    // moderator parameter: it is injected by the DEFAULT decision path and
    // carries reporter ids. `reason` stays, since it is also a common declared
    // parameter name and there is no spec here to tell the two apart.
    return _.omit(parameters, CALLBACK_ONLY_PARAMETER_KEYS);
  }
  return Object.fromEntries(
    Object.entries(parameters).filter(([name]) => declaredNames.has(name)),
  );
}

const resolvers = {
  Query,
  UserHistory,
};

export { typeDefs, resolvers };
