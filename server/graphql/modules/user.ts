import { UserPermission } from '../../services/userManagementService/index.js';
import { type GraphQLUserParent } from '../datasources/userKyselyPersistence.js';
import {
  GQLUserRole,
  type GQLGetDecisionCountSettings,
  type GQLGetJobCreationCountSettings,
  type GQLMutationResolvers,
  type GQLQueryResolvers,
  type GQLUserResolvers,
} from '../generated.js';
import { requireAuthenticatedUser } from '../utils/authorization.js';
import { forbiddenError, unauthenticatedError } from '../utils/errors.js';
import { gqlSuccessResult } from '../utils/gqlResult.js';
import { assertQueueIsReviewable } from '../utils/manualReviewQueueAuthorization.js';

const typeDefs = /* GraphQL */ `
  enum UserRole {
    ADMIN
    RULES_MANAGER
    ANALYST
    MODERATOR_MANAGER
    MODERATOR
    CHILD_SAFETY_MODERATOR
    EXTERNAL_MODERATOR
  }

  enum UserPermission {
    MANAGE_ORG
    MUTATE_LIVE_RULES
    MUTATE_NON_LIVE_RULES
    RUN_RETROACTION
    RUN_BACKTEST
    VIEW_INSIGHTS
    MANUALLY_ACTION_CONTENT
    VIEW_MRT
    VIEW_MRT_DATA
    EDIT_MRT_QUEUES
    VIEW_CHILD_SAFETY_DATA
    MANAGE_POLICIES
    VIEW_INVESTIGATION
    VIEW_RULES_DASHBOARD
    MANAGE_ROLES
    MANAGE_USERS
    MANAGE_ROUTING_RULES
  }

  enum UserPenaltySeverity {
    NONE
    LOW
    MEDIUM
    HIGH
    SEVERE
  }

  # TODO: figure out if role can really be null. Also, squash approvedByAdmin
  # and removedByAdmin into one field for simplicity and to prevent incoherent
  # states (like being both approved and rejected). Figure out if that new field
  # can be null.
  type User {
    id: ID!
    email: String!
    firstName: String!
    lastName: String!
    orgId: ID!
    role: UserRole
    permissions: [UserPermission!]!
    createdAt: String!
    approvedByAdmin: Boolean
    rejectedByAdmin: Boolean
    loginMethods: [String!]!
    # Extra wrapper types here are so that we can eventually turn notifications
    # into a proper Connection in a non-breaking way if we ever need pagination.
    notifications: UserNotifications!
    favoriteRules: [Rule!]! @requiresPermissions(anyOf: [VIEW_RULES_DASHBOARD])
    favoriteMRTQueues: [ManualReviewQueue!]!
    interfacePreferences: UserInterfacePreferences!
    reviewableQueues(queueIds: [ID!]): [ManualReviewQueue!]!
  }

  type UserInterfacePreferences {
    moderatorSafetyMuteVideo: Boolean!
    moderatorSafetyGrayscale: Boolean!
    moderatorSafetySepia: Boolean!
    moderatorSafetyBlurLevel: Int!
    mrtChartConfigurations: [ManualReviewChartSettings!]!
  }

  input ModeratorSafetySettingsInput {
    moderatorSafetyMuteVideo: Boolean!
    moderatorSafetyGrayscale: Boolean!
    moderatorSafetyBlurLevel: Int!
    moderatorSafetySepia: Boolean!
  }

  input ManualReviewChartConfigurationsInput {
    chartConfigurations: [ManualReviewChartSettingsInput!]!
  }

  type UserNotifications {
    edges: [UserNotificationEdge!]!
  }

  type UserNotificationEdge {
    node: Notification!
  }

  enum NotificationType {
    RULE_PASS_RATE_INCREASE_ANOMALY_START
    RULE_PASS_RATE_INCREASE_ANOMALY_END
  }

  type Notification {
    id: ID!
    type: NotificationType!
    message: String!
    data: JSONObject
    readAt: DateTime
    createdAt: DateTime!
  }

  type Query {
    user(id: ID!): User @requiresPermissions(anyOf: [])
  }

  input ChangePasswordInput {
    currentPassword: String!
    newPassword: String!
  }

  type ChangePasswordSuccessResponse {
    _: Boolean
  }

  type ChangePasswordError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  union ChangePasswordResponse =
    | ChangePasswordSuccessResponse
    | ChangePasswordError

  type Mutation {
    deleteUser(id: ID!): Boolean @requiresPermissions(anyOf: [MANAGE_USERS])
    updateAccountInfo(firstName: String, lastName: String): Boolean
      @requiresPermissions(anyOf: [])
    changePassword(input: ChangePasswordInput!): ChangePasswordResponse!
      @requiresPermissions(anyOf: [])
    addFavoriteRule(ruleId: ID!): AddFavoriteRuleSuccessResponse!
      @requiresPermissions(anyOf: [VIEW_RULES_DASHBOARD])
    removeFavoriteRule(ruleId: ID!): RemoveFavoriteRuleSuccessResponse!
      @requiresPermissions(anyOf: [VIEW_RULES_DASHBOARD])
    addFavoriteMRTQueue(queueId: ID!): AddFavoriteMRTQueueSuccessResponse!
      @requiresPermissions(anyOf: [])
    removeFavoriteMRTQueue(
      queueId: ID!
    ): RemoveFavoriteMRTQueueSuccessResponse! @requiresPermissions(anyOf: [])
    setModeratorSafetySettings(
      moderatorSafetySettings: ModeratorSafetySettingsInput!
    ): SetModeratorSafetySettingsSuccessResponse @requiresPermissions(anyOf: [])
    setMrtChartConfigurationSettings(
      mrtChartConfigurationSettings: ManualReviewChartConfigurationsInput!
    ): SetMrtChartConfigurationSettingsSuccessResponse
      @requiresPermissions(anyOf: [])
  }

  union AddFavoriteRuleResponse = AddFavoriteRuleSuccessResponse

  type AddFavoriteRuleSuccessResponse {
    _: Boolean
  }

  type RemoveFavoriteRuleSuccessResponse {
    _: Boolean
  }

  type SetModeratorSafetySettingsSuccessResponse {
    _: Boolean
  }

  type SetMrtChartConfigurationSettingsSuccessResponse {
    _: Boolean
  }

  type AddFavoriteMRTQueueSuccessResponse {
    _: Boolean
  }

  type RemoveFavoriteMRTQueueSuccessResponse {
    _: Boolean
  }

  union AddFavoriteRuleResponse = AddFavoriteRuleSuccessResponse
  union RemoveFavoriteRuleResponse = RemoveFavoriteRuleSuccessResponse
`;

const Query: GQLQueryResolvers = {
  async user(_, { id }, context) {
    const user = requireAuthenticatedUser(context);
    const { orgId } = user;
    return context.dataSources.userAPI.getGraphQLUserFromId({ id, orgId });
  },
};

const Mutation: GQLMutationResolvers = {
  async updateAccountInfo(_, params, context) {
    const user = requireAuthenticatedUser(context);
    await context.dataSources.userAPI.updateAccountInfo(user, params);
    return true; // TODO: return the updated user instead.
  },
  async changePassword(_, params, context) {
    const user = requireAuthenticatedUser(context);
    return context.dataSources.userAPI.changePassword(
      user,
      params.input,
      context.req.sessionID,
    );
  },
  async deleteUser(_, params, context) {
    const user = requireAuthenticatedUser(context);
    return context.dataSources.userAPI.deleteUser({
      id: params.id,
      orgId: user.orgId,
    });
  },
  async addFavoriteRule(_, params, context) {
    const user = requireAuthenticatedUser(context);
    await context.dataSources.userAPI.addFavoriteRule(
      user.id,
      params.ruleId,
      user.orgId,
    );
    return gqlSuccessResult({}, 'AddFavoriteRuleSuccessResponse');
  },
  async removeFavoriteRule(_, params, context) {
    const user = requireAuthenticatedUser(context);
    await context.dataSources.userAPI.removeFavoriteRule(
      user.id,
      params.ruleId,
      user.orgId,
    );
    return gqlSuccessResult({}, 'RemoveFavoriteRuleSuccessResponse');
  },
  async addFavoriteMRTQueue(_, params, context) {
    const user = requireAuthenticatedUser(context);
    await assertQueueIsReviewable(
      { id: params.queueId, orgId: user.orgId },
      context,
    );
    await context.services.ManualReviewToolService.addFavoriteQueueForUser({
      userId: user.id,
      orgId: user.orgId,
      queueId: params.queueId,
    });
    return gqlSuccessResult({}, 'AddFavoriteMRTQueueSuccessResponse');
  },
  async removeFavoriteMRTQueue(_, params, context) {
    const user = requireAuthenticatedUser(context);
    await context.services.ManualReviewToolService.removeFavoriteQueueForUser({
      userId: user.id,
      orgId: user.orgId,
      queueId: params.queueId,
    });
    return gqlSuccessResult({}, 'RemoveFavoriteMRTQueueSuccessResponse');
  },
  async setModeratorSafetySettings(_, params, context) {
    const user = requireAuthenticatedUser(context);
    await context.services.UserManagementService.upsertUserInterfaceSettings({
      userId: user.id,
      userInterfaceSettings: {
        moderatorSafetySettings: params.moderatorSafetySettings,
      },
    });
    return gqlSuccessResult({}, 'SetModeratorSafetySettingsSuccessResponse');
  },

  async setMrtChartConfigurationSettings(_, params, context) {
    const user = requireAuthenticatedUser(context);
    await context.services.UserManagementService.upsertUserInterfaceSettings({
      userId: user.id,
      userInterfaceSettings: {
        mrtChartConfigurations:
          params.mrtChartConfigurationSettings.chartConfigurations.map((it) =>
            it.decisionCountSettings
              ? {
                  ...it.decisionCountSettings,
                  title: it.title,
                  metric: 'DECISIONS',
                  filterBy: {
                    ...it.decisionCountSettings.filterBy,
                    startDate: new Date(
                      it.decisionCountSettings.filterBy.startDate,
                    ),
                    endDate: new Date(
                      it.decisionCountSettings.filterBy.endDate,
                    ),
                    filteredDecisionActionType: it.decisionCountSettings
                      .filterBy.filteredDecisionActionType
                      ? it.decisionCountSettings.filterBy
                          .filteredDecisionActionType
                      : undefined,
                  },
                }
              : {
                  ...it.jobCreationCountSettings!,
                  title: it.title,
                  metric: 'JOBS',
                },
          ),
      },
    });
    return gqlSuccessResult(
      {},
      'SetMrtChartConfigurationSettingsSuccessResponse',
    );
  },
};

// User also appears under creators, reviewers, comments and public auth results.
// Redact non-null fields without nulling the enclosing list or object.
function canReadUserData(
  user: GraphQLUserParent,
  caller: GraphQLUserParent | undefined,
  ...allowed: UserPermission[]
) {
  return (
    caller?.orgId === user.orgId &&
    (caller.id === user.id ||
      allowed.some((permission) =>
        caller.getPermissions().includes(permission),
      ))
  );
}

const User: GQLUserResolvers = {
  email(user, _, context) {
    return canReadUserData(user, context.getUser(), UserPermission.MANAGE_USERS)
      ? user.email
      : '';
  },
  createdAt(user, _, context) {
    return canReadUserData(user, context.getUser(), UserPermission.MANAGE_USERS)
      ? String(user.createdAt.getTime())
      : '';
  },
  approvedByAdmin(user, _, context) {
    return canReadUserData(user, context.getUser(), UserPermission.MANAGE_USERS)
      ? user.approvedByAdmin
      : null;
  },
  rejectedByAdmin(user, _, context) {
    return canReadUserData(user, context.getUser(), UserPermission.MANAGE_USERS)
      ? user.rejectedByAdmin
      : null;
  },
  role(user, _, context) {
    return canReadUserData(
      user,
      context.getUser(),
      UserPermission.MANAGE_USERS,
      UserPermission.EDIT_MRT_QUEUES,
    )
      ? (Object.values(GQLUserRole).find((role) => role === user.role) ?? null)
      : null;
  },
  loginMethods(user, _, context, info) {
    // Signup returns the method supplied by the invitee before a session exists.
    return canReadUserData(user, context.getUser()) ||
      info.path.prev?.typename === 'SignUpSuccessResponse'
      ? user.loginMethods
      : [];
  },
  permissions(user, _, context) {
    return canReadUserData(user, context.getUser())
      ? user.getPermissions()
      : [];
  },
  async notifications(user, _, context) {
    if (!canReadUserData(user, context.getUser())) return { edges: [] };
    const api = context.dataSources.notificationsAPI;
    const notifications = await api.getNotificationsForUser(user.id);
    return { edges: notifications.map((it) => ({ node: it })) };
  },
  async favoriteRules(user, _, context) {
    if (!canReadUserData(user, context.getUser())) return [];
    return context.dataSources.userAPI.getFavoriteRules(user.id, user.orgId);
  },
  async interfacePreferences(user, _, context) {
    if (!canReadUserData(user, context.getUser())) {
      return {
        moderatorSafetyGrayscale: false,
        moderatorSafetyBlurLevel: 0,
        moderatorSafetyMuteVideo: false,
        moderatorSafetySepia: false,
        mrtChartConfigurations: [],
      };
    }
    const settings =
      await context.services.UserManagementService.getUserInterfaceSettings({
        userId: user.id,
        orgId: user.orgId,
      });
    return {
      ...settings,
      mrtChartConfigurations: settings.mrtChartConfigurations.map((it) => {
        if (!('metric' in it)) {
          throw new Error('No metric found in MRT chart configuration');
        }
        if (it.metric === 'DECISIONS') {
          return it as GQLGetDecisionCountSettings;
        } else {
          return it as GQLGetJobCreationCountSettings;
        }
      }),
    };
  },
  async favoriteMRTQueues(user, _, context) {
    const caller = context.getUser();
    if (caller == null) {
      throw unauthenticatedError('User required.');
    }
    if (caller.id !== user.id || caller.orgId !== user.orgId) {
      throw forbiddenError('User does not have access to these queues');
    }

    const favorites =
      await context.services.ManualReviewToolService.getFavoriteQueuesForUser({
        userId: user.id,
        orgId: user.orgId,
      });
    if (favorites.length === 0) {
      return [];
    }
    const reviewableQueues =
      await context.services.ManualReviewToolService.getReviewableQueuesForUser(
        {
          invoker: {
            userId: caller.id,
            permissions: caller.getPermissions(),
            orgId: caller.orgId,
          },
          queueIds: favorites.map((queue) => queue.id),
        },
      );
    const reviewableQueueIds = new Set(
      reviewableQueues.map((queue) => queue.id),
    );
    return favorites.filter((queue) => reviewableQueueIds.has(queue.id));
  },
  async reviewableQueues(_, { queueIds }, context) {
    const user = context.getUser();
    if (user == null) {
      throw unauthenticatedError('Authenticated user required');
    }

    const queues =
      await context.services.ManualReviewToolService.getReviewableQueuesForUser(
        {
          invoker: {
            userId: user.id,
            permissions: user.getPermissions(),
            orgId: user.orgId,
          },
          queueIds: queueIds ?? undefined,
        },
      );

    return queues;
  },
};

const resolvers = { Query, Mutation, User };

export { typeDefs, resolvers };
