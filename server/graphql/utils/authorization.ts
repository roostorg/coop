import { getDirective, MapperKind, mapSchema } from '@graphql-tools/utils';
import {
  defaultFieldResolver,
  isInterfaceType,
  type GraphQLFieldConfig,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql/index.js';

import { UserPermission } from '../../services/userManagementService/index.js';
import { type GraphQLUserParent } from '../datasources/userKyselyPersistence.js';
import type { Context } from '../resolvers.js';
import { forbiddenError, unauthenticatedError } from './errors.js';

export function authorizeSchema(schema: GraphQLSchema): GraphQLSchema {
  return mapSchema(schema, {
    [MapperKind.COMPOSITE_FIELD]: authSchemaWrapper,
  });
}

function authSchemaWrapper(
  fieldConfig: GraphQLFieldConfig<unknown, unknown>,
  fieldName: string,
  typeName: string,
  schema: GraphQLSchema,
) {
  const isRoot =
    typeName === schema.getQueryType()?.name ||
    typeName === schema.getMutationType()?.name;
  const isPublic = Boolean(
    getDirective(schema, fieldConfig, 'publicResolver')?.length,
  );
  const anyOf = getDirective(schema, fieldConfig, 'requiresPermissions')?.[0]
    ?.anyOf as readonly UserPermission[] | undefined;

  if (isRoot && isPublic === (anyOf !== undefined)) {
    throw new Error(
      `Root field ${typeName}.${fieldName} must declare exactly one of @publicResolver or @requiresPermissions.`,
    );
  }
  if (!isRoot && isPublic) {
    throw new Error(
      `${typeName}.${fieldName}: @publicResolver is only valid on root fields.`,
    );
  }
  if (!anyOf) return fieldConfig;
  if (isInterfaceType(schema.getType(typeName))) {
    throw new Error(
      `${typeName}.${fieldName}: declare @requiresPermissions on the concrete object fields instead of the interface.`,
    );
  }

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
          throw forbiddenError(`Requires ${anyOf.join(' or ')}.`);
        }
      }
      return originalResolver(source, args, context, info);
    },
  };
}

export function requireAuthenticatedUser(context: Context): GraphQLUserParent {
  const user = context.getUser();
  if (!user) throw unauthenticatedError('You must be signed in.');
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
