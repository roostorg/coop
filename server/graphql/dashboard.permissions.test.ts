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

it.each([
  'reportingInsights { __typename }',
  `topPolicyViolations(input: { filterBy: { ${dates} }, timeZone: "UTC" }) { count }`,
])('requires VIEW_MRT_DATA for %s', async (field) =>
  expectAccessWithAnyOf(field, 'VIEW_MRT_DATA'),
);

it.each([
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
