import { uid } from 'uid';
import { v1 as uuidv1 } from 'uuid';

import getBottle from '../../../iocContainer/index.js';
import createContentItemTypes from '../../../test/fixtureHelpers/createContentItemTypes.js';
import createMrtQueue from '../../../test/fixtureHelpers/createMrtQueue.js';
import createOrg from '../../../test/fixtureHelpers/createOrg.js';
import createUser from '../../../test/fixtureHelpers/createUser.js';
import { makeTestWithFixture } from '../../../test/utils.js';
import { instantiateOpaqueType } from '../../../utils/typescript-types.js';
import {
  makeSubmissionId,
  type NormalizedItemData,
} from '../../itemProcessingService/index.js';
import { type ItemSubmissionWithTypeIdentifier } from '../../itemProcessingService/makeItemSubmissionWithTypeIdentifier.js';

// Regression tests for issue #1097: submitting a decision failed with
// "invalid input syntax for type json" -- leaving the job stuck -- when the
// reviewed item's content contained a character Postgres rejects in jsonb.
const testWithFixture = () =>
  makeTestWithFixture(async () => {
    const container = (await getBottle()).container;
    const { org, cleanup: orgCleanup } = await createOrg(
      {
        KyselyPg: container.KyselyPg,
        ModerationConfigService: container.ModerationConfigService,
        ApiKeyService: container.ApiKeyService,
      },
      uid(),
    );
    const { user, cleanup: userCleanup } = await createUser(
      container.KyselyPg,
      org.id,
    );
    const { itemTypes, cleanup: itemTypesCleanup } =
      await createContentItemTypes({
        moderationConfigService: container.ModerationConfigService,
        orgId: org.id,
        extra: {},
      });
    const { queue, cleanup: queueCleanup } = await createMrtQueue({
      orgId: org.id,
      mrtService: container.ManualReviewToolService,
      userId: user.id,
    });
    const mrtService = container.ManualReviewToolService;

    const submitIgnoreDecisionForItemWithText = async (text: string) => {
      const item = instantiateOpaqueType<ItemSubmissionWithTypeIdentifier>({
        submissionId: makeSubmissionId(),
        submissionTime: new Date(),

        data: { text } as unknown as NormalizedItemData,
        itemTypeIdentifier: {
          id: itemTypes[0].id,
          version: itemTypes[0].version,
          schemaVariant: 'original',
        },
        creator: { id: uuidv1(), typeId: uuidv1() },
        itemId: uuidv1(),
      });
      await mrtService['queueOps'].addJob({
        orgId: org.id,
        queueId: queue.id,
        enqueueSourceInfo: { kind: 'REPORT' },
        jobPayload: {
          createdAt: new Date(),
          policyIds: [],
          payload: { kind: 'DEFAULT', item, reportHistory: [] },
        },
      });

      const dequeued = await mrtService.dequeueNextJob({
        orgId: org.id,
        queueId: queue.id,
        userId: user.id,
      });
      if (!dequeued) {
        throw new Error("should've returned a job");
      }
      await mrtService.submitDecision({
        queueId: queue.id,
        reportHistory: [],
        jobId: dequeued.job.id,
        lockToken: dequeued.lockToken,
        decisionComponents: [{ type: 'IGNORE' }],
        relatedActions: [],
        reviewerId: user.id,
        reviewerEmail: 'test@test.com',
        orgId: org.id,
      });

      const row = await container.KyselyPg.selectFrom(
        'manual_review_tool.manual_review_decisions',
      )
        .select('job_payload')
        .where('org_id', '=', org.id)
        .where('queue_id', '=', queue.id)
        .executeTakeFirstOrThrow();

      return row.job_payload.payload.item.data.text as string;
    };

    return {
      submitIgnoreDecisionForItemWithText,
      cleanup: async () => {
        await container.KyselyPg.deleteFrom(
          'manual_review_tool.manual_review_decisions',
        )
          .where('org_id', '=', org.id)
          .execute();
        await queueCleanup();
        await itemTypesCleanup();
        await userCleanup();
        await orgCleanup();
        await container.KyselyPg.destroy();
        await container.KyselyPgReadReplica.destroy();
      },
    };
  });

describe('JobDecisioning jsonb sanitization (issue #1097)', () => {
  testWithFixture()(
    'records a decision for content containing a lone UTF-16 surrogate',
    async ({ submitIgnoreDecisionForItemWithText }) => {
      // An emoji cut in half, e.g. by a client truncating on code units.
      const stored = await submitIgnoreDecisionForItemWithText('hi \ud83d!');
      expect(stored).toBe('hi �!');
    },
  );

  testWithFixture()(
    'records a decision for content containing a NUL character',
    async ({ submitIgnoreDecisionForItemWithText }) => {
      const stored = await submitIgnoreDecisionForItemWithText('a\u0000b');
      expect(stored).toBe('a�b');
    },
  );

  testWithFixture()(
    'leaves well-formed content, including emoji, unchanged',
    async ({ submitIgnoreDecisionForItemWithText }) => {
      const stored = await submitIgnoreDecisionForItemWithText('ok 😀 "q" \\');
      expect(stored).toBe('ok 😀 "q" \\');
    },
  );
});
