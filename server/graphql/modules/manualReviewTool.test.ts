import { uid } from 'uid';

import {
  UserPermission,
  UserRole,
} from '../../services/userManagementService/index.js';
import createOrg from '../../test/fixtureHelpers/createOrg.js';
import createUser from '../../test/fixtureHelpers/createUser.js';
import { makeTransactionalTestWithFixture } from '../../test/harness/transactionalTest.js';
import {
  assertManualReviewJobIdsWithinLimit,
  MAX_MANUAL_REVIEW_JOB_IDS,
} from './manualReviewTool.js';

describe('manual review job ID limit', () => {
  it('accepts up to the configured limit', () => {
    expect(() =>
      assertManualReviewJobIdsWithinLimit(
        Array.from({ length: MAX_MANUAL_REVIEW_JOB_IDS }, (_, i) => `${i}`),
      ),
    ).not.toThrow();
  });

  it('rejects requests over the configured limit', () => {
    expect(() =>
      assertManualReviewJobIdsWithinLimit(
        Array.from({ length: MAX_MANUAL_REVIEW_JOB_IDS + 1 }, (_, i) => `${i}`),
      ),
    ).toThrow(`At most ${MAX_MANUAL_REVIEW_JOB_IDS} job IDs may be requested.`);
  });
});

describe('queue role assignment visibility', () => {
  const testWithQueue = makeTransactionalTestWithFixture(async ({ deps }) => {
    const { org } = await createOrg(deps);
    const { user: creator } = await createUser(deps.KyselyPg, org.id);
    const assignedRole = await deps.KyselyPg.selectFrom('public.roles')
      .select('id')
      .where('org_id', '=', org.id)
      .where('key', '=', UserRole.MODERATOR)
      .executeTakeFirstOrThrow();
    const queue = await deps.ManualReviewToolService.createManualReviewQueue({
      name: `queue-${uid()}`,
      description: null,
      userIds: [creator.id],
      roleIds: [assignedRole.id],
      hiddenActionIds: [],
      isAppealsQueue: false,
      invokedBy: {
        orgId: org.id,
        userId: creator.id,
        permissions: [UserPermission.EDIT_MRT_QUEUES],
      },
    });
    return { org, creator, queue, assignedRole };
  });

  testWithQueue(
    'allows assigned reviewers and queue editors to read role assignments, but denies unassigned reviewers',
    async ({ deps, request, org, queue, assignedRole }) => {
      for (const role of [
        UserRole.EXTERNAL_MODERATOR,
        UserRole.MODERATOR,
        UserRole.MODERATOR_MANAGER,
      ]) {
        const { user: viewer } = await createUser(deps.KyselyPg, org.id, {
          role,
          approvedByAdmin: true,
          loginMethods: ['password'],
          password: 'Queue-access-test-password-123!',
        });
        const login = await request.post('/api/v1/graphql').send({
          query: `mutation Login($input: LoginInput!) {
          login(input: $input) { __typename }
        }`,
          variables: {
            input: {
              email: viewer.email,
              password: 'Queue-access-test-password-123!',
            },
          },
        });
        expect(login.body.data?.login.__typename).toBe('LoginSuccessResponse');

        const response = await request.post('/api/v1/graphql').send({
          query: `query QueueRoles($id: ID!) {
          manualReviewQueue(id: $id) { assignedRoleIds }
        }`,
          variables: { id: queue.id },
        });
        if (role !== UserRole.EXTERNAL_MODERATOR) {
          expect(response.body.errors).toBeUndefined();
          expect(response.body.data.manualReviewQueue.assignedRoleIds).toEqual([
            assignedRole.id,
          ]);
        } else {
          expect(response.body.data?.manualReviewQueue).toBeNull();
          expect(response.body.errors).toBeUndefined();
        }
      }
    },
  );

  const NO_ACCESS = { userIds: [], roleIds: [] };
  for (const { name, role, access, expected } of [
    {
      name: 'omitting every access field keeps existing grants and does not add the editor',
      role: UserRole.MODERATOR_MANAGER,
      access: {},
      expected: 'unchanged',
    },
    {
      name: 'empty addAccess and removeAccess keep existing grants and do not add the editor',
      role: UserRole.MODERATOR_MANAGER,
      access: { addAccess: NO_ACCESS, removeAccess: NO_ACCESS },
      expected: 'unchanged',
    },
    {
      name: 'userIds and roleIds replace existing grants and add the editor',
      role: UserRole.MODERATOR_MANAGER,
      access: { userIds: [], roleIds: [] },
      expected: 'replaced',
    },
    {
      name: 'userIds cannot be combined with addAccess',
      role: UserRole.MODERATOR_MANAGER,
      access: { userIds: [], addAccess: NO_ACCESS },
      expected: 'BAD_USER_INPUT',
    },
    {
      name: 'roleIds cannot be combined with removeAccess',
      role: UserRole.MODERATOR_MANAGER,
      access: { roleIds: [], removeAccess: NO_ACCESS },
      expected: 'BAD_USER_INPUT',
    },
    {
      name: 'the same user cannot be added and removed',
      role: UserRole.MODERATOR_MANAGER,
      access: {
        addAccess: { userIds: ['same'], roleIds: [] },
        removeAccess: { userIds: ['same'], roleIds: [] },
      },
      expected: 'BAD_USER_INPUT',
    },
    {
      name: 'the same role cannot be added and removed',
      role: UserRole.MODERATOR_MANAGER,
      access: {
        addAccess: { userIds: [], roleIds: ['same'] },
        removeAccess: { userIds: [], roleIds: ['same'] },
      },
      expected: 'BAD_USER_INPUT',
    },
    {
      name: 'a user who cannot edit queues cannot change grants',
      role: UserRole.MODERATOR,
      access: { addAccess: NO_ACCESS, removeAccess: NO_ACCESS },
      expected: 'FORBIDDEN',
    },
  ] as const) {
    testWithQueue(
      `updateManualReviewQueue: ${name}`,
      async ({ deps, request, org, creator, queue, assignedRole }) => {
        const password = 'Queue-access-test-password-123!';
        const { user: editor } = await createUser(deps.KyselyPg, org.id, {
          role,
          approvedByAdmin: true,
          loginMethods: ['password'],
          password,
        });
        const login = await request.post('/api/v1/graphql').send({
          query: `mutation Login($input: LoginInput!) {
            login(input: $input) { __typename }
          }`,
          variables: { input: { email: editor.email, password } },
        });
        expect(login.body.data?.login.__typename).toBe('LoginSuccessResponse');

        const response = await request.post('/api/v1/graphql').send({
          query: `mutation UpdateQueue($input: UpdateManualReviewQueueInput!) {
            updateManualReviewQueue(input: $input) { __typename }
          }`,
          variables: {
            input: {
              id: queue.id,
              description: 'Updated',
              ...access,
              actionIdsToHide: [],
              actionIdsToUnhide: [],
              autoCloseJobs: false,
            },
          },
        });
        if (expected === 'FORBIDDEN' || expected === 'BAD_USER_INPUT') {
          expect(response.body.errors?.[0].extensions.code).toBe(expected);
        } else {
          expect(response.body.errors).toBeUndefined();
          expect(response.body.data.updateManualReviewQueue.__typename).toBe(
            'MutateManualReviewQueueSuccessResponse',
          );
        }

        const key = { orgId: org.id, queueId: queue.id };
        const users = await deps.ManualReviewToolService.getUsersWhoCanSeeQueue(
          {
            ...key,
            userId: creator.id,
          },
        );
        const roleIds =
          await deps.ManualReviewToolService.getAssignedRoleIdsForQueue(key);
        const replaced = expected === 'replaced';
        expect(users.map((it) => it.userId)).toEqual([
          replaced ? editor.id : creator.id,
        ]);
        expect(roleIds).toEqual(replaced ? [] : [assignedRole.id]);
      },
    );
  }
});
