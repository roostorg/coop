import { isCoopErrorOfType } from '../../utils/errors.js';
import {
  isNonEmptyArray,
  isNonEmptyString,
  type NonEmptyArray,
  type NonEmptyString,
} from '../../utils/typescript-types.js';
import { transformConditionForDB } from '../datasources/RuleApi.js';
import {
  type GQLMutationResolvers,
  type GQLQueryResolvers,
  type GQLReportingRuleResolvers,
} from '../generated.js';
import { type Context } from '../resolvers.js';
import { requireRuleMutationPermission } from '../utils/authorization.js';
import { unauthenticatedError } from '../utils/errors.js';
import { gqlErrorResult, gqlSuccessResult } from '../utils/gqlResult.js';

const typeDefs = /* GraphQL */ `
  enum ReportingRuleStatus {
    BACKGROUND
    DRAFT
    LIVE
    ARCHIVED
  }

  type ReportingRule {
    id: ID!
    orgId: ID!
    name: String!
    description: String
    status: ReportingRuleStatus!
    creator: User
    conditionSet: ConditionSet!
    itemTypes: [ItemType!]!
    actions: [Action!]!
    policies: [Policy!]!
    insights: ReportingRuleInsights!
      @requiresPermissions(anyOf: [VIEW_RULES_DASHBOARD])
  }

  input CreateReportingRuleInput {
    name: String!
    description: String
    status: ReportingRuleStatus!
    conditionSet: ConditionSetInput!
    itemTypeIds: [ID!]!
    actionIds: [ID!]!
    policyIds: [ID!]!
  }

  input UpdateReportingRuleInput {
    id: ID!
    name: String
    description: String
    status: ReportingRuleStatus
    conditionSet: ConditionSetInput
    itemTypeIds: [ID!]
    actionIds: [ID!]
    policyIds: [ID!]
  }

  type ReportingRuleNameExistsError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  union CreateReportingRuleResponse =
    | MutateReportingRuleSuccessResponse
    | ReportingRuleNameExistsError

  union UpdateReportingRuleResponse =
    | MutateReportingRuleSuccessResponse
    | ReportingRuleNameExistsError
    | NotFoundError

  type MutateReportingRuleSuccessResponse {
    data: ReportingRule!
  }

  type Query {
    reportingRule(id: ID!): ReportingRule
      @requiresPermissions(anyOf: [VIEW_RULES_DASHBOARD])
  }

  type Mutation {
    createReportingRule(
      input: CreateReportingRuleInput!
    ): CreateReportingRuleResponse! @requiresPermissions(anyOf: [])
    updateReportingRule(
      input: UpdateReportingRuleInput!
    ): UpdateReportingRuleResponse! @requiresPermissions(anyOf: [])
    deleteReportingRule(id: ID!): Boolean! @requiresPermissions(anyOf: [])
  }
`;

const ReportingRule: GQLReportingRuleResolvers = {
  async creator(reportingRule, _, { dataSources, getUser }) {
    const user = getUser();
    if (!user || user.orgId !== reportingRule.orgId) {
      throw unauthenticatedError('User required');
    }
    if (!reportingRule.creatorId) {
      return null;
    }

    const { orgId } = user;
    return dataSources.userAPI.getGraphQLUserFromId({
      id: reportingRule.creatorId,
      orgId,
    });
  },
  async itemTypes(reportingRule, _, { services, getUser }) {
    const user = getUser();
    if (!user || user.orgId !== reportingRule.orgId) {
      throw unauthenticatedError('User required');
    }

    const itemTypes = await services.ModerationConfigService.getItemTypes({
      orgId: user.orgId,
    });

    return itemTypes.filter((itemType) =>
      new Set(reportingRule.itemTypeIds).has(itemType.id),
    );
  },
  async actions(reportingRule, _, { dataSources, getUser }) {
    const user = getUser();
    if (user == null) {
      throw unauthenticatedError('Authenticated user required');
    }

    return dataSources.actionAPI.getGraphQLActionsFromIds(
      user.orgId,
      reportingRule.actionIds,
    );
  },
  async policies(reportingRule, _, { services, getUser }) {
    const user = getUser();
    if (user == null) {
      throw unauthenticatedError('Authenticated user required');
    }
    const { orgId } = user;

    const policies = await Promise.all(
      reportingRule.policyIds.map(async (policyId) =>
        services.ModerationConfigService.getPolicy({
          policyId,
          orgId,
        }),
      ),
    );

    return policies.filter((policy) => policy !== undefined);
  },
  async insights(rule, _, context) {
    // just return the rule, which then becomes the parent/source for the
    // insights resolver. But verify the rule is owned by the user's org
    const user = context.getUser();
    if (user == null) {
      throw unauthenticatedError('User required');
    }

    if (rule.orgId !== user.orgId) {
      throw new Error("Rule does not belong to user's org");
    }

    return rule;
  },
};

const Query: GQLQueryResolvers = {
  async reportingRule(_, { id }, { services, getUser }) {
    const user = getUser();
    if (user == null) {
      throw unauthenticatedError('Authenticated user required');
    }

    const reportingRules = await services.ReportingService.getReportingRules({
      orgId: user.orgId,
    });
    const rule = reportingRules.find((rule) => rule.id === id);
    return rule ?? null;
  },
};

async function isLiveReportingRule(
  services: Context['services'],
  id: string,
  orgId: string,
) {
  const status = await services.ReportingService.getReportingRuleStatus({
    id,
    orgId,
  });
  return status === 'LIVE';
}

const Mutation: GQLMutationResolvers = {
  async createReportingRule(_, { input }, { services, getUser }) {
    const user = await requireRuleMutationPermission(
      getUser(),
      () => input.status === 'LIVE',
    );

    const { itemTypeIds, actionIds } = input;

    if (
      !isNonEmptyArrayOfNonEmptyStrings(itemTypeIds) ||
      !isNonEmptyArrayOfNonEmptyStrings(actionIds)
    ) {
      throw new Error('itemTypeIds must be a non-empty array');
    }
    try {
      const createRule = await services.ReportingService.createReportingRule({
        ...input,
        orgId: user.orgId,
        description: input.description ?? null,
        creatorId: user.id,
        itemTypeIds,
        actionIds,
        policyIds: [...input.policyIds],
        conditionSet: transformConditionForDB(input.conditionSet),
      });
      return gqlSuccessResult(
        {
          data: createRule,
        },
        'MutateReportingRuleSuccessResponse',
      );
    } catch (e: unknown) {
      if (isCoopErrorOfType(e, ['ReportingRuleNameExistsError'])) {
        return gqlErrorResult(e);
      }

      throw e;
    }
  },
  async updateReportingRule(_, { input }, { services, getUser }) {
    const user = await requireRuleMutationPermission(
      getUser(),
      async (orgId) =>
        input.status === 'LIVE' ||
        isLiveReportingRule(services, input.id, orgId),
    );
    const { id, name, description, status, conditionSet, policyIds } = input;

    const itemTypeIds = (() => {
      if (input.itemTypeIds == null) {
        return undefined;
      }
      if (!isNonEmptyArrayOfNonEmptyStrings(input.itemTypeIds)) {
        throw new Error('itemTypeIds must be a non-empty array');
      }
      return input.itemTypeIds;
    })();

    const actionIds = (() => {
      if (input.actionIds == null) {
        return undefined;
      }
      if (!isNonEmptyArrayOfNonEmptyStrings(input.actionIds)) {
        throw new Error('actionIds must be a non-empty array');
      }
      return input.actionIds;
    })();

    try {
      const updatedRule = await services.ReportingService.updateReportingRule({
        id,
        name: name ?? undefined,
        description: description ?? undefined,
        status: status ?? undefined,
        conditionSet: conditionSet
          ? transformConditionForDB(conditionSet)
          : undefined,
        itemTypeIds,
        actionIds,
        policyIds: policyIds ?? undefined,
        orgId: user.orgId,
      });
      return gqlSuccessResult(
        {
          data: updatedRule,
        },
        'MutateReportingRuleSuccessResponse',
      );
    } catch (e: unknown) {
      if (isCoopErrorOfType(e, ['ReportingRuleNameExistsError'])) {
        return gqlErrorResult(e);
      }

      throw e;
    }
  },
  async deleteReportingRule(_, { id }, { services, getUser }) {
    const user = await requireRuleMutationPermission(getUser(), async (orgId) =>
      isLiveReportingRule(services, id, orgId),
    );

    return services.ReportingService.deleteReportingRule({
      orgId: user.orgId,
      id,
    });
  },
};

const resolvers = { ReportingRule, Mutation, Query };
export { typeDefs, resolvers };

function isNonEmptyArrayOfNonEmptyStrings(
  arr: readonly string[],
): arr is NonEmptyArray<NonEmptyString> {
  return isNonEmptyArray(arr) && arr.every(isNonEmptyString);
}
