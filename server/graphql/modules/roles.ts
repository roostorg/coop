import {
  UserPermission,
  UserRole,
} from '../../services/userManagementService/index.js';
import {
  type GQLMutationResolvers,
  type GQLQueryResolvers,
} from '../generated.js';
import { requireAuthenticatedUser } from '../utils/authorization.js';
import { userInputError } from '../utils/errors.js';

const typeDefs = /* GraphQL */ `
  type Role {
    "Persisted public.roles.id."
    id: ID!
    "Stable role identifier (matches UserRole)."
    key: UserRole!
    displayName: String!
    description: String
    isSystem: Boolean!
    permissions: [UserPermission!]!
    "Number of approved (non-rejected) users in the org assigned to this role."
    userCount: Int!
  }

  type PermissionGroupItem {
    permission: UserPermission!
    label: String!
    description: String!
  }

  type PermissionGroup {
    key: String!
    label: String!
    description: String!
    permissions: [PermissionGroupItem!]!
  }

  input UpdateRolePermissionsInput {
    roleKey: UserRole!
    permissions: [UserPermission!]!
  }

  input RenameRoleInput {
    roleKey: UserRole!
    displayName: String!
    description: String
  }

  type Query {
    "All system roles for the caller's organization."
    rolesForOrg: [Role!]!
      @requiresPermissions(
        anyOf: [MANAGE_ROLES, MANAGE_USERS, EDIT_MRT_QUEUES]
        message: "User does not have permission to view roles in this organization"
      )
    "Server-owned grouping and ordering for the role editor."
    permissionGroups: [PermissionGroup!]!
      @requiresPermissions(
        anyOf: [MANAGE_ROLES]
        message: "User does not have permission to manage roles in this organization"
      )
  }

  type Mutation {
    updateRolePermissions(input: UpdateRolePermissionsInput!): Role!
      @requiresPermissions(
        anyOf: [MANAGE_ROLES]
        message: "User does not have permission to manage roles in this organization"
      )
    renameRole(input: RenameRoleInput!): Role!
      @requiresPermissions(
        anyOf: [MANAGE_ROLES]
        message: "User does not have permission to manage roles in this organization"
      )
  }
`;

const Query: GQLQueryResolvers = {
  async rolesForOrg(_, __, context) {
    const user = requireAuthenticatedUser(context);
    return context.dataSources.roleAPI.listRolesForOrg(user.orgId);
  },
  async permissionGroups(_, __, context) {
    return context.dataSources.roleAPI.getPermissionGroups();
  },
};

const Mutation: GQLMutationResolvers = {
  async updateRolePermissions(_, params, context) {
    const user = requireAuthenticatedUser(context);
    const { roleKey, permissions } = params.input;
    assertKnownRole(roleKey);
    const sanitized = assertKnownPermissions(permissions);
    return context.dataSources.roleAPI.updateRolePermissions({
      orgId: user.orgId,
      roleKey,
      permissions: sanitized,
    });
  },
  async renameRole(_, params, context) {
    const user = requireAuthenticatedUser(context);
    const { roleKey, displayName, description } = params.input;
    assertKnownRole(roleKey);
    assertNonEmptyDisplayName(displayName);
    return context.dataSources.roleAPI.renameRole({
      orgId: user.orgId,
      roleKey,
      displayName: displayName.trim(),
      description: description ?? null,
    });
  },
};

function assertKnownRole(roleKey: string): asserts roleKey is UserRole {
  if (!Object.values(UserRole).includes(roleKey)) {
    throw userInputError(`Unknown role: ${roleKey}`);
  }
}

function assertKnownPermissions(
  permissions: readonly string[],
): UserPermission[] {
  const known = new Set(Object.values(UserPermission));
  const sanitized: UserPermission[] = [];
  for (const p of permissions) {
    if (!known.has(p)) {
      throw userInputError(`Unknown permission: ${p}`);
    }
    sanitized.push(p as UserPermission);
  }
  return sanitized;
}

function assertNonEmptyDisplayName(displayName: string) {
  const trimmed = displayName.trim();
  if (trimmed.length === 0) {
    throw userInputError('displayName must not be empty');
  }
  if (trimmed.length > 255) {
    throw userInputError('displayName must be at most 255 characters');
  }
}

const resolvers = {
  Query,
  Mutation,
};

export { typeDefs, resolvers };
