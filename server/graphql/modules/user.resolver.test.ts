import { makeExecutableSchema } from '@graphql-tools/schema';
import { graphql } from 'graphql/index.js';
import { vi } from 'vitest';

import { UserPermission } from '../../services/userManagementService/index.js';
import { authorizedRootResolvers } from '../../test/authorizedRootResolvers.js';
import allResolvers from '../resolvers.js';
import typeDefs from '../schema.js';
import { authorizeSchema } from '../utils/authorization.js';
import { resolvers as userResolvers } from './user.js';

const resolvers = authorizedRootResolvers(userResolvers);

describe('user resolvers', () => {
  describe('User field visibility', () => {
    const schema = authorizeSchema(
      makeExecutableSchema({ typeDefs, resolvers: allResolvers }),
    );
    const target = {
      id: 'member',
      orgId: 'org',
      firstName: 'Pat',
      lastName: 'Lee',
      email: 'pat@example.com',
      role: 'ADMIN',
      loginMethods: ['saml'],
      approvedByAdmin: true,
      rejectedByAdmin: false,
      createdAt: new Date(1234),
      getPermissions: () => [UserPermission.EDIT_MRT_QUEUES],
    };
    const fields = `id firstName lastName email role approvedByAdmin rejectedByAdmin createdAt loginMethods permissions
      notifications { edges { node { id } } } favoriteRules { id }
      interfacePreferences { moderatorSafetyBlurLevel mrtChartConfigurations { __typename } }`;
    const account = {
      email: target.email,
      createdAt: '1234',
      role: 'ADMIN',
      approvedByAdmin: true,
      rejectedByAdmin: false,
    };
    const privateFields = {
      loginMethods: [],
      permissions: [],
      notifications: { edges: [] },
      favoriteRules: [],
      interfacePreferences: {
        moderatorSafetyBlurLevel: 0,
        mrtChartConfigurations: [],
      },
    };

    async function run(
      source: string,
      permissions: UserPermission[],
      id = 'viewer',
    ) {
      return graphql({
        schema,
        source,
        contextValue: {
          getUser: () => ({
            id,
            orgId: 'org',
            getPermissions: () => permissions,
          }),
          dataSources: {
            userAPI: {
              getGraphQLUserFromId: () => target,
              getFavoriteRules: () => [{ id: 'rule', ruleType: 'CONTENT' }],
            },
            orgAPI: {
              getGraphQLOrgFromId: () => ({ id: 'org' }),
              getOrgUsersForGraphQL: () => [target],
            },
            notificationsAPI: {
              getNotificationsForUser: () => [{ id: 'alert' }],
            },
          },
          services: {
            UserManagementService: {
              getUserInterfaceSettings: () => ({
                moderatorSafetyBlurLevel: 7,
                mrtChartConfigurations: [],
              }),
            },
          },
        },
      });
    }

    it('preserves colleague selectors without account or personal data', async () => {
      const member = {
        id: 'member',
        firstName: 'Pat',
        lastName: 'Lee',
        email: '',
        createdAt: '',
        role: null,
        approvedByAdmin: null,
        rejectedByAdmin: null,
        ...privateFields,
      };
      expect(
        await run(
          `{ user(id: "member") { ${fields} } myOrg { users { ${fields} } usersWhoCanReviewEveryQueue { id } } }`,
          [UserPermission.VIEW_RULES_DASHBOARD],
        ),
      ).toEqual({
        data: {
          user: member,
          myOrg: { users: [member], usersWhoCanReviewEveryQueue: [] },
        },
      });
    });

    it('shows account metadata but not private settings to user managers', async () => {
      expect(
        await run(`{ myOrg { users { ${fields} } } }`, [
          UserPermission.MANAGE_USERS,
          UserPermission.VIEW_RULES_DASHBOARD,
        ]),
      ).toMatchObject({
        data: { myOrg: { users: [{ ...account, ...privateFields }] } },
      });
    });

    it('keeps roles available to queue editors without disclosing email', async () => {
      expect(
        await run(
          '{ myOrg { usersWhoCanReviewEveryQueue { id role email } } }',
          [UserPermission.EDIT_MRT_QUEUES],
        ),
      ).toEqual({
        data: {
          myOrg: {
            usersWhoCanReviewEveryQueue: [
              { id: 'member', role: 'ADMIN', email: '' },
            ],
          },
        },
      });
    });

    it('returns personal data for the same user', async () => {
      expect(
        await run(
          `{ user(id: "member") { ${fields} } }`,
          [UserPermission.VIEW_RULES_DASHBOARD],
          'member',
        ),
      ).toMatchObject({
        data: {
          user: {
            ...account,
            loginMethods: ['saml'],
            permissions: ['EDIT_MRT_QUEUES'],
            notifications: { edges: [{ node: { id: 'alert' } }] },
            favoriteRules: [{ id: 'rule' }],
            interfacePreferences: { moderatorSafetyBlurLevel: 7 },
          },
        },
      });
    });

    it('preserves the signup login method without exposing private data before login', async () => {
      expect(
        await graphql({
          schema,
          source: `mutation {
            signUp(input: {
              email: "pat@example.com", loginMethod: SAML,
              firstName: "Pat", lastName: "Lee", orgId: "org"
            }) {
              ... on SignUpSuccessResponse {
                data { id loginMethods permissions notifications { edges { node { id } } } }
              }
            }
          }`,
          contextValue: {
            getUser: () => undefined,
            dataSources: { userAPI: { signUp: () => target } },
          },
        }),
      ).toEqual({
        data: {
          signUp: {
            data: {
              id: 'member',
              loginMethods: ['saml'],
              permissions: [],
              notifications: { edges: [] },
            },
          },
        },
      });
    });

    it.each(['addFavoriteRule', 'removeFavoriteRule', 'updateRole'])(
      'checks %s before invoking the data layer',
      async (name) => {
        const args =
          name === 'updateRole'
            ? '(input: { id: "member", role: ADMIN })'
            : '(ruleId: "rule") { _ }';
        expect(await run(`mutation { ${name}${args} }`, [])).toMatchObject({
          errors: [{ extensions: { code: 'FORBIDDEN' } }],
        });
      },
    );
  });

  describe('Mutation.deleteUser', () => {
    function makeCtx(permissions: readonly UserPermission[]) {
      const deleteUser = vi.fn(async () => true);
      const ctx = {
        getUser: () => ({
          id: 'admin-1',
          orgId: 'org-1',
          getPermissions: () => permissions,
        }),
        dataSources: { userAPI: { deleteUser } },
      };
      return { ctx, deleteUser };
    }

    const Mutation = resolvers.Mutation as {
      deleteUser: (
        parent: unknown,
        args: { id: string },
        ctx: unknown,
      ) => Promise<unknown>;
    };

    it('throws forbiddenError when caller lacks MANAGE_USERS', async () => {
      const { ctx, deleteUser } = makeCtx([
        UserPermission.VIEW_MRT,
        UserPermission.VIEW_MRT_DATA,
        // Carrying MANAGE_ORG without MANAGE_USERS used to be enough; after
        // the permission split for the role-editor (issue #406) user-mutation
        // resolvers gate strictly on MANAGE_USERS, so this caller must be
        // rejected even though they hold the legacy "highest-impact" cap.
        UserPermission.MANAGE_ORG,
      ]);
      await expect(
        Mutation.deleteUser({}, { id: 'victim-1' }, ctx),
      ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
      expect(deleteUser).not.toHaveBeenCalled();
    });

    it('delegates to userAPI.deleteUser when caller has MANAGE_USERS', async () => {
      const { ctx, deleteUser } = makeCtx([UserPermission.MANAGE_USERS]);
      await expect(
        Mutation.deleteUser({}, { id: 'victim-1' }, ctx),
      ).resolves.toBe(true);
      expect(deleteUser).toHaveBeenCalledWith({
        id: 'victim-1',
        orgId: 'org-1',
      });
    });
  });

  describe('MRT favorites respect the caller queue access', () => {
    const caller = {
      id: 'caller-1',
      orgId: 'org-1',
      getPermissions: () => [UserPermission.VIEW_MRT],
    };
    const favoriteQueues = [
      { id: 'q-allowed', orgId: 'org-1', name: 'Allowed' },
      { id: 'q-denied', orgId: 'org-1', name: 'Denied' },
    ];

    function makeCtx(opts?: { reviewableQueueIds?: string[]; user?: null }) {
      const reviewableQueueIds = opts?.reviewableQueueIds ?? ['q-allowed'];
      const getFavoriteQueuesForUser = vi.fn(async () => favoriteQueues);
      const getReviewableQueuesForUser = vi.fn(
        async ({ queueIds }: { queueIds?: readonly string[] }) =>
          favoriteQueues.filter(
            (queue) =>
              reviewableQueueIds.includes(queue.id) &&
              (queueIds == null || queueIds.includes(queue.id)),
          ),
      );
      const addFavoriteQueueForUser = vi.fn(async () => undefined);
      const ctx = {
        getUser: () => (opts?.user === null ? null : caller),
        services: {
          ManualReviewToolService: {
            getFavoriteQueuesForUser,
            getReviewableQueuesForUser,
            addFavoriteQueueForUser,
          },
        },
      };
      return {
        ctx,
        getFavoriteQueuesForUser,
        getReviewableQueuesForUser,
        addFavoriteQueueForUser,
      };
    }

    const User = resolvers.User as {
      favoriteMRTQueues: (
        parent: { id: string; orgId: string },
        args: unknown,
        ctx: unknown,
      ) => Promise<unknown>;
      reviewableQueues: (
        parent: unknown,
        args: { queueIds?: string[] | null },
        ctx: unknown,
      ) => Promise<unknown>;
    };
    const Mutation = resolvers.Mutation as {
      addFavoriteMRTQueue: (
        parent: unknown,
        args: { queueId: string },
        ctx: unknown,
      ) => Promise<unknown>;
    };

    it('rejects unauthenticated favorite queue reads', async () => {
      const { ctx, getFavoriteQueuesForUser } = makeCtx({ user: null });
      await expect(
        User.favoriteMRTQueues({ id: 'caller-1', orgId: 'org-1' }, {}, ctx),
      ).rejects.toThrow('User required.');
      expect(getFavoriteQueuesForUser).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated favorite queue writes', async () => {
      const { ctx, addFavoriteQueueForUser } = makeCtx({ user: null });
      await expect(
        Mutation.addFavoriteMRTQueue({}, { queueId: 'q-allowed' }, ctx),
      ).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } });
      expect(addFavoriteQueueForUser).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated reviewable queue reads', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({ user: null });
      await expect(
        User.reviewableQueues({}, { queueIds: null }, ctx),
      ).rejects.toThrow('Authenticated user required');
      expect(getReviewableQueuesForUser).not.toHaveBeenCalled();
    });

    it("filters the caller's stale favorites through their reviewable queues", async () => {
      const { ctx, getFavoriteQueuesForUser, getReviewableQueuesForUser } =
        makeCtx();

      await expect(
        User.favoriteMRTQueues({ id: 'caller-1', orgId: 'org-1' }, {}, ctx),
      ).resolves.toEqual([favoriteQueues[0]]);
      expect(getFavoriteQueuesForUser).toHaveBeenCalledWith({
        userId: 'caller-1',
        orgId: 'org-1',
      });
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'caller-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
        queueIds: ['q-allowed', 'q-denied'],
      });
    });

    it("rejects another user's favorites", async () => {
      const { ctx, getFavoriteQueuesForUser } = makeCtx();
      await expect(
        User.favoriteMRTQueues({ id: 'other-user', orgId: 'org-1' }, {}, ctx),
      ).rejects.toThrow('User does not have access to these queues');
      expect(getFavoriteQueuesForUser).not.toHaveBeenCalled();
    });

    it('rejects favorites from another organization', async () => {
      const { ctx, getFavoriteQueuesForUser } = makeCtx();
      await expect(
        User.favoriteMRTQueues({ id: 'other-user', orgId: 'org-2' }, {}, ctx),
      ).rejects.toThrow('User does not have access to these queues');
      expect(getFavoriteQueuesForUser).not.toHaveBeenCalled();
    });

    it('rejects favoriting a queue the caller cannot review', async () => {
      const { ctx, addFavoriteQueueForUser } = makeCtx();
      await expect(
        Mutation.addFavoriteMRTQueue({}, { queueId: 'q-denied' }, ctx),
      ).rejects.toThrow('User does not have access to this queue');
      expect(addFavoriteQueueForUser).not.toHaveBeenCalled();
    });

    it('allows favoriting a queue the caller can review', async () => {
      const { ctx, addFavoriteQueueForUser } = makeCtx();
      await expect(
        Mutation.addFavoriteMRTQueue({}, { queueId: 'q-allowed' }, ctx),
      ).resolves.toBeDefined();
      expect(addFavoriteQueueForUser).toHaveBeenCalledWith({
        userId: 'caller-1',
        orgId: 'org-1',
        queueId: 'q-allowed',
      });
    });

    it('passes requested queue IDs into the reviewable queue lookup', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        reviewableQueueIds: ['q-allowed', 'q-denied'],
      });
      await expect(
        User.reviewableQueues({}, { queueIds: ['q-allowed'] }, ctx),
      ).resolves.toEqual([favoriteQueues[0]]);
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'caller-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
        queueIds: ['q-allowed'],
      });
    });
  });
});
