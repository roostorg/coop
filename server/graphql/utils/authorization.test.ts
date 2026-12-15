import { makeExecutableSchema } from '@graphql-tools/schema';
import { graphql } from 'graphql/index.js';
import { vi } from 'vitest';

import { authorizeSchema } from './authorization.js';

const typeDefs = `
  enum UserPermission { READ WRITE ADMIN }
  directive @publicResolver on FIELD_DEFINITION
  directive @requiresPermissions(anyOf: [UserPermission!]!) on FIELD_DEFINITION

  type Query {
    publicField: String @publicResolver
    authenticatedField: String @requiresPermissions(anyOf: [])
    restrictedField: String @requiresPermissions(anyOf: [READ, ADMIN])
  }

  type Mutation {
    authenticatedMutation: Boolean @requiresPermissions(anyOf: [])
    restrictedMutation: Boolean @requiresPermissions(anyOf: [WRITE])
  }
`;

const schema = authorizeSchema(makeExecutableSchema({ typeDefs }));

async function execute(
  source: string,
  permissions: string[] | undefined,
  rootValue: Record<string, unknown>,
) {
  return graphql({
    schema,
    source,
    rootValue,
    contextValue: {
      getUser: () =>
        permissions ? { getPermissions: () => permissions } : undefined,
    },
  });
}

it.each([
  'extend type Query { value: String }',
  'extend type Mutation { value: String @publicResolver @requiresPermissions(anyOf: []) }',
])('rejects an absent or contradictory policy: %s', (extension) => {
  const invalid = makeExecutableSchema({ typeDefs: [typeDefs, extension] });
  expect(() => authorizeSchema(invalid)).toThrow(/value.*exactly one/);
});

it('allows anonymous access only on public fields', async () => {
  const query = '{ publicField authenticatedField }';
  const root = { publicField: 'public', authenticatedField: 'private' };
  const anonymous = await execute(query, undefined, root);
  expect(anonymous.data).toEqual({
    publicField: 'public',
    authenticatedField: null,
  });
  expect(anonymous.errors?.[0]).toMatchObject({
    message: 'You must be signed in.',
    extensions: { code: 'UNAUTHENTICATED' },
  });

  const authenticated = await execute(query, [], root);
  expect(authenticated.errors).toBeUndefined();
  expect(authenticated.data).toEqual(root);
});

it('accepts either listed permission but rejects unrelated permissions', async () => {
  const query = '{ restrictedField }';
  const root = { restrictedField: 'private' };
  const denied = await execute(query, ['WRITE'], root);
  expect(denied.errors?.[0]).toMatchObject({
    message: 'Requires READ or ADMIN.',
    extensions: { code: 'FORBIDDEN' },
  });

  for (const permission of ['READ', 'ADMIN']) {
    const allowed = await execute(query, [permission], root);
    expect(allowed.errors).toBeUndefined();
    expect(allowed.data).toEqual(root);
  }
});

it('allows authenticated users to run mutations with an empty permission list', async () => {
  const root = { authenticatedMutation: true };
  const result = await execute('mutation { authenticatedMutation }', [], root);
  expect(result.errors).toBeUndefined();
  expect(result.data).toEqual(root);
});

it('rejects a mutation before invoking its resolver without the required permission', async () => {
  const mutation = 'mutation { restrictedMutation }';
  const root = { restrictedMutation: vi.fn(() => true) };
  const denied = await execute(mutation, ['READ'], root);
  expect(denied.errors?.[0]).toMatchObject({
    message: 'Requires WRITE.',
    extensions: { code: 'FORBIDDEN' },
  });
  expect(denied.data).toEqual({ restrictedMutation: null });
  expect(root.restrictedMutation).not.toHaveBeenCalled();

  const allowed = await execute(mutation, ['WRITE'], root);
  expect(allowed.errors).toBeUndefined();
  expect(allowed.data).toEqual({ restrictedMutation: true });
  expect(root.restrictedMutation).toHaveBeenCalledTimes(1);
});
