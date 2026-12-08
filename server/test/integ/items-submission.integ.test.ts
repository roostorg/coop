/**
 * Integration test for #339: end-to-end item submission.
 *
 * Submits items via POST /api/v1/items/async and POST /api/v1/content against
 * a real running stack (Postgres, Scylla, ClickHouse, Redis) and asserts they
 * land in Scylla (item_submission_by_thread) and, for /items, ClickHouse
 * (CONTENT_API_REQUESTS).
 *
 * Run with: pnpm run test:integ
 * Requires: `pnpm run up && pnpm run db:update`
 */
import { ScalarTypes } from '@roostorg/coop-types';
import { uid } from 'uid';
import { vi } from 'vitest';

import { getSyntheticThreadId } from '../../routes/items/submitItems.js';
import { jsonParse } from '../../utils/encoding.js';
import createContentItemTypes from '../fixtureHelpers/createContentItemTypes.js';
import createOrg from '../fixtureHelpers/createOrg.js';
import {
  makeIntegrationServer,
  type IntegrationServer,
} from './setupIntegrationServer.js';
import { waitForItemInClickHouse, waitForItemInScylla } from './wait.js';

describe('Items submission (integration)', () => {
  const orgId = uid();
  let harness: IntegrationServer | undefined;
  let apiKey: string;
  let orgCleanup: (() => Promise<void>) | undefined;
  let itemTypeCleanup: (() => Promise<void>) | undefined;
  let itemTypeId: string;
  let itemTypeName: string;

  beforeAll(async () => {
    harness = await makeIntegrationServer();

    const orgFixture = await createOrg(
      {
        KyselyPg: harness.deps.KyselyPg,
        ModerationConfigService: harness.deps.ModerationConfigService,
        ApiKeyService: harness.deps.ApiKeyService,
      },
      orgId,
    );
    apiKey = orgFixture.apiKey;
    orgCleanup = orgFixture.cleanup;

    const itemTypeFixture = await createContentItemTypes({
      moderationConfigService: harness.deps.ModerationConfigService,
      orgId,
      extra: {
        fields: [
          {
            name: 'text',
            type: ScalarTypes.STRING,
            required: true,
            container: null,
          },
        ],
      },
    });
    itemTypeId = itemTypeFixture.itemTypes[0].id;
    itemTypeName = itemTypeFixture.itemTypes[0].name;
    itemTypeCleanup = itemTypeFixture.cleanup;
  }, 60_000);

  afterAll(async () => {
    // Guard each step so a failure in `beforeAll` doesn't trigger a second,
    // misleading "X is not a function" error here that masks the root cause.
    try {
      await itemTypeCleanup?.();
      await orgCleanup?.();
    } finally {
      await harness?.shutdown();
    }
  }, 30_000);

  test('submitted item lands in Scylla and ClickHouse', async () => {
    if (!harness) throw new Error('harness was not initialized');
    const itemId = uid();

    await harness.request
      .post('/api/v1/items/async')
      .set('x-api-key', apiKey)
      .send({
        items: [
          { id: itemId, typeId: itemTypeId, data: { text: 'hello integ' } },
        ],
      })
      .expect(202);

    const scyllaRow = await waitForItemInScylla(harness.deps, {
      orgId,
      itemIdentifier: { id: itemId, typeId: itemTypeId },
    });
    expect(scyllaRow).toBeDefined();
    expect(scyllaRow.org_id).toBe(orgId);

    const chRow = await waitForItemInClickHouse(harness.deps, {
      orgId,
      itemIdentifier: { id: itemId, typeId: itemTypeId },
    });
    expect(chRow).toBeDefined();
  }, 60_000);

  test('item submitted to /content is in Scylla before rules run', async () => {
    if (!harness) throw new Error('harness was not initialized');
    const { ItemInvestigationService, RuleEngine, Scylla } = harness.deps;
    const itemId = uid();
    const itemIdentifier = { id: itemId, typeId: itemTypeId };

    // Read the base table by partition key: the item_identifier index is
    // updated asynchronously, so it could miss a row that was just written.
    const readStoredRows = async () =>
      Scylla.select({
        from: 'item_submission_by_thread',
        select: '*',
        where: [
          ['org_id', '=', orgId],
          ['synthetic_thread_id', '=', getSyntheticThreadId(itemIdentifier)],
        ],
      }).then((rows) =>
        rows.filter((row) => row.item_identifier.id === itemId),
      );

    const insertItem = ItemInvestigationService.insertItem.bind(
      ItemInvestigationService,
    );
    const runEnabledRules = RuleEngine.runEnabledRules.bind(RuleEngine);
    let insertCalls = 0;
    let rowsWhenRulesRan: Awaited<ReturnType<typeof readStoredRows>> = [];

    try {
      // Delay the write so that rules starting before it completes (e.g. an
      // insert that isn't awaited) can't see the row.
      vi.spyOn(ItemInvestigationService, 'insertItem').mockImplementation(
        async (...args) => {
          insertCalls += 1;
          await new Promise((resolve) => setTimeout(resolve, 200));
          return insertItem(...args);
        },
      );
      vi.spyOn(RuleEngine, 'runEnabledRules').mockImplementation(
        async (...args) => {
          if (args[0].itemId === itemId) {
            rowsWhenRulesRan = await readStoredRows();
          }
          return runEnabledRules(...args);
        },
      );

      await harness.request
        .post('/api/v1/content')
        .set('x-api-key', apiKey)
        .send({
          contentId: itemId,
          contentType: itemTypeName,
          content: { text: 'hello integ' },
          sync: true,
        })
        .expect(200);
    } finally {
      vi.restoreAllMocks();
    }

    // The route must go through the delayed insert for this test to mean
    // anything.
    expect(insertCalls).toBe(1);
    expect(rowsWhenRulesRan).toHaveLength(1);
    expect(rowsWhenRulesRan[0].item_type_name).toBe(itemTypeName);
    expect(jsonParse(rowsWhenRulesRan[0].item_data)).toEqual({
      text: 'hello integ',
    });
  }, 60_000);

  test('item submitted to /content without sync lands in Scylla', async () => {
    if (!harness) throw new Error('harness was not initialized');
    const itemId = uid();

    await harness.request
      .post('/api/v1/content')
      .set('x-api-key', apiKey)
      .send({
        contentId: itemId,
        contentType: itemTypeName,
        content: { text: 'hello async' },
      })
      .expect(202);

    const scyllaRow = await waitForItemInScylla(harness.deps, {
      orgId,
      itemIdentifier: { id: itemId, typeId: itemTypeId },
    });
    expect(scyllaRow.org_id).toBe(orgId);
    expect(jsonParse(scyllaRow.item_data)).toEqual({ text: 'hello async' });
  }, 60_000);
});
