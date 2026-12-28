import { vi } from 'vitest';

import { UserPermission } from '../../services/userManagementService/index.js';
import { authorizedRootResolvers } from '../../test/authorizedRootResolvers.js';
import { CoopError, ErrorType } from '../../utils/errors.js';
import { resolvers as mrtResolvers } from './manualReviewTool.js';

const resolvers = authorizedRootResolvers(mrtResolvers);

type ResolverFn = (
  parent: unknown,
  args: unknown,
  ctx: unknown,
) => Promise<unknown>;

const Query = resolvers.Query as Record<
  'getTotalPendingJobsCount' | 'manualReviewQueue' | 'getExistingJobsForItem',
  ResolverFn
>;
const Mutation = resolvers.Mutation as Record<
  | 'dequeueManualReviewJob'
  | 'submitManualReviewDecision'
  | 'createManualReviewJobComment'
  | 'deleteManualReviewJobComment'
  | 'logSkip'
  | 'releaseJobLock',
  ResolverFn
>;
const ManualReviewQueue = resolvers.ManualReviewQueue as Record<
  | 'jobs'
  | 'pendingJobCount'
  | 'inReviewJobCount'
  | 'oldestJobCreatedAt'
  | 'explicitlyAssignedReviewers'
  | 'assignedRoleIds'
  | 'hiddenActionIds'
  | 'clearReportsTriggerActionIds',
  ResolverFn
>;
const ManualReviewJob = resolvers.ManualReviewJob as Record<
  'numTimesReported',
  ResolverFn
>;

function makeCtx(opts: {
  reviewableQueueIds: string[];
  user?: {
    id: string;
    orgId: string;
    permissions: readonly UserPermission[];
    email?: string;
  } | null;
}) {
  const user =
    opts.user === undefined
      ? { id: 'user-1', orgId: 'org-1', permissions: [UserPermission.VIEW_MRT] }
      : opts.user;

  const getReviewableQueuesForUser = vi.fn(
    async ({ queueIds }: { queueIds?: readonly string[] }) =>
      opts.reviewableQueueIds
        .filter((id) => queueIds == null || queueIds.includes(id))
        .map((id) => ({ id, orgId: 'org-1', name: id })),
  );
  const getAllQueuesForOrgAndDangerouslyBypassPermissioning = vi.fn(
    async () => {
      throw new Error('resolver must not bypass permissioning (#1150)');
    },
  );
  const getQueueForOrgAndDangerouslyBypassPermissioning = vi.fn(async () => {
    throw new Error('resolver must not bypass permissioning');
  });
  const getTotalPendingJobCountForQueues = vi.fn(async () => 7);
  const dequeueNextJob = vi.fn(async () => null);
  const submitDecision = vi.fn(async () => ({ warnings: [] }));
  const getAllJobsForQueue = vi.fn(async () => []);
  const getJobsForQueue = vi.fn(async () => []);
  const getExistingJobsForItem = vi.fn(async () => []);
  const getInReviewJobCountForExistingQueue = vi.fn(async () => 2);
  const getPendingJobCount = vi.fn(async () => 3);
  const getOldestJobCreatedAt = vi.fn(async () => new Date(0));
  const getUsersWhoCanSeeQueue = vi.fn(
    async (): Promise<{ userId: string }[]> => [],
  );
  const getHiddenActionsForQueue = vi.fn(async (): Promise<string[]> => [
    'action-1',
  ]);
  const getClearReportsTriggerActionsForQueue = vi.fn(
    async (): Promise<string[]> => [],
  );
  const getGraphQLUsersFromIds = vi.fn(async (): Promise<unknown[]> => []);
  const getNumTimesReported = vi.fn(async () => 0);
  const getNumTimesReportedForItems = vi.fn(
    async ({ itemIds }: { itemIds: readonly string[] }) =>
      new Map(itemIds.map((itemId) => [itemId, 0] as const)),
  );

  const ctx = {
    getUser: () =>
      user == null
        ? null
        : {
            id: user.id,
            orgId: user.orgId,
            email: user.email ?? 'user@example.com',
            getPermissions: () => user.permissions,
          },
    services: {
      ManualReviewToolService: {
        getReviewableQueuesForUser,
        getAllQueuesForOrgAndDangerouslyBypassPermissioning,
        getQueueForOrgAndDangerouslyBypassPermissioning,
        getTotalPendingJobCountForQueues,
        dequeueNextJob,
        submitDecision,
        addJobComment: vi.fn(async () => ({ id: 'comment' })),
        deleteJobComment: vi.fn(),
        logSkip: vi.fn(),
        releaseJobLock: vi.fn(),
        getAllJobsForQueue,
        getJobsForQueue,
        getExistingJobsForItem,
        getPendingJobCount,
        getInReviewJobCountForExistingQueue,
        getOldestJobCreatedAt,
        getUsersWhoCanSeeQueue,
        getHiddenActionsForQueue,
        getClearReportsTriggerActionsForQueue,
      },
      ReportingService: {
        getNumTimesReported,
        getNumTimesReportedForItems,
      },
    },
    dataSources: {
      userAPI: { getGraphQLUsersFromIds },
    },
  };

  return {
    ctx,
    getReviewableQueuesForUser,
    getAllQueuesForOrgAndDangerouslyBypassPermissioning,
    getQueueForOrgAndDangerouslyBypassPermissioning,
    getTotalPendingJobCountForQueues,
    dequeueNextJob,
    submitDecision,
    getAllJobsForQueue,
    getJobsForQueue,
    getExistingJobsForItem,
    getPendingJobCount,
    getInReviewJobCountForExistingQueue,
    getOldestJobCreatedAt,
    getUsersWhoCanSeeQueue,
    getHiddenActionsForQueue,
    getClearReportsTriggerActionsForQueue,
    getGraphQLUsersFromIds,
    getNumTimesReported,
    getNumTimesReportedForItems,
  };
}

describe('MRT queue/job resolvers are membership-scoped', () => {
  describe('ManualReviewJob.numTimesReported', () => {
    const makeJob = (item: Record<string, string>) => ({
      payload: { item },
    });

    it('requires an authenticated user', async () => {
      const { ctx, getNumTimesReportedForItems } = makeCtx({
        reviewableQueueIds: [],
        user: null,
      });

      await expect(
        ManualReviewJob.numTimesReported(
          makeJob({ itemId: 'item-1' }),
          {},
          ctx,
        ),
      ).rejects.toThrow('No user found on context');
      expect(getNumTimesReportedForItems).not.toHaveBeenCalled();
    });

    it('batches report counts for jobs resolved in one tick', async () => {
      const { ctx, getNumTimesReported, getNumTimesReportedForItems } = makeCtx(
        { reviewableQueueIds: [] },
      );

      await expect(
        Promise.all(
          ['item-1', 'item-2', 'item-3'].map(async (itemId) =>
            ManualReviewJob.numTimesReported(makeJob({ itemId }), {}, ctx),
          ),
        ),
      ).resolves.toEqual([0, 0, 0]);

      expect(getNumTimesReportedForItems).toHaveBeenCalledTimes(1);
      expect(getNumTimesReportedForItems).toHaveBeenCalledWith({
        orgId: 'org-1',
        itemIds: ['item-1', 'item-2', 'item-3'],
      });
      expect(getNumTimesReported).not.toHaveBeenCalled();
    });

    it('returns zero when an item is omitted from the batched counts', async () => {
      const { ctx, getNumTimesReportedForItems } = makeCtx({
        reviewableQueueIds: [],
      });
      getNumTimesReportedForItems.mockResolvedValue(new Map());

      await expect(
        ManualReviewJob.numTimesReported(
          makeJob({ itemId: 'item-without-reports' }),
          {},
          ctx,
        ),
      ).resolves.toBe(0);
    });

    it('batches legacy jobs that store item.id instead of itemId', async () => {
      const { ctx, getNumTimesReportedForItems } = makeCtx({
        reviewableQueueIds: [],
      });

      await expect(
        ManualReviewJob.numTimesReported(
          makeJob({ id: 'legacy-item' }),
          {},
          ctx,
        ),
      ).resolves.toBe(0);
      expect(getNumTimesReportedForItems).toHaveBeenCalledWith({
        orgId: 'org-1',
        itemIds: ['legacy-item'],
      });
    });
  });

  describe('Query.getTotalPendingJobsCount', () => {
    it('counts only the queues the caller can review, never all org queues', async () => {
      const {
        ctx,
        getReviewableQueuesForUser,
        getAllQueuesForOrgAndDangerouslyBypassPermissioning,
        getTotalPendingJobCountForQueues,
      } = makeCtx({ reviewableQueueIds: ['q-1', 'q-2'] });

      await expect(Query.getTotalPendingJobsCount({}, {}, ctx)).resolves.toBe(
        7,
      );

      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
      });
      expect(getTotalPendingJobCountForQueues).toHaveBeenCalledWith('org-1', [
        'q-1',
        'q-2',
      ]);
      expect(
        getAllQueuesForOrgAndDangerouslyBypassPermissioning,
      ).not.toHaveBeenCalled();
    });

    it('throws when there is no authenticated user', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        reviewableQueueIds: [],
        user: null,
      });
      await expect(
        Query.getTotalPendingJobsCount({}, {}, ctx),
      ).rejects.toMatchObject({
        extensions: { code: 'UNAUTHENTICATED' },
      });
      expect(getReviewableQueuesForUser).not.toHaveBeenCalled();
    });
  });

  describe('Query.manualReviewQueue', () => {
    it('returns a queue the caller can review', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        reviewableQueueIds: ['q-1', 'q-2'],
      });
      await expect(
        Query.manualReviewQueue({}, { id: 'q-2' }, ctx),
      ).resolves.toMatchObject({ id: 'q-2' });
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
        queueIds: ['q-2'],
      });
    });

    it('returns null for a queue the caller is not a member of', async () => {
      const {
        ctx,
        getReviewableQueuesForUser,
        getQueueForOrgAndDangerouslyBypassPermissioning,
      } = makeCtx({ reviewableQueueIds: ['q-1'] });
      await expect(
        Query.manualReviewQueue({}, { id: 'q-forbidden' }, ctx),
      ).resolves.toBeNull();
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
        queueIds: ['q-forbidden'],
      });
      expect(
        getQueueForOrgAndDangerouslyBypassPermissioning,
      ).not.toHaveBeenCalled();
    });
  });

  describe('Query.getExistingJobsForItem', () => {
    it('searches only the queues the caller can review, never all org queues', async () => {
      const { ctx, getReviewableQueuesForUser, getExistingJobsForItem } =
        makeCtx({ reviewableQueueIds: ['q-1', 'q-2'] });

      await expect(
        Query.getExistingJobsForItem(
          {},
          { itemId: 'item-1', itemTypeId: 'content' },
          ctx,
        ),
      ).resolves.toEqual([]);

      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
      });
      expect(getExistingJobsForItem).toHaveBeenCalledWith({
        orgId: 'org-1',
        itemId: 'item-1',
        itemTypeId: 'content',
        queueIds: ['q-1', 'q-2'],
      });
    });

    it('searches nothing for a caller with no reviewable queues', async () => {
      const { ctx, getExistingJobsForItem } = makeCtx({
        reviewableQueueIds: [],
        user: {
          id: 'user-1',
          orgId: 'org-1',
          permissions: [],
        },
      });

      await expect(
        Query.getExistingJobsForItem(
          {},
          { itemId: 'item-1', itemTypeId: 'content' },
          ctx,
        ),
      ).resolves.toEqual([]);

      expect(getExistingJobsForItem).toHaveBeenCalledWith({
        orgId: 'org-1',
        itemId: 'item-1',
        itemTypeId: 'content',
        queueIds: [],
      });
    });

    it('throws when there is no authenticated user', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        reviewableQueueIds: [],
        user: null,
      });
      await expect(
        Query.getExistingJobsForItem(
          {},
          { itemId: 'item-1', itemTypeId: 'content' },
          ctx,
        ),
      ).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } });
      expect(getReviewableQueuesForUser).not.toHaveBeenCalled();
    });
  });

  describe('reviewer permissions', () => {
    const job = { queueId: 'q-1', jobId: 'job-1', lockToken: 'lock-1' };
    const decision = {
      ...job,
      reportedItemDecisionComponents: [{ ignore: { _: true } }],
      relatedItemActions: [],
      reportHistory: [],
    };

    it.each([
      ['dequeueManualReviewJob', { queueId: job.queueId }, null],
      [
        'createManualReviewJobComment',
        { input: { jobId: job.jobId, commentText: 'Note' } },
        expect.objectContaining({ comment: { id: 'comment' } }),
      ],
      [
        'deleteManualReviewJobComment',
        { input: { jobId: job.jobId, commentId: 'comment' } },
        true,
      ],
      [
        'submitManualReviewDecision',
        { input: decision },
        expect.objectContaining({ success: true }),
      ],
      ['logSkip', { input: { queueId: job.queueId, jobId: job.jobId } }, true],
      ['releaseJobLock', { input: job }, true],
    ] as const)(
      'requires a reviewer or queue editor permission for %s',
      async (name, args, result) => {
        const call = async (permission: UserPermission) => {
          const { ctx } = makeCtx({
            reviewableQueueIds: [job.queueId],
            user: { id: 'user-1', orgId: 'org-1', permissions: [permission] },
          });
          return Mutation[name]({}, args, ctx);
        };

        await expect(call(UserPermission.VIEW_MRT_DATA)).rejects.toMatchObject({
          extensions: { code: 'FORBIDDEN' },
        });
        await expect(call(UserPermission.VIEW_MRT)).resolves.toEqual(result);
        await expect(call(UserPermission.EDIT_MRT_QUEUES)).resolves.toEqual(
          result,
        );
      },
    );

    it.each([
      ['logSkip', { queueId: job.queueId, jobId: job.jobId }],
      ['releaseJobLock', job],
    ] as const)(
      'denies %s outside the reviewer’s queues',
      async (name, input) => {
        const { ctx } = makeCtx({ reviewableQueueIds: ['q-2'] });

        await expect(Mutation[name]({}, { input }, ctx)).rejects.toMatchObject({
          extensions: { code: 'FORBIDDEN' },
        });
        expect(
          ctx.services.ManualReviewToolService[name],
        ).not.toHaveBeenCalled();
      },
    );
  });

  describe('Mutation.dequeueManualReviewJob', () => {
    it('rejects a dequeue against a queue the caller cannot review', async () => {
      const { ctx, getReviewableQueuesForUser, dequeueNextJob } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        Mutation.dequeueManualReviewJob({}, { queueId: 'q-forbidden' }, ctx),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
        queueIds: ['q-forbidden'],
      });
      expect(dequeueNextJob).not.toHaveBeenCalled();
    });

    it('allows a dequeue against a queue the caller can review', async () => {
      const { ctx, dequeueNextJob } = makeCtx({
        reviewableQueueIds: ['q-1', 'q-2'],
      });
      await expect(
        Mutation.dequeueManualReviewJob({}, { queueId: 'q-2' }, ctx),
      ).resolves.toBeNull();
      expect(dequeueNextJob).toHaveBeenCalledWith({
        orgId: 'org-1',
        queueId: 'q-2',
        userId: 'user-1',
      });
    });

    it('throws when there is no authenticated user', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        reviewableQueueIds: [],
        user: null,
      });
      await expect(
        Mutation.dequeueManualReviewJob({}, { queueId: 'q-1' }, ctx),
      ).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } });
      expect(getReviewableQueuesForUser).not.toHaveBeenCalled();
    });
  });

  describe('Mutation.submitManualReviewDecision', () => {
    it('throws when there is no authenticated user', async () => {
      const { ctx, submitDecision } = makeCtx({
        reviewableQueueIds: [],
        user: null,
      });
      await expect(
        Mutation.submitManualReviewDecision({}, { input: {} }, ctx),
      ).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } });
      expect(submitDecision).not.toHaveBeenCalled();
    });

    it('rejects a decision after queue access is revoked', async () => {
      const { ctx, submitDecision } = makeCtx({
        reviewableQueueIds: [],
      });
      await expect(
        Mutation.submitManualReviewDecision(
          {},
          { input: { queueId: 'q-revoked' } },
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
      expect(submitDecision).not.toHaveBeenCalled();
    });

    it('submits a decision for a queue the caller can review', async () => {
      const { ctx, submitDecision } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        Mutation.submitManualReviewDecision(
          {},
          {
            input: {
              queueId: 'q-1',
              jobId: 'job-1',
              lockToken: 'lock-1',
              reportedItemDecisionComponents: [{ ignore: { _: true } }],
              relatedItemActions: [],
              reportHistory: [],
              decisionReason: null,
            },
          },
          ctx,
        ),
      ).resolves.toEqual({
        __typename: 'SubmitDecisionSuccessResponse',
        success: true,
        warnings: [],
      });
      expect(submitDecision).toHaveBeenCalledWith({
        reportHistory: [],
        queueId: 'q-1',
        jobId: 'job-1',
        lockToken: 'lock-1',
        decisionComponents: [{ type: 'IGNORE' }],
        relatedActions: [],
        reviewerId: 'user-1',
        reviewerEmail: 'user@example.com',
        orgId: 'org-1',
        decisionReason: undefined,
      });
    });

    it('returns an in-band error when the item cannot be escalated to NCMEC', async () => {
      const { ctx, submitDecision } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      submitDecision.mockRejectedValueOnce(
        new CoopError({
          name: 'NcmecEscalationUnavailableError',
          status: 400,
          title: 'This item cannot be enqueued to NCMEC.',
          type: [ErrorType.InvalidUserInput],
          detail: 'Content items must have a creator.',
          shouldErrorSpan: true,
        }),
      );

      await expect(
        Mutation.submitManualReviewDecision(
          {},
          {
            input: {
              queueId: 'q-1',
              jobId: 'job-1',
              lockToken: 'lock-1',
              reportedItemDecisionComponents: [
                {
                  transformJobAndRecreateInQueue: { newJobKind: 'NCMEC' },
                },
              ],
              relatedItemActions: [],
              reportHistory: [],
              decisionReason: null,
            },
          },
          ctx,
        ),
      ).resolves.toMatchObject({
        __typename: 'NcmecEscalationUnavailableError',
        status: 400,
        title: 'This item cannot be enqueued to NCMEC.',
        detail: 'Content items must have a creator.',
      });
    });
  });

  describe('ManualReviewQueue queue-scoped fields authorize their parent', () => {
    const jobsArgs = { ids: null, limit: null };

    it('jobs throws when there is no authenticated user', async () => {
      const { ctx, getAllJobsForQueue } = makeCtx({
        reviewableQueueIds: [],
        user: null,
      });
      await expect(
        ManualReviewQueue.jobs({ orgId: 'org-1', id: 'q-1' }, jobsArgs, ctx),
      ).rejects.toThrow('User required.');
      expect(getAllJobsForQueue).not.toHaveBeenCalled();
    });

    it('jobs returns jobs for a queue the caller can review', async () => {
      const { ctx, getAllJobsForQueue } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.jobs({ orgId: 'org-1', id: 'q-1' }, jobsArgs, ctx),
      ).resolves.toEqual([]);
      expect(getAllJobsForQueue).toHaveBeenCalled();
    });

    it('jobs refuses a queue reachable only through a stale favorite', async () => {
      const { ctx, getAllJobsForQueue } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.jobs(
          { orgId: 'org-1', id: 'q-revoked' },
          jobsArgs,
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getAllJobsForQueue).not.toHaveBeenCalled();
    });

    it('jobs allows a queue manager without a separate VIEW_MRT permission', async () => {
      const { ctx, getAllJobsForQueue } = makeCtx({
        reviewableQueueIds: ['q-1'],
        user: {
          id: 'user-1',
          orgId: 'org-1',
          permissions: [
            UserPermission.EDIT_MRT_QUEUES,
            UserPermission.MANAGE_ROUTING_RULES,
          ],
        },
      });
      await expect(
        ManualReviewQueue.jobs({ orgId: 'org-1', id: 'q-1' }, jobsArgs, ctx),
      ).resolves.toEqual([]);
      expect(getAllJobsForQueue).toHaveBeenCalled();
    });

    it('jobs refuses a queue belonging to another org', async () => {
      const { ctx, getAllJobsForQueue, getReviewableQueuesForUser } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.jobs({ orgId: 'org-2', id: 'q-1' }, jobsArgs, ctx),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getAllJobsForQueue).not.toHaveBeenCalled();
      expect(getReviewableQueuesForUser).not.toHaveBeenCalled();
    });

    it('only reads active counts for reviewable queues in the caller’s org', async () => {
      const { ctx, getInReviewJobCountForExistingQueue } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      for (const queue of [
        { orgId: 'org-1', id: 'q-revoked' },
        { orgId: 'org-2', id: 'q-1' },
      ]) {
        await expect(
          ManualReviewQueue.inReviewJobCount(queue, {}, ctx),
        ).rejects.toThrow('User does not have access to this queue');
      }
      expect(getInReviewJobCountForExistingQueue).not.toHaveBeenCalled();
      await expect(
        ManualReviewQueue.inReviewJobCount(
          { orgId: 'org-1', id: 'q-1' },
          {},
          ctx,
        ),
      ).resolves.toBe(2);
      expect(getInReviewJobCountForExistingQueue).toHaveBeenCalledWith({
        orgId: 'org-1',
        queueId: 'q-1',
      });
    });

    it('pendingJobCount refuses a queue the caller cannot review', async () => {
      const { ctx, getPendingJobCount } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.pendingJobCount(
          { orgId: 'org-1', id: 'q-revoked' },
          {},
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getPendingJobCount).not.toHaveBeenCalled();
    });

    it('oldestJobCreatedAt refuses a queue the caller cannot review', async () => {
      const { ctx, getOldestJobCreatedAt } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.oldestJobCreatedAt(
          { orgId: 'org-1', id: 'q-revoked' },
          {},
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getOldestJobCreatedAt).not.toHaveBeenCalled();
    });

    it('batches queue authorization across concurrent fields', async () => {
      const { ctx, getReviewableQueuesForUser } = makeCtx({
        reviewableQueueIds: ['q-1', 'q-2'],
      });

      await Promise.all([
        ManualReviewQueue.jobs({ orgId: 'org-1', id: 'q-1' }, jobsArgs, ctx),
        ManualReviewQueue.pendingJobCount(
          { orgId: 'org-1', id: 'q-1' },
          {},
          ctx,
        ),
        ManualReviewQueue.oldestJobCreatedAt(
          { orgId: 'org-1', id: 'q-2' },
          {},
          ctx,
        ),
      ]);

      expect(getReviewableQueuesForUser).toHaveBeenCalledTimes(1);
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
        queueIds: ['q-1', 'q-2'],
      });
    });

    it('preserves allowed and denied results within one authorization batch', async () => {
      const {
        ctx,
        getReviewableQueuesForUser,
        getPendingJobCount,
        getOldestJobCreatedAt,
      } = makeCtx({ reviewableQueueIds: ['q-allowed'] });

      const results = await Promise.allSettled([
        ManualReviewQueue.pendingJobCount(
          { orgId: 'org-1', id: 'q-allowed' },
          {},
          ctx,
        ),
        ManualReviewQueue.oldestJobCreatedAt(
          { orgId: 'org-1', id: 'q-denied' },
          {},
          ctx,
        ),
      ]);

      expect(results[0]).toMatchObject({ status: 'fulfilled', value: 3 });
      expect(results[1]).toMatchObject({
        status: 'rejected',
        reason: expect.objectContaining({
          message: 'User does not have access to this queue',
        }),
      });
      expect(getReviewableQueuesForUser).toHaveBeenCalledTimes(1);
      expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
        invoker: {
          userId: 'user-1',
          permissions: [UserPermission.VIEW_MRT],
          orgId: 'org-1',
        },
        queueIds: ['q-allowed', 'q-denied'],
      });
      expect(getPendingJobCount).toHaveBeenCalled();
      expect(getOldestJobCreatedAt).not.toHaveBeenCalled();
    });

    it('explicitlyAssignedReviewers refuses a queue the caller cannot review', async () => {
      const { ctx, getUsersWhoCanSeeQueue, getGraphQLUsersFromIds } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.explicitlyAssignedReviewers(
          { orgId: 'org-1', id: 'q-revoked' },
          {},
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getUsersWhoCanSeeQueue).not.toHaveBeenCalled();
      expect(getGraphQLUsersFromIds).not.toHaveBeenCalled();
    });

    it('explicitlyAssignedReviewers lists reviewers for a queue the caller can review', async () => {
      const {
        ctx,
        getReviewableQueuesForUser,
        getUsersWhoCanSeeQueue,
        getGraphQLUsersFromIds,
      } = makeCtx({ reviewableQueueIds: ['q-1', 'q-2'] });

      getUsersWhoCanSeeQueue.mockResolvedValue([
        { userId: 'user-2' },
        { userId: 'foreign' },
      ]);
      getGraphQLUsersFromIds.mockResolvedValue([
        { id: 'user-2', orgId: 'org-1' },
        { id: 'foreign', orgId: 'org-2' },
      ]);

      await expect(
        ManualReviewQueue.explicitlyAssignedReviewers(
          { orgId: 'org-1', id: 'q-2' },
          {},
          ctx,
        ),
      ).resolves.toEqual([{ id: 'user-2', orgId: 'org-1' }]);
      expect(getReviewableQueuesForUser).toHaveBeenCalledTimes(1);
    });

    it('assignedRoleIds denies an assigned user without VIEW_MRT', async () => {
      const { ctx: baseCtx } = makeCtx({
        reviewableQueueIds: [],
        user: { id: 'user-1', orgId: 'org-1', permissions: [] },
      });
      const ctx = {
        ...baseCtx,
        services: {
          ManualReviewToolService: {
            ...baseCtx.services.ManualReviewToolService,
            getQueueForOrg: async () => ({ id: 'q-1', orgId: 'org-1' }),
            getAssignedRoleIdsForQueue: async () => ['role-1'],
          },
        },
      };

      await expect(
        ManualReviewQueue.assignedRoleIds(
          { orgId: 'org-1', id: 'q-1' },
          {},
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
    });

    it.each([[UserPermission.VIEW_MRT], [UserPermission.EDIT_MRT_QUEUES]])(
      'assignedRoleIds shares authorization with other queue fields for %s',
      async (permission) => {
        const { ctx: baseCtx, getReviewableQueuesForUser } = makeCtx({
          reviewableQueueIds: ['q-1'],
          user: { id: 'user-1', orgId: 'org-1', permissions: [permission] },
        });
        const ctx = {
          ...baseCtx,
          services: {
            ManualReviewToolService: {
              ...baseCtx.services.ManualReviewToolService,
              getQueueForOrg: async () => ({ id: 'q-1', orgId: 'org-1' }),
              getAssignedRoleIdsForQueue: async () => ['role-1'],
            },
          },
        };
        const queue = { orgId: 'org-1', id: 'q-1' };

        await expect(
          Promise.all([
            ManualReviewQueue.assignedRoleIds(queue, {}, ctx),
            ManualReviewQueue.hiddenActionIds(queue, {}, ctx),
          ]),
        ).resolves.toEqual([['role-1'], ['action-1']]);
        expect(getReviewableQueuesForUser).toHaveBeenCalledTimes(1);
        expect(getReviewableQueuesForUser).toHaveBeenCalledWith({
          invoker: {
            userId: 'user-1',
            orgId: 'org-1',
            permissions: [permission],
          },
          queueIds: ['q-1'],
        });
      },
    );

    it('hiddenActionIds refuses a queue the caller cannot review', async () => {
      const { ctx, getHiddenActionsForQueue } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.hiddenActionIds(
          { orgId: 'org-1', id: 'q-revoked' },
          {},
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getHiddenActionsForQueue).not.toHaveBeenCalled();
    });

    it('hiddenActionIds returns actions for a queue the caller can review', async () => {
      const { ctx, getHiddenActionsForQueue } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.hiddenActionIds(
          { orgId: 'org-1', id: 'q-1' },
          {},
          ctx,
        ),
      ).resolves.toEqual(['action-1']);
      expect(getHiddenActionsForQueue).toHaveBeenCalledWith({
        orgId: 'org-1',
        queueId: 'q-1',
      });
    });

    it('clearReportsTriggerActionIds refuses a queue the caller cannot review', async () => {
      const { ctx, getClearReportsTriggerActionsForQueue } = makeCtx({
        reviewableQueueIds: ['q-1'],
      });
      await expect(
        ManualReviewQueue.clearReportsTriggerActionIds(
          { orgId: 'org-1', id: 'q-revoked' },
          {},
          ctx,
        ),
      ).rejects.toThrow('User does not have access to this queue');
      expect(getClearReportsTriggerActionsForQueue).not.toHaveBeenCalled();
    });

    it('clearReportsTriggerActionIds returns actions for a queue the caller can review', async () => {
      const {
        ctx,
        getReviewableQueuesForUser,
        getClearReportsTriggerActionsForQueue,
      } = makeCtx({ reviewableQueueIds: ['q-1'] });

      getClearReportsTriggerActionsForQueue.mockResolvedValue(['trigger-1']);

      await expect(
        ManualReviewQueue.clearReportsTriggerActionIds(
          { orgId: 'org-1', id: 'q-1' },
          {},
          ctx,
        ),
      ).resolves.toEqual(['trigger-1']);
      expect(getReviewableQueuesForUser).toHaveBeenCalledTimes(1);
    });
  });
});
