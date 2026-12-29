import { expect, test } from '@playwright/test';
import { login, readNumber, startGenerator } from './helpers';

test('live counters update while the generator sends traffic', async ({ page }) => {
  await login(page);
  await expect(page.locator('.live-badge.on')).toBeVisible();
  await expect(page.getByTestId('live-events-minute')).toBeVisible();
  // Let the first snapshot settle so we compare against a real baseline.
  await page.waitForTimeout(1500);
  const before = await readNumber(page, 'live-events-minute');

  const gen = startGenerator(['--profiles', 'storefront', '--rate', '60', '--duration', '25', '--seed', '42']);
  try {
    // The number is pushed over SSE: no reload, no polling from the page.
    await expect.poll(() => readNumber(page, 'live-events-minute'), { timeout: 30_000 }).toBeGreaterThan(before + 20);
    await expect.poll(() => readNumber(page, 'live-active-users'), { timeout: 15_000 }).toBeGreaterThan(0);
  } finally {
    gen.kill('SIGTERM');
  }
});

test('event explorer live tail shows new events as they arrive', async ({ page }) => {
  const pid = await login(page);
  await page.goto(`/p/${pid}/explorer`);
  await page.getByTestId('live-tail-toggle').check({ force: true });
  const gen = startGenerator(['--profiles', 'storefront', '--rate', '40', '--duration', '20', '--seed', '7']);
  try {
    await expect(page.locator('.new-dot').first()).toBeVisible({ timeout: 30_000 });
  } finally {
    gen.kill('SIGTERM');
  }
});
