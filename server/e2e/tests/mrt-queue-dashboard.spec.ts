import { type Locator, type Page } from '@playwright/test';

import { expect, test, type Seeder } from '../fixtures/coop.js';

const shortDescription = 'Spam reports from the community';
const longDescription = `${shortDescription}, see https://example.com/moderation/guidelines/${'a1b2c3d4'.repeat(18)}`;

async function showQueueDescription(
  page: Page,
  seed: Seeder,
  description: string,
): Promise<Locator> {
  const admin = await seed.orgWithAdmin();
  await seed.createMrtQueue(admin, { description });
  await seed.login(page, admin);
  await page.goto('/dashboard/manual_review/queues');
  const text = page.getByText(description);
  await expect(text).toBeVisible();
  return text;
}

for (const viewportWidth of [1440, 375]) {
  const columnWidth = Math.min(320, viewportWidth * 0.7);

  test(`queue description column is ${columnWidth}px wide and wraps long URLs in a ${viewportWidth}px viewport`, async ({
    page,
    seed,
  }) => {
    await page.setViewportSize({ width: viewportWidth, height: 900 });

    const short = await showQueueDescription(page, seed, shortDescription);
    await expect
      .poll(async () => (await short.boundingBox())?.width)
      .toBeCloseTo(columnWidth, 0);

    // At min-content the description is as narrow as the table can make its
    // column, so this holds however much spare width the table has.
    const long = await showQueueDescription(page, seed, longDescription);
    const narrowest = await long.evaluate((el) => {
      el.style.setProperty('width', 'min-content');
      return el.getBoundingClientRect().width;
    });
    expect(narrowest).toBeLessThanOrEqual(columnWidth + 1);
  });
}
