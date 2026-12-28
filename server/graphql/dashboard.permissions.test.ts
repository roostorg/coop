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
      getDecidedJob: { comments: [] },
      getCommentsForJob: [],
      getResolvedJobsForUser: 1,
      getSkippedJobsForUser: 2,
      getTotalPendingJobsCount: 3,
      getTimeToAction: [],
      getHandleTime: [],
      manualReviewQueue: { id: 'queue' },
      me: { favoriteRules: [] },
      spotTestRule: { passed: true },
      myOrg: {
        email: 'contact@example.com',
        onCallAlertEmail: 'oncall@example.com',
        rules: [],
        reportingRules: [],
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
  'me { favoriteRules { id } }',
  'myOrg { reportingRules { id } }',
  'reportingRule(id: "r") { __typename }',
  'spotTestRule(ruleId: "r", item: { itemTypeIdentifier: { id: "post", version: "1", schemaVariant: ORIGINAL }, data: {} }) { passed }',
  'rule(id: "ContentRule") { insights { __typename } }',
  'rule(id: "UserRule") { insights { __typename } }',
  'reportingRule(id: "r") { insights { __typename } }',
  `getFullRuleResultForItem(${item}) { __typename }`,
  `getFullReportingRuleResultForItem(${item}) { __typename }`,
])('requires VIEW_RULES_DASHBOARD for %s', async (field) =>
  expectAccessWithAnyOf(field, 'VIEW_RULES_DASHBOARD'),
);

it.each(['myOrg { rules { id } }', 'rule(id: "ContentRule") { __typename }'])(
  'allows the rules dashboard, investigation, review and overview to read %s',
  async (field) =>
    expectAccessWithAnyOf(
      field,
      'VIEW_RULES_DASHBOARD',
      'VIEW_INVESTIGATION',
      'VIEW_MRT',
      'EDIT_MRT_QUEUES',
      'VIEW_MRT_DATA',
    ),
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

it.each([
  'manualReviewQueue(id: "queue") { id }',
  'getCommentsForJob(jobId: "job") { id }',
  'getResolvedJobsForUser(timeZone: "UTC")',
  'getSkippedJobsForUser(timeZone: "UTC")',
])('allows reviewers and queue editors to query %s', async (field) =>
  expectAccessWithAnyOf(field, 'VIEW_MRT', 'EDIT_MRT_QUEUES'),
);

it('requires reviewer access to read comments through a decision preview', async () => {
  const field = 'getDecidedJob(id: "decision") { comments { id } }';
  const denied = await execute(field, ['VIEW_MRT_DATA']);
  expect(denied.errors?.[0]).toMatchObject({
    path: ['getDecidedJob', 'comments'],
    extensions: { code: 'FORBIDDEN' },
  });
  const allowed = await execute(field, ['VIEW_MRT_DATA', 'VIEW_MRT']);
  expect(allowed.errors).toBeUndefined();
});

it('allows reviewers, queue editors and Overview users to count pending jobs', async () => {
  await expectAccessWithAnyOf(
    'getTotalPendingJobsCount',
    'VIEW_MRT',
    'EDIT_MRT_QUEUES',
    'VIEW_MRT_DATA',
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
  'myOrg { email }',
  'myOrg { onCallAlertEmail }',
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
