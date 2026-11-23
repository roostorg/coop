import { getDirective, MapperKind, mapSchema } from '@graphql-tools/utils';
import {
  defaultFieldResolver,
  type GraphQLFieldConfig,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';

import { UserPermission } from '../../services/userManagementService/index.js';
import { type GraphQLUserParent } from '../datasources/userKyselyPersistence.js';
import type { Context } from '../resolvers.js';
import { forbiddenError, unauthenticatedError } from './errors.js';

export function authorizeSchema(schema: GraphQLSchema): GraphQLSchema {
  return mapSchema(schema, {
    [MapperKind.QUERY_ROOT_FIELD]: (field, _, __, schema) =>
      authSchemaWrapper(field, schema),
    [MapperKind.MUTATION_ROOT_FIELD]: (field, _, __, schema) =>
      authSchemaWrapper(field, schema),
  });
}

function authSchemaWrapper(
  fieldConfig: GraphQLFieldConfig<unknown, unknown>,
  schema: GraphQLSchema,
) {
  const isPublic = Boolean(
    getDirective(schema, fieldConfig, 'publicResolver')?.length,
  );
  const policy = getDirective(schema, fieldConfig, 'requiresPermissions')?.[0];
  const anyOf = policy?.anyOf as readonly UserPermission[] | undefined;

  if (isPublic === (anyOf !== undefined)) {
    throw new Error(
      `Root field ${fieldConfig.astNode?.name.value ?? '(unknown)'} must declare exactly one of @publicResolver or @requiresPermissions.`,
    );
  }
  if (!anyOf) return fieldConfig;

  const originalResolver = fieldConfig.resolve ?? defaultFieldResolver;
  return {
    ...fieldConfig,
    async resolve(
      source: unknown,
      args: unknown,
      context: Context,
      info: GraphQLResolveInfo,
    ) {
      const user = requireAuthenticatedUser(context);
      if (anyOf.length > 0) {
        const granted = user.getPermissions();
        if (!anyOf.some((permission) => granted.includes(permission))) {
          throw forbiddenError(
            policy?.message ??
              (anyOf.length === 1
                ? `${anyOf[0]} permission required.`
                : `Requires one of: ${anyOf.join(', ')}.`),
          );
        }
      }
      return originalResolver(source, args, context, info);
    },
  };
}

export function requireAuthenticatedUser(context: Context): GraphQLUserParent {
  const user = context.getUser();
  if (!user) throw unauthenticatedError('No user in context.');
  return user;
}

export function requireChildSafetyPermission(
  user: GraphQLUserParent | null | undefined,
): GraphQLUserParent {
  if (!user) {
    throw unauthenticatedError('User required.');
  }
  if (!user.getPermissions().includes(UserPermission.VIEW_CHILD_SAFETY_DATA)) {
    throw forbiddenError(
      'VIEW_CHILD_SAFETY_DATA permission required to view NCMEC data.',
    );
  }
  return user;
}

export function hasPermission(
  user: GraphQLUserParent | null | undefined,
  permission: UserPermission,
): boolean {
  return user?.getPermissions().includes(permission) ?? false;
}

export function requirePermission(
  user: GraphQLUserParent | null | undefined,
  permission: UserPermission,
): GraphQLUserParent {
  if (!user) {
    throw unauthenticatedError('User required.');
  }
  if (!hasPermission(user, permission)) {
    throw forbiddenError(`${permission} permission required.`);
  }
  return user;
}

/**
 * Creating, updating or deleting a rule that is or becomes live requires
 * MUTATE_LIVE_RULES. Any other rule mutation requires MUTATE_LIVE_RULES or
 * MUTATE_NON_LIVE_RULES. `touchesLiveRule` is only called when the user lacks
 * MUTATE_LIVE_RULES, so it can look the rule up in the user's org.
 */
export async function requireRuleMutationPermission(
  user: GraphQLUserParent | null | undefined,
  touchesLiveRule: (orgId: string) => boolean | Promise<boolean>,
): Promise<GraphQLUserParent> {
  if (!user) {
    throw unauthenticatedError('User required.');
  }
  if (hasPermission(user, UserPermission.MUTATE_LIVE_RULES)) {
    return user;
  }
  if (await touchesLiveRule(user.orgId)) {
    throw forbiddenError(
      'MUTATE_LIVE_RULES permission required to change live rules.',
    );
  }
  if (!hasPermission(user, UserPermission.MUTATE_NON_LIVE_RULES)) {
    throw forbiddenError('MUTATE_NON_LIVE_RULES permission required.');
  }
  return user;
}
