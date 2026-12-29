import { expect, test } from '@playwright/test';
import { login } from './helpers';

test('every main screen renders without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const pid = await login(page);
  const screens: [string, RegExp][] = [
    ['overview', /Overview/],
    ['dashboards', /Dashboards/],
    ['breakdowns', /Breakdowns/],
    ['funnels', /Funnels/],
    ['retention', /Retention/],
    ['explorer', /Events/],
    ['sessions', /Sessions/],
    ['alerts', /Alerts/],
    ['system', /System health/],
    ['settings', /Settings/],
  ];
  for (const [path, heading] of screens) {
    await page.goto(`/p/${pid}/${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  }
  expect(errors).toEqual([]);
});

test('a shared dashboard link opens read-only without signing in', async ({ page, browser }) => {
  const pid = await login(page);
  await page.goto(`/p/${pid}/dashboards`);
  await page.getByRole('link', { name: /Growth overview/ }).click();
  await page.getByRole('button', { name: /^Share(d)?$/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Share dashboard' });
  const create = dialog.getByRole('button', { name: 'Create share link' });
  if (await create.isVisible()) await create.click();
  const url = await dialog.getByLabel('Share link').inputValue();
  expect(url).toMatch(/\/share\//);

  const anon = await browser.newContext();
  const shared = await anon.newPage();
  await shared.goto(url);
  await expect(shared.getByRole('heading', { name: 'Growth overview' })).toBeVisible();
  await expect(shared.locator('.card').first()).toBeVisible();
  await expect(shared.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await anon.close();
});
