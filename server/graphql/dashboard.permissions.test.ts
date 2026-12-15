import { makeExecutableSchema } from '@graphql-tools/schema';
import { graphql } from 'graphql/index.js';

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

const dates = 'startDate: "2026-01-01", endDate: "2026-01-02"';
const item = 'input: { ruleId: "r", item: { id: "i", typeId: "post" } }';
const rules = ['VIEW_RULES_DASHBOARD'];
const overview = ['VIEW_MRT_DATA'];
const strikes = ['MANAGE_ORG'];

function checkAccess(field: string, allowed: string[]) {
  it(`checks access to ${field}`, async () => {
    const denied = await execute(
      field,
      [
        ...rules,
        ...overview,
        ...strikes,
        'VIEW_INSIGHTS',
        'VIEW_INVESTIGATION',
      ].filter((p) => !allowed.includes(p)),
    );
    expect(denied.errors?.[0].extensions.code).toBe('FORBIDDEN');
    for (const permission of allowed) {
      const result = await execute(field, [permission]);
      expect(result.errors).toBeUndefined();
      expect(result.data).toBeTruthy();
    }
  });
}

checkAccess('allRuleInsights { __typename }', rules);
checkAccess('reportingInsights { __typename }', ['VIEW_MRT_DATA']);
checkAccess('getUserStrikeCountDistribution { numUsers }', strikes);
checkAccess('recentUserStrikeActions(input: { limit: 1 }) { itemId }', strikes);
checkAccess(`getFullRuleResultForItem(${item}) { __typename }`, rules);
checkAccess(`getFullReportingRuleResultForItem(${item}) { __typename }`, rules);
checkAccess(
  `topPolicyViolations(input: { filterBy: { ${dates} }, timeZone: "UTC" }) { count }`,
  overview,
);
checkAccess(
  `actionStatistics(input: { groupBy: ACTION_ID, timeDivision: DAY, timeZone: "UTC",
  filterBy: { ${dates}, actionIds: [], policyIds: [], ruleIds: [], itemTypeIds: [], sources: [] } }) { count }`,
  [...rules, ...overview],
);

checkAccess('rule(id: "ContentRule") { insights { __typename } }', rules);
checkAccess('rule(id: "UserRule") { insights { __typename } }', rules);
checkAccess('reportingRule(id: "r") { insights { __typename } }', rules);
