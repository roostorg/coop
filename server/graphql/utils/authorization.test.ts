import { ApolloServer } from '@apollo/server';
import { makeExecutableSchema } from '@graphql-tools/schema';

import typeDefs from '../schema.js';
import { authorizeSchema } from './authorization.js';

async function execute(
  query: string,
  rootValue: Record<string, unknown>,
  permissions?: string[],
) {
  const schema = authorizeSchema(makeExecutableSchema({ typeDefs }));
  const server = new ApolloServer({ schema, rootValue });
  try {
    const response = await server.executeOperation(
      { query },
      {
        contextValue: {
          getUser: () =>
            permissions ? { getPermissions: () => permissions } : undefined,
        },
      },
    );
    if (response.body.kind !== 'single') throw new Error('Expected one result');
    return response.body.singleResult;
  } finally {
    await server.stop();
  }
}

it.each([
  'extend type Query { value: String }',
  'extend type Mutation { value: String @publicResolver @requiresPermissions(anyOf: []) }',
])('rejects an absent or contradictory policy: %s', (extension) => {
  const schema = makeExecutableSchema({ typeDefs: [typeDefs, extension] });
  expect(() => authorizeSchema(schema)).toThrow(/value.*exactly one/);
});

it('allows anonymous access only on public fields', async () => {
  const query = '{ passwordRequirements { minLength } myOrg { __typename } }';
  const root = { passwordRequirements: { minLength: 10 }, myOrg: {} };

  const anonymous = await execute(query, root);
  expect(anonymous.data).toEqual({
    passwordRequirements: { minLength: 10 },
    myOrg: null,
  });
  expect(anonymous.errors?.[0].extensions?.code).toBe('UNAUTHENTICATED');

  const authenticated = await execute(query, root, []);
  expect(authenticated.errors).toBeUndefined();
  expect(authenticated.data?.myOrg).toEqual({ __typename: 'Org' });
});

it('accepts one of the listed permissions for rolesForOrg', async () => {
  const query = '{ rolesForOrg { id } }';
  const root = { rolesForOrg: [{ id: 'role-1' }] };

  const denied = await execute(query, root, ['MANAGE_ORG']);
  expect(denied.errors?.[0]).toMatchObject({
    message: 'Requires MANAGE_ROLES or MANAGE_USERS or EDIT_MRT_QUEUES.',
    extensions: { code: 'FORBIDDEN' },
  });

  const allowed = await execute(query, root, ['EDIT_MRT_QUEUES']);
  expect(allowed.errors).toBeUndefined();
  expect(allowed.data).toEqual({ rolesForOrg: [{ id: 'role-1' }] });
});

it('leaves role changes to the service permission check', async () => {
  const result = await execute(
    'mutation { updateRole(input: { id: "user-1", role: ADMIN }) }',
    { updateRole: true },
    [],
  );
  expect(result.errors).toBeUndefined();
  expect(result.data).toEqual({ updateRole: true });
});

it('rejects an approveUser mutation before invoking the resolver', async () => {
  let changes = 0;
  const query = 'mutation { approveUser(id: "user-1") }';
  const root = {
    approveUser: () => {
      changes++;
      return true;
    },
  };

  const denied = await execute(query, root, ['MANAGE_ROLES']);
  expect(denied.errors?.[0]).toMatchObject({
    message: 'Requires MANAGE_USERS.',
    extensions: { code: 'FORBIDDEN' },
  });
  expect(denied.data).toEqual({ approveUser: null });

  const allowed = await execute(query, root, ['MANAGE_USERS']);
  expect(allowed.errors).toBeUndefined();
  expect(allowed.data).toEqual({ approveUser: true });
  expect(changes).toBe(1);
});
