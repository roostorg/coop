import { vi } from 'vitest';

import { type Action } from '../../services/moderationConfigService/index.js';
import { UserPermission } from '../../services/userManagementService/index.js';
import { resolveOrgActions, resolvers } from './org.js';

function makeAction(
  id: string,
  actionType: Action['actionType'],
  orgId: string,
): Action {
  const base = {
    id,
    orgId,
    name: id,
    description: null,
    penalty: 'NONE' as const,
    applyUserStrikes: false,
  };
  if (actionType === 'CUSTOM_ACTION') {
    return {
      ...base,
      actionType,
      callbackUrl: 'https://example.com',
      callbackUrlBody: null,
      callbackUrlHeaders: null,
      customMrtApiParams: null,
    };
  }
  return { ...base, actionType };
}

describe('Org resolvers', () => {
  describe('hasHashBanksEnabled', () => {
    const resolve = resolvers.Org.hasHashBanksEnabled as (
      org: { id: string },
      args: object,
      ctx: unknown,
    ) => boolean;

    function readFlag(user: { orgId: string } | null, isConfigured: boolean) {
      return resolve(
        { id: 'org-1' },
        {},
        {
          getUser: () => user,
          services: { HMAHashBankService: { isConfigured } },
        },
      );
    }

    it.each([true, false])('returns %s for an org member', (configured) => {
      expect(readFlag({ orgId: 'org-1' }, configured)).toBe(configured);
    });

    it.each([null, { orgId: 'org-2' }])(
      'requires the caller to belong to the org',
      (user) => {
        expect(() => readFlag(user, true)).toThrow(
          expect.objectContaining({ extensions: { code: 'UNAUTHENTICATED' } }),
        );
      },
    );
  });

  describe('resolveOrgActions', () => {
    function makeContext(opts: {
      orgId: string;
      callerOrgId?: string;
      actionTypes: Array<{ id: string; actionType: Action['actionType'] }>;
      hasNCMECReportingEnabled: boolean;
    }) {
      const actions = opts.actionTypes.map((a) =>
        makeAction(a.id, a.actionType, opts.orgId),
      );
      const getActions = vi.fn(async () => actions);
      const hasNCMECReportingEnabled = vi.fn(
        async () => opts.hasNCMECReportingEnabled,
      );
      const ctx = {
        getUser: () => ({ orgId: opts.callerOrgId ?? opts.orgId }),
        services: {
          ModerationConfigService: { getActions },
          NcmecService: { hasNCMECReportingEnabled },
        },
      };
      return { ctx, getActions, hasNCMECReportingEnabled };
    }

    it('hides ENQUEUE_TO_NCMEC built-in when NCMEC reporting is disabled', async () => {
      const { ctx } = makeContext({
        orgId: 'org-1',
        actionTypes: [
          { id: 'a-custom', actionType: 'CUSTOM_ACTION' },
          { id: 'a-mrt', actionType: 'ENQUEUE_TO_MRT' },
          { id: 'a-author', actionType: 'ENQUEUE_AUTHOR_TO_MRT' },
          { id: 'a-ncmec', actionType: 'ENQUEUE_TO_NCMEC' },
        ],
        hasNCMECReportingEnabled: false,
      });

      const result = await resolveOrgActions({ id: 'org-1' }, {}, ctx);
      expect(result.map((it) => it.id).sort()).toEqual([
        'a-author',
        'a-custom',
        'a-mrt',
      ]);
    });

    it('returns ENQUEUE_TO_NCMEC built-in when NCMEC reporting is enabled', async () => {
      const { ctx } = makeContext({
        orgId: 'org-1',
        actionTypes: [
          { id: 'a-mrt', actionType: 'ENQUEUE_TO_MRT' },
          { id: 'a-ncmec', actionType: 'ENQUEUE_TO_NCMEC' },
        ],
        hasNCMECReportingEnabled: true,
      });

      const result = await resolveOrgActions({ id: 'org-1' }, {}, ctx);
      expect(result.map((it) => it.id).sort()).toEqual(['a-mrt', 'a-ncmec']);
    });

    it('rejects when caller org does not match the requested org (IDOR guard)', async () => {
      const { ctx, getActions, hasNCMECReportingEnabled } = makeContext({
        orgId: 'org-1',
        callerOrgId: 'other-org',
        actionTypes: [],
        hasNCMECReportingEnabled: false,
      });

      await expect(resolveOrgActions({ id: 'org-1' }, {}, ctx)).rejects.toThrow(
        'User required.',
      );
      expect(getActions).not.toHaveBeenCalled();
      expect(hasNCMECReportingEnabled).not.toHaveBeenCalled();
    });
  });

  describe('Org sensitive field resolvers require MANAGE_ORG', () => {
    function makeCtx(opts: {
      orgId: string;
      permissions: readonly UserPermission[];
      callerOrgId?: string;
    }) {
      const getActivatedApiKeyForOrg = vi.fn(async () => ({
        key: 'api-key-secret',
      }));
      const getPublicSigningKeyPem = vi.fn(async () => 'PEM_BODY');
      const getAllIntegrationConfigs = vi.fn(async () => []);
      const ctx = {
        getUser: () => ({
          id: 'user-1',
          orgId: opts.callerOrgId ?? opts.orgId,
          getPermissions: () => opts.permissions,
        }),
        dataSources: {
          orgAPI: { getActivatedApiKeyForOrg, getPublicSigningKeyPem },
          integrationAPI: { getAllIntegrationConfigs },
        },
      };
      return {
        ctx,
        getActivatedApiKeyForOrg,
        getPublicSigningKeyPem,
        getAllIntegrationConfigs,
      };
    }

    const orgParent = { id: 'org-1' };
    const Org = resolvers.Org as Record<
      'apiKey' | 'publicSigningKey' | 'integrationConfigs',
      (
        parent: typeof orgParent,
        args: unknown,
        ctx: unknown,
      ) => Promise<unknown>
    >;

    it('Org.apiKey throws forbiddenError when caller lacks MANAGE_ORG', async () => {
      const { ctx, getActivatedApiKeyForOrg } = makeCtx({
        orgId: 'org-1',
        permissions: [UserPermission.VIEW_MRT],
      });
      await expect(Org.apiKey(orgParent, {}, ctx)).rejects.toThrow(
        'User does not have permission to view the org API key',
      );
      expect(getActivatedApiKeyForOrg).not.toHaveBeenCalled();
    });

    it('Org.apiKey returns the key when caller has MANAGE_ORG', async () => {
      const { ctx, getActivatedApiKeyForOrg } = makeCtx({
        orgId: 'org-1',
        permissions: [UserPermission.MANAGE_ORG],
      });
      await expect(Org.apiKey(orgParent, {}, ctx)).resolves.toBe(
        'api-key-secret',
      );
      expect(getActivatedApiKeyForOrg).toHaveBeenCalledWith('org-1');
    });

    it('Org.publicSigningKey throws forbiddenError when caller lacks MANAGE_ORG', async () => {
      const { ctx, getPublicSigningKeyPem } = makeCtx({
        orgId: 'org-1',
        permissions: [UserPermission.VIEW_MRT],
      });
      await expect(Org.publicSigningKey(orgParent, {}, ctx)).rejects.toThrow(
        'User does not have permission to view the webhook signing key',
      );
      expect(getPublicSigningKeyPem).not.toHaveBeenCalled();
    });

    it('Org.integrationConfigs throws forbiddenError when caller lacks MANAGE_ORG', async () => {
      const { ctx, getAllIntegrationConfigs } = makeCtx({
        orgId: 'org-1',
        permissions: [UserPermission.VIEW_MRT],
      });
      await expect(Org.integrationConfigs(orgParent, {}, ctx)).rejects.toThrow(
        'User does not have permission to view integration configs',
      );
      expect(getAllIntegrationConfigs).not.toHaveBeenCalled();
    });

    it('Org.apiKey still throws unauthenticatedError when caller is in a different org (IDOR guard runs first)', async () => {
      const { ctx } = makeCtx({
        orgId: 'org-1',
        callerOrgId: 'other-org',
        permissions: [UserPermission.MANAGE_ORG],
      });
      await expect(Org.apiKey(orgParent, {}, ctx)).rejects.toThrow(
        'User required.',
      );
    });

    it('Org.publicSigningKey rejects callers from another org even with MANAGE_ORG', async () => {
      const { ctx } = makeCtx({
        orgId: 'org-1',
        callerOrgId: 'other-org',
        permissions: [UserPermission.MANAGE_ORG],
      });

      await expect(Org.publicSigningKey(orgParent, {}, ctx)).rejects.toThrow(
        'User required.',
      );
    });

    it('Org.integrationConfigs rejects callers from another org even with MANAGE_ORG', async () => {
      const { ctx } = makeCtx({
        orgId: 'org-1',
        callerOrgId: 'other-org',
        permissions: [UserPermission.MANAGE_ORG],
      });

      await expect(Org.integrationConfigs(orgParent, {}, ctx)).rejects.toThrow(
        'User required.',
      );
    });
  });

  describe('Org.usersWhoCanReviewEveryQueue is not readable cross-tenant (PII leak guard)', () => {
    function makeCtx(opts: { orgId: string; callerOrgId?: string | null }) {
      const getOrgUsersForGraphQL = vi.fn(async () => []);
      const ctx = {
        getUser: () =>
          opts.callerOrgId === null
            ? null
            : { id: 'user-1', orgId: opts.callerOrgId ?? opts.orgId },
        dataSources: {
          orgAPI: { getOrgUsersForGraphQL },
        },
      };
      return { ctx, getOrgUsersForGraphQL };
    }

    const orgParent = { id: 'org-1' };
    const Org = resolvers.Org as Record<
      'usersWhoCanReviewEveryQueue',
      (
        parent: typeof orgParent,
        args: unknown,
        ctx: unknown,
      ) => Promise<unknown>
    >;

    it('throws when the caller belongs to a different org (IDOR guard)', async () => {
      const { ctx, getOrgUsersForGraphQL } = makeCtx({
        orgId: 'org-1',
        callerOrgId: 'other-org',
      });
      await expect(
        Org.usersWhoCanReviewEveryQueue(orgParent, {}, ctx),
      ).rejects.toThrow('User required.');
      expect(getOrgUsersForGraphQL).not.toHaveBeenCalled();
    });

    it('throws when there is no authenticated user', async () => {
      const { ctx, getOrgUsersForGraphQL } = makeCtx({
        orgId: 'org-1',
        callerOrgId: null,
      });
      await expect(
        Org.usersWhoCanReviewEveryQueue(orgParent, {}, ctx),
      ).rejects.toThrow('User required.');
      expect(getOrgUsersForGraphQL).not.toHaveBeenCalled();
    });
  });

  describe('Org.mrtQueues is membership-scoped', () => {
    function makeCtx(opts: { callerOrgId?: string | null }) {
      const getReviewableQueuesForUser = vi.fn(async () => [
        { id: 'q-1', orgId: 'org-1', name: 'q-1' },
      ]);
      const getAllQueuesForOrgAndDangerouslyBypassPermissioning = vi.fn(
        async () => {
          throw new Error('resolver must not bypass permissioning');
        },
      );
      const ctx = {
        getUser: () =>
          opts.callerOrgId === null
            ? null
            : {
                id: 'user-1',
                orgId: opts.callerOrgId ?? 'org-1',
                getPermissions: () => [UserPermission.VIEW_MRT],
              },
        services: {
          ManualReviewToolService: {
            getReviewableQueuesForUser,
            getAllQueuesForOrgAndDangerouslyBypassPermissioning,
          },
        },
      };
      return {
        ctx,
        getReviewableQueuesForUser,
        getAllQueuesForOrgAndDangerouslyBypassPermissioning,
      };
    }

    const orgParent = { id: 'org-1' };
    const Org = resolvers.Org as Record<
      'mrtQueues',
      (
        parent: typeof orgParent,
        args: unknown,
        ctx: unknown,
      ) => Promise<unknown>
    >;

    it('delegates to getReviewableQueuesForUser, not the bypass helper', async () => {
      const {
        ctx,
        getReviewableQueuesForUser,
        getAllQueuesForOrgAndDangerouslyBypassPermissioning,
      } = makeCtx({});
      await expect(Org.mrtQueues(orgParent, {}, ctx)).resolves.toEqual([
        { id: 'q-1', orgId: 'org-1', name: 'q-1' },
      ]);
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
      });
      expect(
        getAllQueuesForOrgAndDangerouslyBypassPermissioning,
      ).not.toHaveBeenCalled();
    });

    it('throws the IDOR guard when the caller is in a different org', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        callerOrgId: 'other-org',
      });
      await expect(Org.mrtQueues(orgParent, {}, ctx)).rejects.toThrow(
        'User required',
      );
      expect(getReviewableQueuesForUser).not.toHaveBeenCalled();
    });

    it('throws when there is no authenticated user', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        callerOrgId: null,
      });
      await expect(Org.mrtQueues(orgParent, {}, ctx)).rejects.toThrow(
        'User required',
      );
      expect(getReviewableQueuesForUser).not.toHaveBeenCalled();
    });
  });

  describe('Org.ncmecReports requires VIEW_CHILD_SAFETY_DATA', () => {
    function makeCtx(opts: {
      permissions: readonly UserPermission[];
      callerOrgId?: string;
    }) {
      const getNcmecReports = vi.fn(async () => [] as unknown[]);
      const ctx = {
        getUser: () => ({
          id: 'user-1',
          orgId: opts.callerOrgId ?? 'org-1',
          getPermissions: () => opts.permissions,
        }),
        services: { NcmecService: { getNcmecReports } },
      };
      return { ctx, getNcmecReports };
    }

    const orgParent = { id: 'org-1' };
    const Org = resolvers.Org as Record<
      'ncmecReports',
      (
        parent: typeof orgParent,
        args: unknown,
        ctx: unknown,
      ) => Promise<unknown>
    >;

    it('throws forbiddenError when the caller lacks VIEW_CHILD_SAFETY_DATA', async () => {
      const { ctx, getNcmecReports } = makeCtx({
        permissions: [UserPermission.VIEW_MRT],
      });
      await expect(Org.ncmecReports(orgParent, {}, ctx)).rejects.toThrow(
        'VIEW_CHILD_SAFETY_DATA permission required',
      );
      expect(getNcmecReports).not.toHaveBeenCalled();
    });

    it('throws the IDOR guard first when the caller is in a different org', async () => {
      const { ctx, getNcmecReports } = makeCtx({
        permissions: [UserPermission.VIEW_CHILD_SAFETY_DATA],
        callerOrgId: 'other-org',
      });
      await expect(Org.ncmecReports(orgParent, {}, ctx)).rejects.toThrow(
        'User required.',
      );
      expect(getNcmecReports).not.toHaveBeenCalled();
    });

    it('reaches the service when the caller has VIEW_CHILD_SAFETY_DATA', async () => {
      const { ctx, getNcmecReports } = makeCtx({
        permissions: [UserPermission.VIEW_CHILD_SAFETY_DATA],
      });
      await expect(Org.ncmecReports(orgParent, {}, ctx)).resolves.toEqual([]);
      expect(getNcmecReports).toHaveBeenCalledWith({
        orgId: 'org-1',
        reviewerId: 'user-1',
      });
    });
  });

  describe('failedNcmecSubmissions', () => {
    const Org = resolvers.Org as Record<
      'failedNcmecSubmissions',
      (parent: unknown, args: unknown, ctx: unknown) => Promise<unknown>
    >;

    let originalNcmecEnv: string | undefined;
    beforeEach(() => {
      originalNcmecEnv = process.env.NCMEC_ENV;
    });
    afterEach(() => {
      if (originalNcmecEnv === undefined) {
        delete process.env.NCMEC_ENV;
      } else {
        process.env.NCMEC_ENV = originalNcmecEnv;
      }
    });

    const decision = (id: string, jobId: string) => ({
      id,
      org_id: 'org-1',
      reviewer_id: 'reviewer-1',
      created_at: new Date('2026-11-01T12:00:00Z'),
      job_payload: {
        id: jobId,
        payload: {
          item: { itemId: 'user-1', itemTypeIdentifier: { id: 'type-1' } },
        },
      },
    });

    it("lists a decision that another decision's test report doesn't cover, with its attempt mode", async () => {
      process.env.NCMEC_ENV = 'production';
      const ctx = {
        getUser: () => ({
          id: 'viewer-1',
          orgId: 'org-1',
          getPermissions: () => [UserPermission.VIEW_CHILD_SAFETY_DATA],
        }),
        services: {
          ManualReviewToolService: {
            getNcmecDecisionsForOrg: vi.fn(async () => [
              decision('reported', 'job-reported'),
              decision('failed', 'job-failed'),
            ]),
          },
          NcmecService: {
            getNcmecReportCoverage: vi.fn(async () => ({
              reportedJobIds: new Set(['job-reported']),
              users: [
                {
                  orgId: 'org-1',
                  userId: 'user-1',
                  userItemTypeId: 'type-1',
                  hasProductionReport: false,
                  latestUnlinkedTestReportAt: null,
                },
              ],
            })),
            getNcmecErrorsForJobIds: vi.fn(async () => [
              {
                job_id: 'job-failed',
                status: 'RETRYABLE_ERROR',
                retry_count: 2,
                last_error: 'boom',
                is_test: true,
              },
            ]),
          },
          ModerationConfigService: {
            getItemTypes: vi.fn(async () => [
              { id: 'type-1', kind: 'USER', name: 'User' },
            ]),
          },
        },
      };

      const result = await Org.failedNcmecSubmissions({ id: 'org-1' }, {}, ctx);

      expect(result).toEqual([
        expect.objectContaining({
          decisionId: 'failed',
          status: 'RETRYABLE_ERROR',
          attemptMode: 'TEST',
          canRetryInCurrentMode: false,
        }),
      ]);
    });
  });
});
