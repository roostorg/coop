import { uid } from 'uid';
import { v1 as uuidv1 } from 'uuid';
import { vi } from 'vitest';

import createMrtQueue from '../../../test/fixtureHelpers/createMrtQueue.js';
import createOrg from '../../../test/fixtureHelpers/createOrg.js';
import createUser from '../../../test/fixtureHelpers/createUser.js';
import makeDummyMrtJobPayload from '../../../test/fixtureHelpers/makeDummyMrtJobPayload.js';
import { makeTransactionalTestWithFixture } from '../../../test/harness/transactionalTest.js';
import { UserPermission } from '../../userManagementService/index.js';
import { type JobId } from '../manualReviewToolService.js';
import { jobIdToGuid, parseExternalId } from './QueueOperations.js';

const LOCK_DURATION_MS = 600_000;

describe('resuming a review', () => {
  const testWithQueue = makeTransactionalTestWithFixture(async ({ deps }) => {
    const mrtService = deps.ManualReviewToolService;
    const queueOps = mrtService['queueOps'];
    const redis = deps.IORedis;
    const { org } = await createOrg(
      {
        KyselyPg: deps.KyselyPg,
        ModerationConfigService: deps.ModerationConfigService,
        ApiKeyService: deps.ApiKeyService,
      },
      uid(),
    );
    const { user } = await createUser(deps.KyselyPg, org.id);
    const { queue } = await createMrtQueue({
      orgId: org.id,
      mrtService,
      userId: user.id,
    });
    const orgId = org.id;

    return {
      mrtService,
      queueOps,
      user,
      owner: { orgId, queueId: queue.id, userId: user.id },
      async enqueue() {
        return queueOps.addJob({
          jobPayload: makeDummyMrtJobPayload(),
          orgId,
          queueId: queue.id,
          enqueueSourceInfo: { kind: 'REPORT' },
        });
      },
      async lockKey(queueId: string, jobId: JobId) {
        const bullQueue = await queueOps['bullQueues'].get({ orgId, queueId });
        const { bullId } = parseExternalId(jobId);
        return `${bullQueue.qualifiedName}:${bullId}:lock`;
      },
      // Leaves the pointer about to expire, as it is near the end of the first
      // lock window.
      async expirePointerSoon(queueId: string) {
        const key = `{${orgId}}:mrt-resume:${queueId}:${user.id}`;
        expect(await redis.pexpire(key, 1_000)).toBe(1);
        return key;
      },
      async cleanup() {
        await mrtService.obliterateAllQueuesForOrg(orgId);
      },
    };
  });

  testWithQueue(
    'keeps a job resumable after its lock is extended',
    async ({ deps, mrtService, owner, enqueue, expirePointerSoon }) => {
      await enqueue();
      const claim = await mrtService.dequeueNextJob(owner);
      if (!claim) throw new Error('expected a claim');
      const pointer = await expirePointerSoon(owner.queueId);

      await mrtService.resolveContentForReview({
        queueId: owner.queueId,
        reviewerId: owner.userId,
        reviewerOrgId: owner.orgId,
        lockToken: claim.lockToken,
        isAppealsQueue: false,
        job: claim.job,
      });

      expect(await deps.IORedis.pttl(pointer)).toBeGreaterThan(
        LOCK_DURATION_MS - 30_000,
      );
      const resumed = await mrtService.dequeueNextJob({
        ...owner,
        resume: true,
      });
      expect(resumed?.job.id).toBe(claim.job.id);
    },
  );

  testWithQueue(
    'keeps an appeal resumable after its lock is extended',
    async ({ deps, mrtService, queueOps, owner, expirePointerSoon }) => {
      const { orgId, userId } = owner;
      const { id: queueId } = await mrtService.createManualReviewQueue({
        name: `appeals-${uid()}`,
        description: null,
        userIds: [userId],
        roleIds: [],
        hiddenActionIds: [],
        isAppealsQueue: true,
        invokedBy: {
          userId,
          permissions: [UserPermission.EDIT_MRT_QUEUES],
          orgId,
        },
      });
      const { item } = makeDummyMrtJobPayload().payload;
      const appeal = await queueOps.addAppealJob({
        orgId,
        queueId,
        jobPayload: {
          policyIds: [],
          payload: { kind: 'APPEAL', item, appealId: uuidv1() },
        },
        enqueueSourceInfo: { kind: 'APPEAL' },
      });
      const claim = await mrtService.dequeueNextJob({ orgId, queueId, userId });
      expect(claim?.job.id).toBe(appeal.id);
      const pointer = await expirePointerSoon(queueId);

      await mrtService.resolveContentForReview({
        queueId,
        reviewerId: userId,
        reviewerOrgId: orgId,
        lockToken: userId,
        isAppealsQueue: true,
        job: appeal,
      });

      expect(await deps.IORedis.pttl(pointer)).toBeGreaterThan(
        LOCK_DURATION_MS - 30_000,
      );
      const resumed = await mrtService.dequeueNextJob({
        orgId,
        queueId,
        userId,
        resume: true,
      });
      expect(resumed?.job.id).toBe(appeal.id);
    },
  );

  testWithQueue(
    'keeps a job resumable after it is resumed',
    async ({ deps, mrtService, owner, enqueue, expirePointerSoon }) => {
      await enqueue();
      await mrtService.dequeueNextJob(owner);
      const pointer = await expirePointerSoon(owner.queueId);

      await mrtService.dequeueNextJob({ ...owner, resume: true });

      expect(await deps.IORedis.pttl(pointer)).toBeGreaterThan(
        LOCK_DURATION_MS - 30_000,
      );
    },
  );

  testWithQueue(
    'restores a missing pointer when the lock is extended',
    async ({ deps, mrtService, owner, enqueue, expirePointerSoon }) => {
      await enqueue();
      const claim = await mrtService.dequeueNextJob(owner);
      if (!claim) throw new Error('expected a claim');
      await deps.IORedis.del(await expirePointerSoon(owner.queueId));
      expect(await mrtService.hasResumableJob(owner)).toBe(false);

      await mrtService.resolveContentForReview({
        queueId: owner.queueId,
        reviewerId: owner.userId,
        reviewerOrgId: owner.orgId,
        lockToken: claim.lockToken,
        isAppealsQueue: false,
        job: claim.job,
      });

      expect(await mrtService.hasResumableJob(owner)).toBe(true);
    },
  );

  testWithQueue(
    'resumes the latest claim when an older lock is extended',
    async ({ mrtService, queueOps, owner, enqueue }) => {
      const older = await enqueue();
      const latest = await enqueue();
      await mrtService.dequeueNextJob(owner);
      await mrtService.dequeueNextJob(owner);

      expect(
        await queueOps.extendJobLock({
          orgId: owner.orgId,
          queueId: owner.queueId,
          jobId: older.id,
          lockToken: owner.userId,
          isAppealsQueue: false,
        }),
      ).toBe(true);

      const resumed = await mrtService.dequeueNextJob({
        ...owner,
        resume: true,
      });
      expect(resumed?.job.id).toBe(latest.id);
    },
  );

  testWithQueue(
    'checks availability without renewing the lock',
    async ({ deps, mrtService, owner, enqueue, lockKey }) => {
      const job = await enqueue();
      await mrtService.dequeueNextJob(owner);
      const key = await lockKey(owner.queueId, job.id);
      expect(await deps.IORedis.pexpire(key, 60_000)).toBe(1);

      expect(await mrtService.hasResumableJob(owner)).toBe(true);
      expect(await deps.IORedis.pttl(key)).toBeLessThanOrEqual(60_000);
    },
  );

  testWithQueue(
    'does not resume a job whose lock expired',
    async ({ deps, mrtService, queueOps, owner, enqueue, lockKey }) => {
      const job = await enqueue();
      await mrtService.dequeueNextJob(owner);
      expect(await deps.IORedis.del(await lockKey(owner.queueId, job.id))).toBe(
        1,
      );

      expect(await mrtService.hasResumableJob(owner)).toBe(false);
      expect(await queueOps.resumeReview(owner)).toBeNull();
    },
  );

  testWithQueue(
    'does not record another claim',
    async ({ deps, mrtService, owner, enqueue }) => {
      const job = await enqueue();
      await mrtService.dequeueNextJob(owner);
      const resumed = await mrtService.dequeueNextJob({
        ...owner,
        resume: true,
      });
      expect(resumed?.job.id).toBe(job.id);

      const claims = await deps.KyselyPg.selectFrom(
        'manual_review_tool.job_claims',
      )
        .select('job_id')
        .where('org_id', '=', owner.orgId)
        .execute();
      expect(claims).toEqual([{ job_id: job.id }]);
    },
  );

  testWithQueue(
    'moves on from a skipped job even if releasing it failed',
    async ({ mrtService, queueOps, owner, enqueue }) => {
      const skipped = await enqueue();
      const next = await enqueue();
      await mrtService.dequeueNextJob(owner);
      const release = vi
        .spyOn(queueOps, 'releaseJobLock')
        .mockResolvedValueOnce(undefined);
      await mrtService.logSkip({ ...owner, jobId: skipped.id });
      expect(release).toHaveBeenCalledOnce();
      release.mockRestore();

      expect(await mrtService.hasResumableJob(owner)).toBe(false);
      const claim = await mrtService.dequeueNextJob({ ...owner, resume: true });
      expect(claim?.job.id).toBe(next.id);
    },
  );

  for (const cleanupFails of [false, true]) {
    testWithQueue(
      `moves on from a decided job${cleanupFails ? ' that cannot be removed' : ''}`,
      async ({ deps, mrtService, queueOps, owner, enqueue }) => {
        const decided = await enqueue();
        const next = await enqueue();
        await mrtService.dequeueNextJob(owner);
        await deps.KyselyPg.insertInto(
          'manual_review_tool.manual_review_decisions',
        )
          .values({
            id: jobIdToGuid(decided.id),
            job_payload: decided,
            queue_id: owner.queueId,
            reviewer_id: owner.userId,
            org_id: owner.orgId,
            decision_components: [],
            related_actions: [],
            enqueue_source_info: null,
            item_created_at: null,
            decision_reason: null,
          })
          .execute();
        expect(await mrtService.hasResumableJob(owner)).toBe(false);
        if (cleanupFails) {
          vi.spyOn(queueOps, 'removeJob').mockRejectedValueOnce(
            new Error('Failed to remove job'),
          );
        }

        const claim = await mrtService.dequeueNextJob({
          ...owner,
          resume: true,
        });

        expect(claim?.job.id).toBe(next.id);
        expect(
          await queueOps.getJobs({
            orgId: owner.orgId,
            queueId: owner.queueId,
            jobIds: [decided.id],
          }),
        ).toHaveLength(cleanupFails ? 1 : 0);
      },
    );
  }
});
