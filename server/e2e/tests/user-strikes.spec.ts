import { expect, test } from '../fixtures/coop.js';

test('strike bars remain visible after visiting Proactive Rules', async ({
  page,
  seed,
  deps,
}) => {
  const admin = await seed.orgWithAdmin();
  for (const [index, strikes] of [1, 1, 3].entries()) {
    await deps.UserStrikeService.applyUserStrike(
      admin.orgId,
      { id: `user-${index}`, typeId: 'user' },
      'policy',
      strikes,
    );
  }

  await seed.login(page, admin);
  await page.goto('/dashboard/rules/proactive');
  await expect(page.getByRole('button', { name: 'Create Rule' })).toBeVisible();
  await page.getByRole('link', { name: 'User Strikes' }).click();
  await page.getByRole('tab', { name: 'Analytics' }).click();

  await expect(
    page.locator('.recharts-bar-rectangle path:visible'),
  ).toHaveCount(2);
});
