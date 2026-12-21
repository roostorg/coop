import { makeExecutableSchema } from '@graphql-tools/schema';
import { graphql } from 'graphql/index.js';

import { UserPermission } from '../services/userManagementService/index.js';
import typeDefs from './schema.js';
import { authorizeSchema } from './utils/authorization.js';

const schema = authorizeSchema(makeExecutableSchema({ typeDefs }));

async function execute(field: string, permissions: string[]) {
  return graphql({
    schema,
    source: `{ ${field} }`,
    rootValue: {
      allRuleInsights: {},
      reportingInsights: {},
      getDecisionCounts: [],
      getDecisionsTable: [],
      getJobCreationCounts: [],
      getResolvedJobCounts: [],
      getSkippedJobCounts: [],
      getSkipsForRecentDecisions: [],
      getDecidedJob: {},
      getTimeToAction: [],
      getHandleTime: [],
      manualReviewQueue: { id: 'queue' },
      myOrg: {
        routingRules: [],
        appealsRoutingRules: [],
        userStrikeThresholds: [],
        userStrikeTTL: 90,
      },
      actionStatistics: [],
      topPolicyViolations: [],
      getUserStrikeCountDistribution: [],
      recentUserStrikeActions: [],
      getFullRuleResultForItem: { __typename: 'NotFoundError' },
      getFullReportingRuleResultForItem: { __typename: 'NotFoundError' },
      rule: ({ id }: { id: string }) => ({ __typename: id, insights: {} }),
      reportingRule: { insights: {} },
    },
    contextValue: { getUser: () => ({ getPermissions: () => permissions }) },
  });
}

async function expectAccessWithAnyOf(field: string, ...permissions: string[]) {
  for (const permission of permissions) {
    const allowed = await execute(field, [permission]);
    expect(allowed.errors).toBeUndefined();
    expect(allowed.data).toBeTruthy();
  }

  const otherPermissions = Object.values(UserPermission).filter(
    (permission) => !permissions.includes(permission),
  );
  const denied = await execute(field, otherPermissions);
  expect(denied.errors?.[0].extensions.code).toBe('FORBIDDEN');
}

const item = 'input: { ruleId: "r", item: { id: "i", typeId: "post" } }';
const dates =
  'startDate: "2026-01-01T00:00:00Z", endDate: "2026-01-02T00:00:00Z"';

it.each([
  'allRuleInsights { __typename }',
  'rule(id: "ContentRule") { insights { __typename } }',
  'rule(id: "UserRule") { insights { __typename } }',
  'reportingRule(id: "r") { insights { __typename } }',
  `getFullRuleResultForItem(${item}) { __typename }`,
  `getFullReportingRuleResultForItem(${item}) { __typename }`,
])('requires VIEW_RULES_DASHBOARD for %s', async (field) =>
  expectAccessWithAnyOf(field, 'VIEW_RULES_DASHBOARD'),
);

const reviewFilters = `${dates}, queueIds: [], reviewerIds: []`;
const chart = 'groupBy: [], timeDivision: DAY, timeZone: "UTC"';

it.each([
  'reportingInsights { __typename }',
  'getSkipsForRecentDecisions(input: { filter: {} }) { jobId }',
  'getDecidedJob(id: "decision") { __typename }',
  `topPolicyViolations(input: { filterBy: { ${dates} }, timeZone: "UTC" }) { count }`,
  `getDecisionCounts(input: { ${chart}, filterBy: { ${reviewFilters}, type: [], actionIds: [], policyIds: [], itemTypeIds: [] } }) { count }`,
  `getDecisionsTable(input: { groupBy: QUEUE_ID, timeZone: "UTC", filterBy: { ${reviewFilters} } }) { count }`,
  `getJobCreationCounts(input: { ${chart}, filterBy: { ${dates}, queueIds: [], itemTypeIds: [], policyIds: [], ruleIds: [], sources: [] } }) { count }`,
  `getResolvedJobCounts(input: { ${chart}, filterBy: { ${reviewFilters} } }) { count }`,
  `getSkippedJobCounts(input: { ${chart}, filterBy: { ${reviewFilters} } }) { count }`,
  `getTimeToAction(input: { groupBy: [], filterBy: { ${dates}, queueIds: [], itemTypeIds: [] } }) { timeToAction }`,
  `getHandleTime(input: { groupBy: [], filterBy: { ${reviewFilters} } }) { handleTimeSeconds }`,
])('requires VIEW_MRT_DATA for %s', async (field) =>
  expectAccessWithAnyOf(field, 'VIEW_MRT_DATA'),
);

it('allows queue viewers and editors to request an assigned queue', async () => {
  await expectAccessWithAnyOf(
    'manualReviewQueue(id: "queue") { id }',
    'VIEW_MRT',
    'EDIT_MRT_QUEUES',
  );
});

it.each(['routingRules', 'appealsRoutingRules'])(
  'allows queue editors and routing editors to read %s',
  async (field) => {
    await expectAccessWithAnyOf(
      `myOrg { ${field} { id } }`,
      'EDIT_MRT_QUEUES',
      'MANAGE_ROUTING_RULES',
    );
  },
);

it.each([
  'myOrg { userStrikeThresholds { __typename } }',
  'myOrg { userStrikeTTL }',
  'getUserStrikeCountDistribution { numUsers }',
  'recentUserStrikeActions(input: { limit: 1 }) { itemId }',
])('requires MANAGE_ORG for %s', async (field) =>
  expectAccessWithAnyOf(field, 'MANAGE_ORG'),
);

it('allows action statistics on either the rules dashboard or overview', async () => {
  const field = `actionStatistics(input: {
    groupBy: ACTION_ID, timeDivision: DAY, timeZone: "UTC",
    filterBy: { ${dates}, actionIds: [], policyIds: [], ruleIds: [], itemTypeIds: [], sources: [] }
  }) { count }`;
  await expectAccessWithAnyOf(field, 'VIEW_RULES_DASHBOARD', 'VIEW_MRT_DATA');
});
