import fc from 'fast-check';
import { uid } from 'uid';
import { v1 as uuidv1 } from 'uuid';
import { vi } from 'vitest';

import { type Dependencies } from '../../../iocContainer/index.js';
import createActions from '../../../test/fixtureHelpers/createActions.js';
import createContentItemTypes from '../../../test/fixtureHelpers/createContentItemTypes.js';
import createMrtQueue from '../../../test/fixtureHelpers/createMrtQueue.js';
import createOrg from '../../../test/fixtureHelpers/createOrg.js';
import createUser from '../../../test/fixtureHelpers/createUser.js';
import makeDummyMrtJobPayload from '../../../test/fixtureHelpers/makeDummyMrtJobPayload.js';
import { makeTransactionalTestWithFixture } from '../../../test/harness/transactionalTest.js';
import { jsonStringify } from '../../../utils/encoding.js';
import { CoopError } from '../../../utils/errors.js';
import KeyedResourceRegistry from '../../../utils/keyedResourceRegistry.js';
import { UserPermission, UserRole } from '../../userManagementService/index.js';
import QueueOperations, {
  bullJobIdtoExternalJobId,
  getOrCreateBullQueue,
  itemIdToBullJobId,
  parseExternalId,
} from './QueueOperations.js';

describe('QueueOperations', () => {
  it('External ID functions should be inverses of one another', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        (itemTypeId, itemId, guid) => {
          const bullId = itemIdToBullJobId({ typeId: itemTypeId, id: itemId });
          const externalId = bullJobIdtoExternalJobId(bullId, guid);
          const inverse = parseExternalId(externalId);
          expect(inverse).toEqual({ bullId, guid });
        },
      ),
    );
  });

  const testWithQueueAndActions = () =>
    makeTransactionalTestWithFixture(async ({ deps }) => {
      const { org } = await createOrg(
        {
          KyselyPg: deps.KyselyPg,
          ModerationConfigService: deps.ModerationConfigService,
          ApiKeyService: deps.ApiKeyService,
        },
        uid(),
      );

      const { user } = await createUser(deps.KyselyPg, org.id);
      const { itemTypes } = await createContentItemTypes({
        moderationConfigService: deps.ModerationConfigService,
        orgId: org.id,
        extra: {
          fields: [
            {
              name: 'someField',
              type: 'NUMBER',
              required: false,
              container: null,
            },
          ],
        },
      });

      const { actions } = await createActions({
        actionAPI: deps.ActionAPIDataSource,
        itemTypeIds: itemTypes.map((it) => it.id),
        orgId: org.id,
        numActions: 3,
      });

      const { queue } = await createMrtQueue({
        orgId: org.id,
        mrtService: deps.ManualReviewToolService,
        userId: user.id,
      });

      return {
        org,
        user,
        actions,
        queue,
        kyselyPg: deps.KyselyPg,
        mrtService: deps.ManualReviewToolService,
        // Bull queues live in Redis, which the transaction rollback can't
        // reach. Obliterate everything this org created — including queues a
        // test made directly — while the rows still exist to enumerate them.
        async cleanup() {
          await deps.ManualReviewToolService.obliterateAllQueuesForOrg(org.id);
        },
      };
    });

  testWithQueueAndActions()(
    'Queues should default to having no actions hidden',
    async ({ org, queue, mrtService }) => {
      const hiddenActions = await mrtService.getHiddenActionsForQueue({
        orgId: org.id,
        queueId: queue.id,
      });
      expect(hiddenActions.length).toEqual(0);
    },
  );
  testWithQueueAndActions()(
    'Test hiding an action',
    async ({ org, queue, mrtService, actions }) => {
      const actionToHide = actions[Math.floor(Math.random() * actions.length)];
      await mrtService.updateHiddenActionsForQueue({
        queueId: queue.id,
        orgId: org.id,
        actionIdsToHide: [actionToHide.id],
        actionIdsToUnhide: [],
      });

      const hiddenActions = await mrtService.getHiddenActionsForQueue({
        orgId: org.id,
        queueId: queue.id,
      });

      expect(hiddenActions.length).toEqual(1);
      expect(hiddenActions[0]).toEqual(actionToHide.id);
    },
  );
  testWithQueueAndActions()(
    'Test unhiding an action',
    async ({ org, queue, mrtService, actions }) => {
      await mrtService.updateHiddenActionsForQueue({
        queueId: queue.id,
        orgId: org.id,
        actionIdsToHide: actions.map((it) => it.id),
        actionIdsToUnhide: [],
      });

      const actionToUnhide =
        actions[Math.floor(Math.random() * actions.length)];
      await mrtService.updateHiddenActionsForQueue({
        queueId: queue.id,
        orgId: org.id,
        actionIdsToHide: [],
        actionIdsToUnhide: [actionToUnhide.id],
      });

      const hiddenActions = await mrtService.getHiddenActionsForQueue({
        orgId: org.id,
        queueId: queue.id,
      });

      expect(hiddenActions.length).toEqual(actions.length - 1);
      expect(hiddenActions).not.toContain(actionToUnhide.id);
    },
  );
  testWithQueueAndActions()(
    'Test hiding some actions and unhiding some others',
    async ({ org, queue, mrtService, actions }) => {
      const actionsToHide = actions.slice(0, 2);
      const actionsToToggle = actions.slice(2, 3);

      // First hide the actions we're going to unhide later
      await mrtService.updateHiddenActionsForQueue({
        queueId: queue.id,
        orgId: org.id,
        actionIdsToHide: actionsToToggle.map((it) => it.id),
        actionIdsToUnhide: [],
      });
      const initiallyHiddenActions = await mrtService.getHiddenActionsForQueue({
        orgId: org.id,
        queueId: queue.id,
      });
      expect(initiallyHiddenActions.length).toEqual(1);
      expect(initiallyHiddenActions[0]).toEqual(actionsToToggle[0].id);

      // Then unhide the currently hidden actions while hiding others
      await mrtService.updateHiddenActionsForQueue({
        queueId: queue.id,
        orgId: org.id,
        actionIdsToHide: actionsToHide.map((it) => it.id),
        actionIdsToUnhide: actionsToToggle.map((it) => it.id),
      });

      const hiddenActions = await mrtService.getHiddenActionsForQueue({
        orgId: org.id,
        queueId: queue.id,
      });

      expect(hiddenActions.length).toEqual(2);
      expect(
        hiddenActions.every((it) =>
          actionsToHide.map((it) => it.id).includes(it),
        ),
      ).toEqual(true);
      expect(
        hiddenActions.some((it) =>
          actionsToToggle.map((it) => it.id).includes(it),
        ),
      ).toEqual(false);
    },
  );

  // These operations previously bypassed queue permissions, allowing any
  // authenticated user to read and dequeue jobs from every queue in the org.
  testWithQueueAndActions()(
    'getReviewableQueuesForUser excludes a queue the user is not a member of',
    async ({ org, queue, mrtService, deps }) => {
      const { user: outsider } = await createUser(deps.KyselyPg, org.id);
      const reviewable = await mrtService.getReviewableQueuesForUser({
        invoker: {
          userId: outsider.id,
          permissions: [UserPermission.VIEW_MRT],
          orgId: org.id,
        },
      });
      expect(reviewable.map((q) => q.id)).not.toContain(queue.id);
    },
  );

  testWithQueueAndActions()(
    'getReviewableQueuesForUser includes a queue the user is a member of',
    async ({ org, queue, user, mrtService }) => {
      const reviewable = await mrtService.getReviewableQueuesForUser({
        invoker: {
          userId: user.id,
          permissions: [UserPermission.VIEW_MRT],
          orgId: org.id,
        },
      });
      expect(reviewable.map((q) => q.id)).toContain(queue.id);
    },
  );

  testWithQueueAndActions()(
    'getReviewableQueuesForUser returns nothing for a user without VIEW_MRT, even for a queue they are a member of',
    async ({ org, user, mrtService }) => {
      const reviewable = await mrtService.getReviewableQueuesForUser({
        invoker: { userId: user.id, permissions: [], orgId: org.id },
      });
      expect(reviewable).toEqual([]);
    },
  );

  testWithQueueAndActions()(
    'getReviewableQueuesForUser lets EDIT_MRT_QUEUES holders view every queue',
    async ({ org, queue, mrtService, deps }) => {
      const { user: outsider } = await createUser(deps.KyselyPg, org.id);
      const reviewable = await mrtService.getReviewableQueuesForUser({
        invoker: {
          userId: outsider.id,
          permissions: [UserPermission.EDIT_MRT_QUEUES],
          orgId: org.id,
        },
      });
      expect(reviewable.map((q) => q.id)).toContain(queue.id);
    },
  );

  testWithQueueAndActions()(
    'getReviewableQueuesForUser filters requested queue IDs by reviewer access',
    async ({ org, queue, user, mrtService, deps }) => {
      const { user: outsider } = await createUser(deps.KyselyPg, org.id);
      await expect(
        mrtService.getReviewableQueuesForUser({
          invoker: {
            userId: outsider.id,
            permissions: [UserPermission.VIEW_MRT],
            orgId: org.id,
          },
          queueIds: [queue.id],
        }),
      ).resolves.toEqual([]);
      await expect(
        mrtService.getReviewableQueuesForUser({
          invoker: {
            userId: user.id,
            permissions: [UserPermission.VIEW_MRT],
            orgId: org.id,
          },
          queueIds: [queue.id],
        }),
      ).resolves.toEqual([expect.objectContaining({ id: queue.id })]);
    },
  );

  testWithQueueAndActions()(
    'getReviewableQueuesForUser lets a queue manager filter without membership',
    async ({ org, queue, mrtService, deps }) => {
      const { user: outsider } = await createUser(deps.KyselyPg, org.id);
      await expect(
        mrtService.getReviewableQueuesForUser({
          invoker: {
            userId: outsider.id,
            permissions: [UserPermission.EDIT_MRT_QUEUES],
            orgId: org.id,
          },
          queueIds: [queue.id],
        }),
      ).resolves.toEqual([expect.objectContaining({ id: queue.id })]);
    },
  );

  testWithQueueAndActions()(
    'getExistingJobsForItem is scoped to the given queue IDs',
    async ({ org, queue, user, mrtService, kyselyPg }) => {
      const jobPayload = makeDummyMrtJobPayload();
      await mrtService['queueOps']['addJob']({
        orgId: org.id,
        queueId: queue.id,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload,
      });
      const itemId = jobPayload.payload.item.itemId;
      const itemTypeId = jobPayload.payload.item.itemTypeIdentifier.id;
      await kyselyPg
        .insertInto('manual_review_tool.job_creations')
        .values({
          id: bullJobIdtoExternalJobId(
            itemIdToBullJobId({ id: itemId, typeId: itemTypeId }),
          ),
          org_id: org.id,
          item_id: itemId,
          item_type_id: itemTypeId,
          queue_id: queue.id,
          created_at: new Date(),
          enqueue_source_info: {},
        })
        .execute();

      const inQueue = await mrtService.getExistingJobsForItem({
        orgId: org.id,
        itemId,
        itemTypeId,
        queueIds: [queue.id],
      });
      expect(inQueue.map((it) => it.queueId)).toEqual([queue.id]);

      const { queue: otherQueue } = await createMrtQueue({
        orgId: org.id,
        mrtService,
        userId: user.id,
        name: `other-queue-${uid()}`,
      });
      const otherQueueOnly = await mrtService.getExistingJobsForItem({
        orgId: org.id,
        itemId,
        itemTypeId,
        queueIds: [otherQueue.id],
      });
      expect(otherQueueOnly).toEqual([]);

      const noQueues = await mrtService.getExistingJobsForItem({
        orgId: org.id,
        itemId,
        itemTypeId,
        queueIds: [],
      });
      expect(noQueues).toEqual([]);
    },
  );

  // Regression: `deleteAllJobsFromQueue` is irreversible and used to accept
  // EDIT_MRT_QUEUES (held by moderator managers) -- that gap accidentally
  // cleared a production queue. It now requires MANAGE_ORG.
  testWithQueueAndActions()(
    'deleteAllJobsFromQueue rejects EDIT_MRT_QUEUES without MANAGE_ORG',
    async ({ org, queue, mrtService }) => {
      await expect(
        mrtService.deleteAllJobsFromQueue({
          orgId: org.id,
          queueId: queue.id,
          userPermissions: [UserPermission.EDIT_MRT_QUEUES],
        }),
      ).rejects.toMatchObject({ name: 'DeleteAllJobsUnauthorizedError' });
    },
  );

  testWithQueueAndActions()(
    'claiming a job moves it from pending to in review',
    async ({ org, queue, user, mrtService }) => {
      const key = { orgId: org.id, queueId: queue.id };
      await mrtService['queueOps']['addJob']({
        ...key,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload: makeDummyMrtJobPayload(),
      });
      expect(await mrtService.getPendingJobCount(key)).toBe(1);
      expect(await mrtService.getInReviewJobCountForExistingQueue(key)).toBe(0);
      await mrtService.dequeueNextJob({ ...key, userId: user.id });
      expect(await mrtService.getPendingJobCount(key)).toBe(0);
      expect(await mrtService.getInReviewJobCountForExistingQueue(key)).toBe(1);
    },
  );

  testWithQueueAndActions()(
    'counting jobs in review creates a missing Worker only when there are some',
    async ({ org, queue, user, mrtService }) => {
      const key = { orgId: org.id, queueId: queue.id };
      const workers = mrtService['queueOps']['bullWorkers'];
      await mrtService['queueOps']['addJob']({
        ...key,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload: makeDummyMrtJobPayload(),
      });

      const initialSize = workers.size;
      expect(await mrtService.getInReviewJobCountForExistingQueue(key)).toBe(0);
      expect(workers.size).toBe(initialSize);

      await mrtService.dequeueNextJob({ ...key, userId: user.id });
      // A restarted server has jobs in review in Redis but no Worker.
      await workers.remove(key);
      expect(workers.size).toBe(initialSize);

      expect(await mrtService.getInReviewJobCountForExistingQueue(key)).toBe(1);
      expect(workers.size).toBe(initialSize + 1);
    },
  );

  // Regression for #1789: after a restart the service has no Workers, and counting
  // the jobs in review must create one, or the stalled-job checker never runs.
  testWithQueueAndActions()(
    'a restarted process creates the Worker for a queue with jobs in review',
    async ({ org, queue, user, mrtService }) => {
      const key = { orgId: org.id, queueId: queue.id };
      await mrtService['queueOps']['addJob']({
        ...key,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload: makeDummyMrtJobPayload(),
      });
      await mrtService.dequeueNextJob({ ...key, userId: user.id });

      // A fresh QueueOperations on the same database and Redis, as a restarted process has.
      const previous = mrtService['queueOps'];
      const restarted = new QueueOperations(
        previous['pgQuery'],
        previous['pgQueryReadReplica'],
        previous['moderationConfigService'],
        previous['redis'],
        previous['tracer'],
        previous['meter'],
      );
      const restartedWorkers = restarted['bullWorkers'];
      expect(restartedWorkers.size).toBe(0);

      try {
        expect(await restarted.getInReviewJobCountForExistingQueue(key)).toBe(
          1,
        );
        expect(restartedWorkers.size).toBe(1);

        // Counting again reuses the Worker.
        expect(await restarted.getInReviewJobCountForExistingQueue(key)).toBe(
          1,
        );
        expect(restartedWorkers.size).toBe(1);
      } finally {
        await restarted.close();
      }
    },
  );

  testWithQueueAndActions()(
    'a restarted process returns abandoned jobs to pending',
    async ({ org, queue, user, mrtService }) => {
      const key = { orgId: org.id, queueId: queue.id };
      const previous = mrtService['queueOps'];
      await previous['addJob']({
        ...key,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload: makeDummyMrtJobPayload(),
      });
      await mrtService.dequeueNextJob({ ...key, userId: user.id });
      await previous['bullWorkers'].remove(key);

      // Expire the lock, and mark the job as already seen by one stalled check
      // so the next check recovers it without waiting out the interval.
      const bullQueue = await previous['bullQueues'].get(key);
      const [job] = await bullQueue.getActive();
      const redis = previous['redis'];
      await redis.del(`${bullQueue.toKey(job.id!)}:lock`);
      await redis.del(bullQueue.toKey('stalled-check'));
      await redis.sadd(bullQueue.toKey('stalled'), job.id!);

      // A fresh QueueOperations on the same database and Redis, as a restarted process has.
      const restarted = new QueueOperations(
        previous['pgQuery'],
        previous['pgQueryReadReplica'],
        previous['moderationConfigService'],
        redis,
        previous['tracer'],
        previous['meter'],
      );
      try {
        expect(await restarted.getInReviewJobCountForExistingQueue(key)).toBe(
          1,
        );
        await vi.waitFor(async () => {
          expect(await restarted.getPendingJobCount(key)).toBe(1);
        });
      } finally {
        await restarted.close();
      }
    },
  );

  // Regression: this used to read the queue with getJobs([state], 0, 0),
  // which defaults to descending order and returns the *newest* job — the
  // dashboard's "Oldest Task Age" column showed the newest task's age.
  testWithQueueAndActions()(
    'getOldestJobCreatedAt returns the oldest waiting job, not the newest',
    async ({ org, queue, mrtService }) => {
      const olderCreatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const newerCreatedAt = new Date(Date.now() - 60 * 1000);

      // Enqueue the older job first: BullMQ pushes new jobs onto the head of
      // the wait list, so a descending read returns the most recently added
      // job and this test fails without the oldest-first fix.
      await mrtService['queueOps']['addJob']({
        orgId: org.id,
        queueId: queue.id,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload: makeDummyMrtJobPayload({ createdAt: olderCreatedAt }),
      });
      await mrtService['queueOps']['addJob']({
        orgId: org.id,
        queueId: queue.id,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload: makeDummyMrtJobPayload({ createdAt: newerCreatedAt }),
      });

      const oldest = await mrtService.getOldestJobCreatedAt({
        orgId: org.id,
        queueId: queue.id,
        isAppealsQueue: false,
      });

      expect(oldest).not.toBeNull();
      // BullMQ round-trips job data through JSON, so createdAt may come back
      // as an ISO string; compare by timestamp.
      expect(new Date(oldest!).getTime()).toEqual(olderCreatedAt.getTime());
    },
  );

  testWithQueueAndActions()(
    'deleteAllJobsFromQueue accepts MANAGE_ORG',
    async ({ org, queue, mrtService }) => {
      await expect(
        mrtService.deleteAllJobsFromQueue({
          orgId: org.id,
          queueId: queue.id,
          userPermissions: [UserPermission.MANAGE_ORG],
        }),
      ).resolves.toBeUndefined();
    },
  );
  const testWithTwoOrgs = () =>
    makeTransactionalTestWithFixture(async ({ deps }) => {
      const buildOrg = async () => {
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
          mrtService: deps.ManualReviewToolService,
          userId: user.id,
        });
        return { org, user, queue };
      };

      const attacker = await buildOrg();
      const victim = await buildOrg();

      return {
        attacker,
        victim,
        mrtService: deps.ManualReviewToolService,
        // Bull queues live in Redis, which the transaction rollback can't
        // reach. Obliterate everything this org created — including queues a
        // test made directly — while the rows still exist to enumerate them.
        async cleanup() {
          await Promise.all([
            deps.ManualReviewToolService.obliterateAllQueuesForOrg(
              attacker.org.id,
            ),
            deps.ManualReviewToolService.obliterateAllQueuesForOrg(
              victim.org.id,
            ),
          ]);
        },
      };
    });

  testWithTwoOrgs()(
    'grants and revokes queue access only for users and queues in the caller’s org',
    async ({ attacker, victim, mrtService, deps }) => {
      const { user: attackerMember } = await createUser(
        deps.KyselyPg,
        attacker.org.id,
      );
      const { user: victimMember } = await createUser(
        deps.KyselyPg,
        victim.org.id,
      );
      const tenants = [
        { org: attacker.org, userIds: [attacker.user.id, attackerMember.id] },
        { org: victim.org, userIds: [victim.user.id, victimMember.id] },
      ];
      const { queue: secondAttackerQueue } = await createMrtQueue({
        orgId: attacker.org.id,
        userId: attacker.user.id,
        mrtService,
        name: 'second-queue',
      });
      const { queue: secondVictimQueue } = await createMrtQueue({
        orgId: victim.org.id,
        userId: victim.user.id,
        mrtService,
        name: 'second-queue',
      });
      const queues = [
        attacker.queue,
        victim.queue,
        secondAttackerQueue,
        secondVictimQueue,
      ];
      const allQueueIds = queues.map((queue) => queue.id);
      const missingQueueId = uuidv1();
      const missingUserId = uid();
      const arbitraryOperation = fc.record({
        action: fc.constantFrom('grant', 'revoke'),
        orgId: fc.constantFrom(attacker.org.id, victim.org.id),
        userId: fc.constantFrom(
          ...tenants.flatMap((tenant) => tenant.userIds),
          missingUserId,
        ),
        queueIds: fc.array(fc.constantFrom(...allQueueIds, missingQueueId), {
          minLength: 1,
        }),
      });
      const localOperation = fc
        .constantFrom(...tenants)
        .chain(({ org, userIds }) =>
          fc.record({
            action: fc.constantFrom('grant', 'revoke'),
            orgId: fc.constant(org.id),
            userId: fc.constantFrom(...userIds),
            queueIds: fc.array(
              fc.constantFrom(
                ...queues
                  .filter((queue) => queue.orgId === org.id)
                  .map((queue) => queue.id),
              ),
              { minLength: 1 },
            ),
          }),
        );
      const operation = fc.oneof(arbitraryOperation, localOperation);
      const attackerUser = { orgId: attacker.org.id, userId: attacker.user.id };
      const victimUser = { orgId: victim.org.id, userId: victim.user.id };

      await fc.assert(
        fc.asyncProperty(
          fc.array(operation, { minLength: 1 }),
          async (operations) => {
            // The outer fixture rolls back per test, not per generated case.
            await deps.KyselyPg.deleteFrom(
              'manual_review_tool.users_and_accessible_queues',
            )
              .where('queue_id', 'in', allQueueIds)
              .execute();
            let expected: string[] = [];

            for (const op of operations) {
              const { action, orgId, userId, queueIds } = op;
              const tenant = tenants.find((tenant) => tenant.org.id === orgId);
              const permitted =
                tenant?.userIds.includes(userId) &&
                queueIds.every((queueId) =>
                  queues.some(
                    (queue) => queue.id === queueId && queue.orgId === orgId,
                  ),
                );
              const input = { orgId, userId, queueIds };
              const result =
                action === 'grant'
                  ? mrtService.addAccessibleQueuesForUser(input)
                  : mrtService.removeAccessibleQueuesForUser(input);

              if (permitted) {
                await result;
                const edges = queueIds.map((id) => `${userId}:${id}`);
                expected =
                  action === 'grant'
                    ? [...new Set([...expected, ...edges])]
                    : expected.filter((edge) => !edges.includes(edge));
              } else {
                await expect(result).rejects.toMatchObject({
                  name: 'AccessibleQueueNotInOrgError',
                });
              }

              const stored = await deps.KyselyPg.selectFrom(
                'manual_review_tool.users_and_accessible_queues',
              )
                .select(['user_id', 'queue_id'])
                .where('queue_id', 'in', allQueueIds)
                .execute();
              expect(
                new Set(stored.map((row) => `${row.user_id}:${row.queue_id}`)),
              ).toEqual(new Set(expected));
            }
          },
        ),
        {
          numRuns: 30,
          examples: [
            [
              [
                {
                  ...victimUser,
                  action: 'grant',
                  queueIds: [victim.queue.id, secondVictimQueue.id],
                },
                {
                  ...attackerUser,
                  action: 'grant',
                  queueIds: [attacker.queue.id, victim.queue.id],
                },
                {
                  ...attackerUser,
                  action: 'grant',
                  queueIds: [
                    attacker.queue.id,
                    secondAttackerQueue.id,
                    attacker.queue.id,
                  ],
                },
                {
                  ...attackerUser,
                  action: 'revoke',
                  queueIds: [attacker.queue.id, victim.queue.id],
                },
                {
                  action: 'revoke',
                  orgId: attacker.org.id,
                  userId: victim.user.id,
                  queueIds: [victim.queue.id],
                },
                {
                  action: 'grant',
                  orgId: attacker.org.id,
                  userId: victim.user.id,
                  queueIds: [attacker.queue.id],
                },
                {
                  ...attackerUser,
                  action: 'revoke',
                  queueIds: [
                    secondAttackerQueue.id,
                    attacker.queue.id,
                    secondAttackerQueue.id,
                  ],
                },
                {
                  ...attackerUser,
                  action: 'grant',
                  queueIds: [attacker.queue.id, missingQueueId],
                },
                {
                  action: 'grant',
                  orgId: attacker.org.id,
                  userId: missingUserId,
                  queueIds: [attacker.queue.id],
                },
              ],
            ],
            [
              [
                {
                  action: 'grant',
                  orgId: attacker.org.id,
                  userId: attackerMember.id,
                  queueIds: [attacker.queue.id, secondAttackerQueue.id],
                },
                {
                  action: 'grant',
                  orgId: victim.org.id,
                  userId: victimMember.id,
                  queueIds: [victim.queue.id, secondVictimQueue.id],
                },
                {
                  action: 'revoke',
                  orgId: attacker.org.id,
                  userId: victimMember.id,
                  queueIds: [victim.queue.id],
                },
                {
                  action: 'grant',
                  orgId: victim.org.id,
                  userId: attackerMember.id,
                  queueIds: [victim.queue.id],
                },
                {
                  action: 'revoke',
                  orgId: attacker.org.id,
                  userId: attackerMember.id,
                  queueIds: [attacker.queue.id, secondAttackerQueue.id],
                },
                {
                  action: 'revoke',
                  orgId: victim.org.id,
                  userId: victimMember.id,
                  queueIds: [victim.queue.id, secondVictimQueue.id],
                },
              ],
            ],
          ],
        },
      );
    },
    20_000,
  );

  testWithTwoOrgs()(
    'createManualReviewQueue must not grant access to a user in a different org',
    async ({ attacker, victim, mrtService }) => {
      await expect(
        mrtService.createManualReviewQueue({
          name: 'attacker-queue',
          description: null,
          userIds: [victim.user.id],
          roleIds: [],
          hiddenActionIds: [],
          isAppealsQueue: false,
          invokedBy: {
            userId: attacker.user.id,
            permissions: [UserPermission.EDIT_MRT_QUEUES],
            orgId: attacker.org.id,
          },
        }),
      ).rejects.toMatchObject({ name: 'AccessibleQueueNotInOrgError' });
    },
  );

  testWithTwoOrgs()(
    'updateManualReviewQueue must not grant access to a user in a different org',
    async ({ attacker, victim, mrtService }) => {
      await expect(
        mrtService.updateManualReviewQueue({
          orgId: attacker.org.id,
          queueId: attacker.queue.id,
          userIds: [attacker.user.id, victim.user.id],
          roleIds: [],
          actionIdsToHide: [],
          actionIdsToUnhide: [],
        }),
      ).rejects.toMatchObject({ name: 'AccessibleQueueNotInOrgError' });

      const viewers = await mrtService.getUsersWhoCanSeeQueue({
        orgId: attacker.org.id,
        queueId: attacker.queue.id,
        userId: attacker.user.id,
      });
      expect(viewers.map((v) => v.userId)).not.toContain(victim.user.id);
    },
  );

  testWithTwoOrgs()(
    'updateManualReviewQueue with addAccess or removeAccess rejects users, roles, and queues from a different org',
    async ({ attacker, victim, mrtService, deps }) => {
      const victimRoleId = await getRoleId(
        deps.KyselyPg,
        victim.org.id,
        UserRole.MODERATOR,
      );
      await seedQueueAssignments(deps.KyselyPg, {
        queueId: victim.queue.id,
        userIds: [victim.user.id],
        roleIds: [victimRoleId],
      });
      const noChange = {
        orgId: attacker.org.id,
        queueId: attacker.queue.id,
        actionIdsToHide: [],
        actionIdsToUnhide: [],
      };

      for (const change of [
        { addAccess: { userIds: [victim.user.id], roleIds: [] } },
        { addAccess: { userIds: [], roleIds: [victimRoleId] } },
        { removeAccess: { userIds: [victim.user.id], roleIds: [] } },
        { removeAccess: { userIds: [], roleIds: [victimRoleId] } },
        { queueId: victim.queue.id },
      ]) {
        await expect(
          mrtService.updateManualReviewQueue({ ...noChange, ...change }),
        ).rejects.toMatchObject({ name: 'AccessibleQueueNotInOrgError' });
      }

      const victimKey = { orgId: victim.org.id, queueId: victim.queue.id };
      const viewers = await mrtService.getUsersWhoCanSeeQueue({
        ...victimKey,
        userId: victim.user.id,
      });
      expect(viewers.map((v) => v.userId)).toEqual([victim.user.id]);
      expect(await mrtService.getAssignedRoleIdsForQueue(victimKey)).toEqual([
        victimRoleId,
      ]);
    },
  );

  // A queue creator holds EDIT_MRT_QUEUES; the reviewer is a plain Moderator
  // who is never added to the queue individually, so any access they get comes
  // solely from a role assignment.
  const testWithRoleAssignableQueue = () =>
    makeTransactionalTestWithFixture(async ({ deps }) => {
      const { org } = await createOrg(
        {
          KyselyPg: deps.KyselyPg,
          ModerationConfigService: deps.ModerationConfigService,
          ApiKeyService: deps.ApiKeyService,
        },
        uid(),
      );
      const { user: creator } = await createUser(deps.KyselyPg, org.id, {
        role: UserRole.ADMIN,
      });
      const { user: moderator } = await createUser(deps.KyselyPg, org.id, {
        role: UserRole.MODERATOR,
      });
      return {
        org,
        creator,
        moderator,
        apiKeyService: deps.ApiKeyService,
        moderationConfigService: deps.ModerationConfigService,
        kyselyPg: deps.KyselyPg,
        mrtService: deps.ManualReviewToolService,
      };
    });

  const reviewerInvoker = (userId: string, orgId: string) => ({
    userId,
    permissions: [UserPermission.VIEW_MRT],
    orgId,
  });

  const getRoleId = async (
    db: QueueFixtureRole['kyselyPg'],
    orgId: string,
    role: UserRole,
  ) =>
    db
      .selectFrom('public.roles')
      .select('id')
      .where('org_id', '=', orgId)
      .where('key', '=', role)
      .executeTakeFirstOrThrow()
      .then((row) => row.id);

  const createQueueWithRoles = async (
    mrtService: QueueFixtureRole['mrtService'],
    org: QueueFixtureRole['org'],
    creator: QueueFixtureRole['creator'],
    roleIds: string[],
  ) =>
    mrtService.createManualReviewQueue({
      name: `role-queue-${uid()}`,
      description: null,
      userIds: [creator.id],
      roleIds,
      hiddenActionIds: [],
      isAppealsQueue: false,
      invokedBy: {
        userId: creator.id,
        permissions: [UserPermission.EDIT_MRT_QUEUES],
        orgId: org.id,
      },
    });

  type QueueFixtureRole = Parameters<
    Parameters<ReturnType<typeof testWithRoleAssignableQueue>>[1]
  >[0];

  testWithRoleAssignableQueue()(
    'a role assigned to a queue grants its members reviewer access',
    async ({ org, creator, moderator, mrtService, kyselyPg }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const queue = await createQueueWithRoles(mrtService, org, creator, [
        roleId,
      ]);

      const reviewable = await mrtService.getReviewableQueuesForUser({
        invoker: reviewerInvoker(moderator.id, org.id),
      });
      expect(reviewable.map((q) => q.id)).toContain(queue.id);
    },
  );

  testWithRoleAssignableQueue()(
    'a repeated role assignment creates the queue with one assignment and grants access',
    async ({ org, creator, moderator, mrtService, kyselyPg }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const queue = await createQueueWithRoles(mrtService, org, creator, [
        roleId,
        roleId,
      ]);

      expect(
        await mrtService.getAssignedRoleIdsForQueue({
          orgId: org.id,
          queueId: queue.id,
        }),
      ).toEqual([roleId]);
      const reviewable = await mrtService.getReviewableQueuesForUser({
        invoker: reviewerInvoker(moderator.id, org.id),
      });
      expect(reviewable.map((q) => q.id)).toContain(queue.id);
    },
  );

  testWithRoleAssignableQueue()(
    'a queue with no assigned roles is not reviewable by an unassigned moderator',
    async ({ org, creator, moderator, mrtService }) => {
      const queue = await createQueueWithRoles(mrtService, org, creator, []);

      const reviewable = await mrtService.getReviewableQueuesForUser({
        invoker: reviewerInvoker(moderator.id, org.id),
      });
      expect(reviewable.map((q) => q.id)).not.toContain(queue.id);
    },
  );

  testWithRoleAssignableQueue()(
    'getQueueForOrg returns a role-accessible queue for a moderator',
    async ({ org, creator, moderator, mrtService, kyselyPg }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const queue = await createQueueWithRoles(mrtService, org, creator, [
        roleId,
      ]);

      const fetched = await mrtService.getQueueForOrg({
        orgId: org.id,
        userId: moderator.id,
        queueId: queue.id,
      });
      expect(fetched?.id).toBe(queue.id);
    },
  );

  testWithRoleAssignableQueue()(
    'a settings edit preserves concurrent assignments and a delta only removes selected grants',
    async ({ org, creator, moderator, mrtService, kyselyPg }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const queue = await createQueueWithRoles(mrtService, org, creator, []);
      const key = { orgId: org.id, queueId: queue.id };
      const settings = {
        ...key,
        description: 'Updated',
        actionIdsToHide: [],
        actionIdsToUnhide: [],
      };
      await seedQueueAssignments(kyselyPg, {
        queueId: queue.id,
        userIds: [creator.id, moderator.id],
        roleIds: [roleId],
      });
      const users = async () =>
        (
          await mrtService.getUsersWhoCanSeeQueue({
            ...key,
            userId: creator.id,
          })
        )
          .map((it) => it.userId)
          .sort();
      await mrtService.updateManualReviewQueue({
        ...settings,
        addAccess: { userIds: [], roleIds: [] },
        removeAccess: { userIds: [], roleIds: [] },
      });
      expect(await users()).toEqual([creator.id, moderator.id].sort());
      expect(await mrtService.getAssignedRoleIdsForQueue(key)).toEqual([
        roleId,
      ]);
      await mrtService.updateManualReviewQueue({
        ...settings,
        removeAccess: { userIds: [moderator.id], roleIds: [roleId] },
      });
      expect(await users()).toEqual([creator.id]);
      expect(await mrtService.getAssignedRoleIdsForQueue(key)).toEqual([]);
      await mrtService.updateManualReviewQueue({
        ...settings,
        addAccess: { userIds: [], roleIds: [roleId] },
      });
      expect(await users()).toEqual([creator.id]);
      expect(await mrtService.getAssignedRoleIdsForQueue(key)).toEqual([
        roleId,
      ]);
      await mrtService.updateManualReviewQueue({
        ...settings,
        addAccess: { userIds: [moderator.id], roleIds: [] },
      });
      expect(await users()).toEqual([creator.id, moderator.id].sort());
      expect(await mrtService.getAssignedRoleIdsForQueue(key)).toEqual([
        roleId,
      ]);
    },
  );

  testWithRoleAssignableQueue()(
    'replacing only users or only roles leaves the other kind of access alone',
    async ({ org, creator, moderator, mrtService, kyselyPg }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const queue = await createQueueWithRoles(mrtService, org, creator, []);
      await seedQueueAssignments(kyselyPg, {
        queueId: queue.id,
        userIds: [creator.id, moderator.id],
        roleIds: [roleId],
      });
      const key = { orgId: org.id, queueId: queue.id };
      const settings = {
        ...key,
        autoCloseJobs: queue.autoCloseJobs,
        actionIdsToHide: [],
        actionIdsToUnhide: [],
      };
      const users = async () =>
        (
          await mrtService.getUsersWhoCanSeeQueue({
            ...key,
            userId: creator.id,
          })
        ).map((it) => it.userId);

      await mrtService.updateManualReviewQueue({
        ...settings,
        userIds: [creator.id],
      });
      expect(await users()).toEqual([creator.id]);
      expect(await mrtService.getAssignedRoleIdsForQueue(key)).toEqual([
        roleId,
      ]);
      await mrtService.updateManualReviewQueue({ ...settings, roleIds: [] });
      expect(await users()).toEqual([creator.id]);
      expect(await mrtService.getAssignedRoleIdsForQueue(key)).toEqual([]);
    },
  );

  testWithRoleAssignableQueue()(
    'updating queue assignments replaces direct users and roles',
    async ({ org, creator, moderator, mrtService, kyselyPg }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const queue = await createQueueWithRoles(mrtService, org, creator, []);
      const assignment = fc.record({
        direct: fc.boolean(),
        role: fc.boolean(),
      });

      await fc.assert(
        fc.asyncProperty(assignment, assignment, async (initial, next) => {
          // Reset inside the property so every generated case and shrink starts
          // from its own independently seeded assignments.
          await seedQueueAssignments(kyselyPg, {
            queueId: queue.id,
            userIds: initial.direct ? [creator.id, moderator.id] : [creator.id],
            roleIds: initial.role ? [roleId] : [],
          });

          await mrtService.updateManualReviewQueue({
            orgId: org.id,
            queueId: queue.id,
            autoCloseJobs: queue.autoCloseJobs,
            userIds: next.direct ? [creator.id, moderator.id] : [creator.id],
            roleIds: next.role ? [roleId] : [],
            actionIdsToHide: [],
            actionIdsToUnhide: [],
          });

          const users = await mrtService.getUsersWhoCanSeeQueue({
            orgId: org.id,
            queueId: queue.id,
            userId: creator.id,
          });
          expect(users.map((user) => user.userId).sort()).toEqual(
            (next.direct ? [creator.id, moderator.id] : [creator.id])
              .slice()
              .sort(),
          );
          expect(
            await mrtService.getAssignedRoleIdsForQueue({
              orgId: org.id,
              queueId: queue.id,
            }),
          ).toEqual(next.role ? [roleId] : []);
        }),
        {
          numRuns: 30,
          examples: [
            [
              { direct: false, role: false },
              { direct: true, role: true },
            ],
            [
              { direct: true, role: true },
              { direct: false, role: false },
            ],
            [
              { direct: true, role: false },
              { direct: false, role: true },
            ],
            [
              { direct: false, role: true },
              { direct: true, role: false },
            ],
          ],
        },
      );
    },
    20_000,
  );

  testWithRoleAssignableQueue()(
    'returns reviewable queues within the caller’s org based on permissions and user or role assignments',
    async ({ org, creator, moderator, mrtService, kyselyPg, deps }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const directQueue = await createQueueWithRoles(
        mrtService,
        org,
        creator,
        [],
      );
      const roleQueue = await createQueueWithRoles(mrtService, org, creator, [
        roleId,
      ]);
      const bothQueue = await createQueueWithRoles(mrtService, org, creator, [
        roleId,
      ]);
      const unassignedQueue = await createQueueWithRoles(
        mrtService,
        org,
        creator,
        [],
      );
      for (const queue of [directQueue, bothQueue]) {
        await seedQueueAssignments(kyselyPg, {
          queueId: queue.id,
          userIds: [creator.id, moderator.id],
          roleIds: queue.id === bothQueue.id ? [roleId] : [],
        });
      }
      const { org: otherOrg } = await createOrg(deps);
      const { user: otherUser } = await createUser(kyselyPg, otherOrg.id);
      const foreignQueue = await createQueueWithRoles(
        mrtService,
        otherOrg,
        otherUser,
        [],
      );
      const reviewerQueueIds = [directQueue.id, roleQueue.id, bothQueue.id];
      const localQueueIds = [...reviewerQueueIds, unassignedQueue.id];
      const allQueueIds = [...localQueueIds, foreignQueue.id];
      const permissionCases = [
        { permissions: [], visibleQueueIds: [] },
        {
          permissions: [UserPermission.VIEW_CHILD_SAFETY_DATA],
          visibleQueueIds: [],
        },
        {
          permissions: [UserPermission.VIEW_MRT],
          visibleQueueIds: reviewerQueueIds,
        },
        {
          permissions: [UserPermission.EDIT_MRT_QUEUES],
          visibleQueueIds: localQueueIds,
        },
        {
          permissions: [
            UserPermission.VIEW_MRT,
            UserPermission.EDIT_MRT_QUEUES,
          ],
          visibleQueueIds: localQueueIds,
        },
      ];

      await fc.assert(
        fc.asyncProperty(
          fc.option(fc.subarray(allQueueIds), { nil: undefined }),
          async (requestedQueueIds) => {
            for (const { permissions, visibleQueueIds } of permissionCases) {
              const expectedQueueIds = visibleQueueIds.filter(
                (id) =>
                  requestedQueueIds === undefined ||
                  requestedQueueIds.includes(id),
              );
              const actual = await mrtService.getReviewableQueuesForUser({
                invoker: { orgId: org.id, userId: moderator.id, permissions },
                queueIds: requestedQueueIds,
              });
              expect(actual.map((queue) => queue.id).sort()).toEqual(
                expectedQueueIds.slice().sort(),
              );
            }
          },
        ),
        {
          numRuns: 30,
          examples: [
            [undefined],
            [[]],
            [[foreignQueue.id]],
            [[directQueue.id, foreignQueue.id]],
            [[roleQueue.id, bothQueue.id]],
            [[unassignedQueue.id]],
          ],
        },
      );
    },
    20_000,
  );

  testWithRoleAssignableQueue()(
    'a role from another organization is rejected without changing queue access',
    async ({
      org,
      creator,
      moderator,
      mrtService,
      kyselyPg,
      moderationConfigService,
      apiKeyService,
    }) => {
      const roleId = await getRoleId(kyselyPg, org.id, UserRole.MODERATOR);
      const queue = await createQueueWithRoles(mrtService, org, creator, [
        roleId,
      ]);
      const { org: otherOrg } = await createOrg(
        {
          KyselyPg: kyselyPg,
          ModerationConfigService: moderationConfigService,
          ApiKeyService: apiKeyService,
        },
        uid(),
      );
      await createUser(kyselyPg, otherOrg.id, { role: UserRole.MODERATOR });
      const otherRoleId = await getRoleId(
        kyselyPg,
        otherOrg.id,
        UserRole.MODERATOR,
      );

      await expect(
        mrtService.updateManualReviewQueue({
          orgId: org.id,
          queueId: queue.id,
          userIds: [creator.id],
          roleIds: [otherRoleId],
          actionIdsToHide: [],
          actionIdsToUnhide: [],
        }),
      ).rejects.toThrow(
        "Queue, user, or role does not belong to the caller's organization",
      );
      expect(
        await mrtService.getAssignedRoleIdsForQueue({
          orgId: org.id,
          queueId: queue.id,
        }),
      ).toEqual([roleId]);
      expect(
        (
          await mrtService.getReviewableQueuesForUser({
            invoker: reviewerInvoker(moderator.id, org.id),
          })
        ).map((q) => q.id),
      ).toContain(queue.id);
    },
  );

  // Regression: RESTRICT FK must block queue deletion when routing rules reference it.
  type QueueFixture = Parameters<
    Parameters<ReturnType<typeof testWithQueueAndActions>>[1]
  >[0];
  type RuleTable =
    | 'manual_review_tool.routing_rules'
    | 'manual_review_tool.appeals_routing_rules';

  const expectDeletionBlockedByRoutingRule = async (
    { org, user, mrtService, kyselyPg }: QueueFixture,
    table: RuleTable,
    ruleName: string,
  ) => {
    const secondQueue = await mrtService.createManualReviewQueue({
      name: `delete-test-queue-${uid()}`,
      description: null,
      userIds: [user.id],
      roleIds: [],
      hiddenActionIds: [],
      isAppealsQueue: false,
      invokedBy: {
        userId: user.id,
        permissions: [UserPermission.EDIT_MRT_QUEUES],
        orgId: org.id,
      },
    });
    await kyselyPg
      .insertInto(table)
      .values({
        id: uuidv1(),
        org_id: org.id,
        name: ruleName,
        description: null,
        status: 'LIVE',
        condition_set: { conditions: [], conjunction: 'AND' },
        destination_queue_id: secondQueue.id,
        creator_id: user.id,
        sequence_number: 99,
      })
      .execute();
    await expect(
      mrtService.deleteManualReviewQueue(org.id, secondQueue.id),
    ).rejects.toMatchObject({ name: 'QueueHasDependentRoutingRulesError' });
    await kyselyPg
      .deleteFrom(table)
      .where('destination_queue_id', '=', secondQueue.id)
      .execute();
    await mrtService.deleteManualReviewQueueForTestsDO_NOT_USE(
      org.id,
      secondQueue.id,
    );
  };

  testWithQueueAndActions()(
    'deleteManualReviewQueue rejects when a routing rule references the queue',
    async (ctx) =>
      expectDeletionBlockedByRoutingRule(
        ctx,
        'manual_review_tool.routing_rules',
        'block-rule',
      ),
  );

  testWithQueueAndActions()(
    'deleteManualReviewQueue rejects when an appeals routing rule references the queue',
    async (ctx) =>
      expectDeletionBlockedByRoutingRule(
        ctx,
        'manual_review_tool.appeals_routing_rules',
        'block-appeals-rule',
      ),
  );

  testWithQueueAndActions()(
    'obliterateAllQueuesForOrg clears Bull state and leaves the rows alone',
    async ({ org, user, mrtService, kyselyPg }) => {
      const extraQueue = await mrtService.createManualReviewQueue({
        name: `org-teardown-queue-${uid()}`,
        description: null,
        userIds: [user.id],
        roleIds: [],
        hiddenActionIds: [],
        isAppealsQueue: false,
        invokedBy: {
          userId: user.id,
          permissions: [UserPermission.EDIT_MRT_QUEUES],
          orgId: org.id,
        },
      });

      const queueIdsForOrg = async () =>
        (
          await kyselyPg
            .selectFrom('manual_review_tool.manual_review_queues')
            .select('id')
            .where('org_id', '=', org.id)
            .execute()
        ).map((it) => it.id);

      const before = await queueIdsForOrg();
      expect(before).toContain(extraQueue.id);

      // Covers every queue the org has, including the default one that
      // `deleteManualReviewQueue` refuses to touch.
      const obliterated = await mrtService.obliterateAllQueuesForOrg(org.id);
      expect(obliterated).toBe(before.length);

      // The Postgres rows are deliberately untouched: this only clears the
      // Bull state in Redis, which a caller's transaction cannot reach.
      expect(await queueIdsForOrg()).toEqual(before);
    },
  );

  testWithQueueAndActions()(
    'deleteManualReviewQueue closes and drops the Bull handles for the queue',
    async ({ org, user, mrtService }) => {
      const queueOps = mrtService['queueOps'];
      const extraQueue = await mrtService.createManualReviewQueue({
        name: `delete-handles-queue-${uid()}`,
        description: null,
        userIds: [user.id],
        roleIds: [],
        hiddenActionIds: [],
        isAppealsQueue: false,
        invokedBy: {
          userId: user.id,
          permissions: [UserPermission.EDIT_MRT_QUEUES],
          orgId: org.id,
        },
      });
      const key = { orgId: org.id, queueId: extraQueue.id };

      // Dequeueing registers the queue's Worker, and with it the stalled-job
      // checker and its Redis connection.
      await queueOps.dequeueNextJobWithLock({ ...key, lockToken: user.id });
      const worker = await queueOps['bullWorkers'].get(key);
      const bullQueue = await queueOps['bullQueues'].get(key);
      const closeWorker = vi.spyOn(worker, 'close');
      const closeQueue = vi.spyOn(bullQueue, 'close');
      const workersBefore = queueOps['bullWorkers'].size;

      expect(
        await mrtService.deleteManualReviewQueue(org.id, extraQueue.id),
      ).toBe(true);

      expect(closeWorker).toHaveBeenCalled();
      expect(closeQueue).toHaveBeenCalled();
      expect(queueOps['bullWorkers'].size).toBe(workersBefore - 1);
    },
  );

  testWithQueueAndActions()(
    'pruneOrphanedBullResources closes and drops all 4 Bull handles when queue is deleted directly in Postgres',
    async ({ org, user, queue, kyselyPg, mrtService }) => {
      const queueOps = mrtService['queueOps'];
      const extraQueue = await mrtService.createManualReviewQueue({
        name: `prune-handles-queue-${uid()}`,
        description: null,
        userIds: [user.id],
        roleIds: [],
        hiddenActionIds: [],
        isAppealsQueue: false,
        invokedBy: {
          userId: user.id,
          permissions: [UserPermission.EDIT_MRT_QUEUES],
          orgId: org.id,
        },
      });
      const liveKey = { orgId: org.id, queueId: queue.id };
      const deletedKey = { orgId: org.id, queueId: extraQueue.id };

      try {
        const [
          liveBullQueue,
          liveBullWorker,
          liveBullAppealQueue,
          liveBullAppealWorker,
          deletedBullQueue,
          deletedBullWorker,
          deletedBullAppealQueue,
          deletedBullAppealWorker,
        ] = await Promise.all([
          queueOps['bullQueues'].get(liveKey),
          queueOps['bullWorkers'].get(liveKey),
          queueOps['bullAppealQueues'].get(liveKey),
          queueOps['bullAppealWorkers'].get(liveKey),
          queueOps['bullQueues'].get(deletedKey),
          queueOps['bullWorkers'].get(deletedKey),
          queueOps['bullAppealQueues'].get(deletedKey),
          queueOps['bullAppealWorkers'].get(deletedKey),
        ]);

        const closeLiveQueue = vi.spyOn(liveBullQueue, 'close');
        const closeLiveWorker = vi.spyOn(liveBullWorker, 'close');
        const closeLiveAppealQueue = vi.spyOn(liveBullAppealQueue, 'close');
        const closeLiveAppealWorker = vi.spyOn(liveBullAppealWorker, 'close');

        const closeDeletedQueue = vi.spyOn(deletedBullQueue, 'close');
        const closeDeletedWorker = vi.spyOn(deletedBullWorker, 'close');
        const closeDeletedAppealQueue = vi.spyOn(
          deletedBullAppealQueue,
          'close',
        );
        const closeDeletedAppealWorker = vi.spyOn(
          deletedBullAppealWorker,
          'close',
        );

        const queuesBefore = queueOps['bullQueues'].size;
        const workersBefore = queueOps['bullWorkers'].size;
        const appealQueuesBefore = queueOps['bullAppealQueues'].size;
        const appealWorkersBefore = queueOps['bullAppealWorkers'].size;

        await kyselyPg
          .deleteFrom('manual_review_tool.manual_review_queues')
          .where('org_id', '=', org.id)
          .where('id', '=', extraQueue.id)
          .execute();

        await queueOps.pruneOrphanedBullResources();

        expect(closeDeletedQueue).toHaveBeenCalledTimes(1);
        expect(closeDeletedWorker).toHaveBeenCalledTimes(1);
        expect(closeDeletedAppealQueue).toHaveBeenCalledTimes(1);
        expect(closeDeletedAppealWorker).toHaveBeenCalledTimes(1);

        expect(closeLiveQueue).not.toHaveBeenCalled();
        expect(closeLiveWorker).not.toHaveBeenCalled();
        expect(closeLiveAppealQueue).not.toHaveBeenCalled();
        expect(closeLiveAppealWorker).not.toHaveBeenCalled();

        expect(queueOps['bullQueues'].size).toBe(queuesBefore - 1);
        expect(queueOps['bullWorkers'].size).toBe(workersBefore - 1);
        expect(queueOps['bullAppealQueues'].size).toBe(appealQueuesBefore - 1);
        expect(queueOps['bullAppealWorkers'].size).toBe(
          appealWorkersBefore - 1,
        );
      } finally {
        const tempQueue = await getOrCreateBullQueue(
          queueOps['redis'],
          deletedKey,
        );
        try {
          await tempQueue.obliterate({ force: true });
        } finally {
          await tempQueue.close();
        }
        await queueOps['pendingJobIndex'].clear(deletedKey);
      }
    },
  );
});

describe('pruneOrphanedBullResources (unit)', () => {
  type QueueKey = { orgId: string; queueId: string };
  type FakeBullHandle = {
    close: ReturnType<typeof vi.fn<() => Promise<void>>>;
    getNextJob: ReturnType<
      typeof vi.fn<
        (lockToken: string, opts: { block: boolean }) => Promise<null>
      >
    >;
  };

  let createdQueueOps: QueueOperations[] = [];

  afterEach(async () => {
    const toClose = createdQueueOps;
    createdQueueOps = [];
    await Promise.all(toClose.map(async (ops) => ops.close()));
  });

  function makeFakePgQuery(opts: {
    execute?: () => Promise<Array<{ id: string; org_id: string }>>;
    executeTakeFirst?: () => Promise<Record<string, unknown> | undefined>;
  }) {
    const builder = {
      select: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      execute: vi.fn(opts.execute ?? (async () => [])),
      executeTakeFirst: vi.fn(opts.executeTakeFirst ?? (async () => undefined)),
    };
    const selectFrom = vi.fn(() => builder);
    const pgQuery = {
      selectFrom,
    } as unknown as ConstructorParameters<typeof QueueOperations>[0];
    return { pgQuery, selectFrom, builder };
  }

  function makeUnitQueueOps(opts?: {
    execute?: () => Promise<Array<{ id: string; org_id: string }>>;
    executeTakeFirst?: () => Promise<Record<string, unknown> | undefined>;
    getNextJob?: (
      lockToken: string,
      options: { block: boolean },
    ) => Promise<null>;
  }) {
    const primary = makeFakePgQuery({
      execute: opts?.execute,
      executeTakeFirst: opts?.executeTakeFirst,
    });
    const readReplica = makeFakePgQuery({});
    const moderationConfigService = {} as unknown as ConstructorParameters<
      typeof QueueOperations
    >[2];
    const redis = {
      zremrangebyscore: vi.fn(async () => 0),
      zrange: vi.fn(async () => []),
    } as unknown as ConstructorParameters<typeof QueueOperations>[3];
    const addEvent = vi.fn();
    const logSpanFailed = vi.fn();
    const addActiveSpan = vi.fn(
      async (
        _descriptor: unknown,
        fn: (span: { addEvent: typeof addEvent }) => Promise<unknown>,
      ) => fn({ addEvent }),
    );
    const tracer = {
      logActiveSpanFailedIfAny: vi.fn(),
      logSpanFailed,
      addActiveSpan,
    } as unknown as ConstructorParameters<typeof QueueOperations>[4];

    const queueOps = new QueueOperations(
      primary.pgQuery,
      readReplica.pgQuery,
      moderationConfigService,
      redis,
      tracer,
    );
    createdQueueOps = [...createdQueueOps, queueOps];

    const makeRegistry = () =>
      new KeyedResourceRegistry<QueueKey, FakeBullHandle>({
        create: async () => ({
          close: vi.fn(async () => undefined),
          getNextJob: vi.fn(opts?.getNextJob ?? (async () => null)),
        }),
        keyToString: (key) => jsonStringify(key),
      });

    const bullQueues = makeRegistry();
    const bullWorkers = makeRegistry();
    const bullAppealQueues = makeRegistry();
    const bullAppealWorkers = makeRegistry();

    Reflect.set(queueOps, 'bullQueues', bullQueues);
    Reflect.set(queueOps, 'bullWorkers', bullWorkers);
    Reflect.set(queueOps, 'bullAppealQueues', bullAppealQueues);
    Reflect.set(queueOps, 'bullAppealWorkers', bullAppealWorkers);

    return {
      queueOps,
      primary,
      readReplica,
      addEvent,
      logSpanFailed,
      addActiveSpan,
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    };
  }

  async function seedAllRegistries(
    registries: {
      bullQueues: KeyedResourceRegistry<QueueKey, FakeBullHandle>;
      bullWorkers: KeyedResourceRegistry<QueueKey, FakeBullHandle>;
      bullAppealQueues: KeyedResourceRegistry<QueueKey, FakeBullHandle>;
      bullAppealWorkers: KeyedResourceRegistry<QueueKey, FakeBullHandle>;
    },
    key: QueueKey,
  ) {
    return Promise.all([
      registries.bullQueues.get(key),
      registries.bullWorkers.get(key),
      registries.bullAppealQueues.get(key),
      registries.bullAppealWorkers.get(key),
    ]);
  }

  it('prunes deleted queue handles across all 4 registries using primary pgQuery only', async () => {
    const liveKey: QueueKey = { orgId: 'org-1', queueId: 'live-queue' };
    const deletedKey: QueueKey = { orgId: 'org-1', queueId: 'deleted-queue' };

    const {
      queueOps,
      primary,
      readReplica,
      addEvent,
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    } = makeUnitQueueOps({
      execute: async () => [{ id: liveKey.queueId, org_id: liveKey.orgId }],
    });

    const registries = {
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    };
    const liveHandles = await seedAllRegistries(registries, liveKey);
    const deletedHandles = await seedAllRegistries(registries, deletedKey);

    await queueOps.pruneOrphanedBullResources();

    expect(primary.selectFrom).toHaveBeenCalledTimes(1);
    expect(readReplica.selectFrom).not.toHaveBeenCalled();
    expect(addEvent).toHaveBeenCalledWith('prunedBullResource', deletedKey);

    for (const handle of deletedHandles) {
      expect(handle.close).toHaveBeenCalledTimes(1);
    }
    for (const handle of liveHandles) {
      expect(handle.close).not.toHaveBeenCalled();
    }

    expect(bullQueues.size).toBe(1);
    expect(bullWorkers.size).toBe(1);
    expect(bullAppealQueues.size).toBe(1);
    expect(bullAppealWorkers.size).toBe(1);
  });

  it('preserves handles created mid-sweep while the primary query is in-flight', async () => {
    const staleKey: QueueKey = { orgId: 'org-1', queueId: 'stale-queue' };
    const midSweepKey: QueueKey = {
      orgId: 'org-1',
      queueId: 'mid-sweep-queue',
    };

    let resolveQuery:
      ((rows: Array<{ id: string; org_id: string }>) => void) | undefined;

    const {
      queueOps,
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    } = makeUnitQueueOps({
      execute: async () =>
        new Promise<Array<{ id: string; org_id: string }>>((resolve) => {
          resolveQuery = resolve;
        }),
    });

    const registries = {
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    };
    const staleHandles = await seedAllRegistries(registries, staleKey);

    const sweepPromise = queueOps.pruneOrphanedBullResources();
    // Allow the sweep to reach the in-flight DB query before inserting.
    await Promise.resolve();

    const midSweepHandles = await seedAllRegistries(registries, midSweepKey);
    await bullQueues.remove(staleKey);
    const replacement = await bullQueues.get(staleKey);

    resolveQuery?.([]);
    await sweepPromise;

    for (const handle of staleHandles) {
      expect(handle.close).toHaveBeenCalledTimes(1);
    }
    for (const handle of midSweepHandles) {
      expect(handle.close).not.toHaveBeenCalled();
    }
    expect(replacement.close).not.toHaveBeenCalled();
    expect(await bullQueues.get(staleKey)).toBe(replacement);

    expect(bullQueues.size).toBe(2);
    expect(bullWorkers.size).toBe(1);
    expect(bullAppealQueues.size).toBe(1);
    expect(bullAppealWorkers.size).toBe(1);
  });

  it('allows only a single sweep at a time when invoked concurrently', async () => {
    const key: QueueKey = { orgId: 'org-1', queueId: 'q1' };
    let resolveQuery:
      ((rows: Array<{ id: string; org_id: string }>) => void) | undefined;

    const { queueOps, primary, bullQueues } = makeUnitQueueOps({
      execute: async () =>
        new Promise<Array<{ id: string; org_id: string }>>((resolve) => {
          resolveQuery = resolve;
        }),
    });

    await bullQueues.get(key);

    const firstSweep = queueOps.pruneOrphanedBullResources();
    const secondSweep = queueOps.pruneOrphanedBullResources();

    expect(primary.selectFrom).toHaveBeenCalledTimes(1);

    resolveQuery?.([]);
    await Promise.all([firstSweep, secondSweep]);
  });

  it('converts worker.getNextJob errors to QueueDoesNotExistError only when the queue row is gone', async () => {
    const key: QueueKey = { orgId: 'org-1', queueId: 'q-dequeue' };
    const workerError = new Error('Redis stream missing');

    // Queue exists on initial check, then disappears before re-check.
    const executeTakeFirstDeleted = vi
      .fn<() => Promise<Record<string, unknown> | undefined>>()
      .mockResolvedValueOnce({ id: key.queueId, org_id: key.orgId })
      .mockResolvedValueOnce(undefined);

    const { queueOps: opsDeleted } = makeUnitQueueOps({
      executeTakeFirst: async () => executeTakeFirstDeleted(),
      getNextJob: async () => Promise.reject(workerError),
    });

    const deletedErr = await opsDeleted
      .dequeueNextJobWithLock({ ...key, lockToken: 'reviewer-1' })
      .catch((err: unknown) => err);
    expect(deletedErr).toBeInstanceOf(CoopError);
    expect((deletedErr as CoopError).name).toBe('QueueDoesNotExistError');

    // Appeal path when queue row is gone.
    const executeTakeFirstAppealDeleted = vi
      .fn<() => Promise<Record<string, unknown> | undefined>>()
      .mockResolvedValueOnce({ id: key.queueId, org_id: key.orgId })
      .mockResolvedValueOnce(undefined);

    const { queueOps: opsAppealDeleted } = makeUnitQueueOps({
      executeTakeFirst: async () => executeTakeFirstAppealDeleted(),
      getNextJob: async () => Promise.reject(workerError),
    });

    const appealDeletedErr = await opsAppealDeleted
      .dequeueNextAppealJobWithLock({ ...key, lockToken: 'reviewer-1' })
      .catch((err: unknown) => err);
    expect(appealDeletedErr).toBeInstanceOf(CoopError);
    expect((appealDeletedErr as CoopError).name).toBe('QueueDoesNotExistError');

    // Queue still exists on re-check: original error must be rethrown.
    const { queueOps: opsStillExists } = makeUnitQueueOps({
      executeTakeFirst: async () => ({ id: key.queueId, org_id: key.orgId }),
      getNextJob: async () => Promise.reject(workerError),
    });

    await expect(
      opsStillExists.dequeueNextJobWithLock({
        ...key,
        lockToken: 'reviewer-1',
      }),
    ).rejects.toBe(workerError);
    await expect(
      opsStillExists.dequeueNextAppealJobWithLock({
        ...key,
        lockToken: 'reviewer-1',
      }),
    ).rejects.toBe(workerError);
  });

  it('skips querying Postgres and opening a tracer span when all registries are empty', async () => {
    const { queueOps, primary, addActiveSpan } = makeUnitQueueOps();

    await queueOps.pruneOrphanedBullResources();

    expect(primary.selectFrom).not.toHaveBeenCalled();
    expect(addActiveSpan).not.toHaveBeenCalled();
  });

  it('aborts an in-flight sweep on close() without double-closing handles', async () => {
    const key: QueueKey = { orgId: 'org-1', queueId: 'q-close-race' };
    let resolveQuery:
      ((rows: Array<{ id: string; org_id: string }>) => void) | undefined;

    const {
      queueOps,
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    } = makeUnitQueueOps({
      execute: async () =>
        new Promise<Array<{ id: string; org_id: string }>>((resolve) => {
          resolveQuery = resolve;
        }),
    });

    const handles = await seedAllRegistries(
      { bullQueues, bullWorkers, bullAppealQueues, bullAppealWorkers },
      key,
    );

    const sweepPromise = queueOps.pruneOrphanedBullResources();
    await Promise.resolve();

    const closePromise = queueOps.close();
    resolveQuery?.([]);

    await Promise.all([sweepPromise, closePromise]);

    for (const handle of handles) {
      expect(handle.close).toHaveBeenCalledTimes(1);
    }
  });

  it('logs close() failures via tracer.logSpanFailed and still prunes other orphaned queues', async () => {
    const badKey: QueueKey = { orgId: 'org-1', queueId: 'bad-queue' };
    const goodKey: QueueKey = { orgId: 'org-1', queueId: 'good-queue' };

    const {
      queueOps,
      logSpanFailed,
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    } = makeUnitQueueOps({
      execute: async () => [],
    });

    const registries = {
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    };
    const badHandles = await seedAllRegistries(registries, badKey);
    const goodHandles = await seedAllRegistries(registries, goodKey);

    const closeError = new Error('close failed');
    badHandles[0].close.mockRejectedValueOnce(closeError);

    await queueOps.pruneOrphanedBullResources();

    expect(logSpanFailed).toHaveBeenCalledTimes(1);
    expect(logSpanFailed).toHaveBeenCalledWith(
      expect.objectContaining({ addEvent: expect.any(Function) }),
      closeError,
    );
    for (const handle of goodHandles) {
      expect(handle.close).toHaveBeenCalledTimes(1);
    }
    expect(bullQueues.size).toBe(0);
    expect(bullWorkers.size).toBe(0);
    expect(bullAppealQueues.size).toBe(0);
    expect(bullAppealWorkers.size).toBe(0);
  });

  it('clears #activeSweep on pgQuery failure so subsequent sweeps still run', async () => {
    const key: QueueKey = { orgId: 'org-1', queueId: 'q-retry' };
    const dbError = new Error('connection reset');

    const execute = vi
      .fn<() => Promise<Array<{ id: string; org_id: string }>>>()
      .mockRejectedValueOnce(dbError)
      .mockResolvedValueOnce([]);

    const { queueOps, primary, bullQueues } = makeUnitQueueOps({
      execute: async () => execute(),
    });

    const handle = await bullQueues.get(key);

    await expect(queueOps.pruneOrphanedBullResources()).rejects.toBe(dbError);
    expect(bullQueues.size).toBe(1);

    await queueOps.pruneOrphanedBullResources();

    expect(primary.selectFrom).toHaveBeenCalledTimes(2);
    expect(handle.close).toHaveBeenCalledTimes(1);
    expect(bullQueues.size).toBe(0);
  });

  it('awaits all 4 closes per orphaned key even when one fails fast', async () => {
    const key: QueueKey = { orgId: 'org-1', queueId: 'q-partial-fail' };
    const closeError = new Error('queue close failed');
    let resolveWorkerClose: (() => void) | undefined;

    const {
      queueOps,
      logSpanFailed,
      bullQueues,
      bullWorkers,
      bullAppealQueues,
      bullAppealWorkers,
    } = makeUnitQueueOps({
      execute: async () => [],
    });

    const handles = await seedAllRegistries(
      { bullQueues, bullWorkers, bullAppealQueues, bullAppealWorkers },
      key,
    );
    handles[0].close.mockRejectedValueOnce(closeError);
    handles[1].close.mockImplementationOnce(
      async () =>
        new Promise<void>((resolve) => {
          resolveWorkerClose = resolve;
        }),
    );

    let settled = false;
    const sweep = queueOps.pruneOrphanedBullResources().then(() => {
      settled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    resolveWorkerClose?.();
    await sweep;

    for (const handle of handles) {
      expect(handle.close).toHaveBeenCalledTimes(1);
    }
    expect(logSpanFailed).toHaveBeenCalledTimes(1);
    expect(logSpanFailed).toHaveBeenCalledWith(
      expect.objectContaining({ addEvent: expect.any(Function) }),
      closeError,
    );
  });

  it('batches primary IN queries when more than 1000 queues are registered', async () => {
    const execute = vi
      .fn<() => Promise<Array<{ id: string; org_id: string }>>>()
      .mockResolvedValueOnce([{ id: 'q-0', org_id: 'org-1' }])
      .mockResolvedValueOnce([]);

    const { queueOps, primary, bullWorkers } = makeUnitQueueOps({
      execute: async () => execute(),
    });

    const handles = await Promise.all(
      Array.from({ length: 1001 }, async (_, i) =>
        bullWorkers.get({ orgId: 'org-1', queueId: `q-${i}` }),
      ),
    );

    await queueOps.pruneOrphanedBullResources();

    expect(primary.selectFrom).toHaveBeenCalledTimes(2);
    expect(bullWorkers.size).toBe(1);
    expect(await bullWorkers.get({ orgId: 'org-1', queueId: 'q-0' })).toBe(
      handles[0],
    );
    expect(handles[0].close).not.toHaveBeenCalled();
    for (const handle of handles.slice(1)) {
      expect(handle.close).toHaveBeenCalledTimes(1);
    }
  });
});

// Helpers

async function seedQueueAssignments(
  db: Dependencies['KyselyPg'],
  {
    queueId,
    userIds,
    roleIds,
  }: {
    queueId: string;
    userIds: readonly string[];
    roleIds: readonly string[];
  },
) {
  await db
    .deleteFrom('manual_review_tool.users_and_accessible_queues')
    .where('queue_id', '=', queueId)
    .execute();
  await db
    .deleteFrom('manual_review_tool.roles_and_accessible_queues')
    .where('queue_id', '=', queueId)
    .execute();
  if (userIds.length > 0) {
    await db
      .insertInto('manual_review_tool.users_and_accessible_queues')
      .values(userIds.map((userId) => ({ queue_id: queueId, user_id: userId })))
      .execute();
  }
  if (roleIds.length > 0) {
    await db
      .insertInto('manual_review_tool.roles_and_accessible_queues')
      .values(roleIds.map((roleId) => ({ queue_id: queueId, role_id: roleId })))
      .execute();
  }
}
