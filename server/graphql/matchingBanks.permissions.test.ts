import { makeExecutableSchema } from '@graphql-tools/schema';
import { graphql } from 'graphql/index.js';

import { UserPermission } from '../services/userManagementService/index.js';
import { resolvers as hashBanks } from './modules/hashBanks/resolvers.js';
import typeDefs from './schema.js';
import { authorizeSchema } from './utils/authorization.js';

const schema = authorizeSchema(
  makeExecutableSchema({
    typeDefs,
    resolvers: { Mutation: hashBanks.Mutation },
  }),
);

async function execute(source: string, permissions: string[]) {
  return graphql({
    schema,
    source,
    rootValue: {
      myOrg: { banks: { textBanks: [], locationBanks: [], hashBanks: [] } },
      hashBanks: [],
      textBank: {},
      locationBank: {},
      hashBank: {},
      hashBankById: {},
      exchangeApis: [],
      exchangeApiSchema: {},
    },
    contextValue: {
      getUser: () => ({ orgId: 'org', getPermissions: () => permissions }),
      services: { HMAHashBankService: { createBank: async () => ({ id: 1 }) } },
    },
  });
}

async function expectReadAccess(field: string, permissions: string[]) {
  for (const permission of permissions) {
    const allowed = await execute(`{ ${field} }`, [permission]);
    expect(allowed.errors).toBeUndefined();
  }

  const otherPermissions = Object.values(UserPermission).filter(
    (permission) => !permissions.includes(permission),
  );
  const denied = await execute(`{ ${field} }`, otherPermissions);
  expect(denied.errors?.[0].extensions.code).toBe('FORBIDDEN');
}

const ruleEditors = ['MUTATE_NON_LIVE_RULES', 'MUTATE_LIVE_RULES'];
const routingEditors = ['EDIT_MRT_QUEUES', 'MANAGE_ROUTING_RULES'];

it.each([
  'textBank(id: "1")',
  'locationBank(id: "1")',
  'hashBank(name: "example")',
  'hashBankById(id: "1")',
  'exchangeApis',
  'exchangeApiSchema(apiName: "example")',
])('allows either rule editing permission to read %s', async (field) => {
  await expectReadAccess(`${field} { __typename }`, ruleEditors);
});

it('lists hash banks for rule and routing editors', async () => {
  await expectReadAccess('hashBanks { id }', [
    ...ruleEditors,
    ...routingEditors,
  ]);
});

it('lists org banks for rule editors, routing editors and rule viewers', async () => {
  await expectReadAccess(
    'myOrg { banks { textBanks { id } locationBanks { id } hashBanks { id } } }',
    [...ruleEditors, ...routingEditors, 'VIEW_RULES_DASHBOARD'],
  );
});

it('requires both live rule editing and org management to create a bank with credentials', async () => {
  const mutation = `mutation {
    createHashBank(input: {
      name: "example", enabled_ratio: 1,
      exchange: { api_name: "example", config_json: "{}", credentials_json: "{}" }
    }) { __typename }
  }`;
  const required = ['MUTATE_LIVE_RULES', 'MANAGE_ORG'];
  for (const permission of required) {
    const denied = await execute(mutation, [permission]);
    expect(denied.errors?.[0].extensions.code).toBe('FORBIDDEN');
  }
  const allowed = await execute(mutation, required);
  expect(allowed.data?.createHashBank).toEqual({
    __typename: 'MutateHashBankSuccessResponse',
  });
});
