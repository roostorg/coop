import { makeExecutableSchema } from '@graphql-tools/schema';
import { type IResolvers } from '@graphql-tools/utils';

import typeDefs from '../graphql/schema.js';
import { authorizeSchema } from '../graphql/utils/authorization.js';

// Tests call resolvers directly, so they need the authorization checks that
// the production schema applies to queries and mutations.
export function authorizedRootResolvers<T extends IResolvers>(resolvers: T): T {
  const schema = authorizeSchema(makeExecutableSchema({ typeDefs, resolvers }));
  const roots = [schema.getQueryType(), schema.getMutationType()];
  return {
    ...resolvers,
    ...Object.fromEntries(
      roots.flatMap((root) => {
        if (!root || !(root.name in resolvers)) return [];
        const fields = root.getFields();
        return [
          [
            root.name,
            Object.fromEntries(
              Object.keys(resolvers[root.name]).map((name) => [
                name,
                fields[name].resolve,
              ]),
            ),
          ],
        ];
      }),
    ),
  };
}
