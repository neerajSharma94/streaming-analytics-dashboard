import { expect, test, type Page } from '@playwright/test';

// Paths are relative to the demo's base URL (…/streaming-analytics-dashboard/).

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

async function openDemo(page: Page): Promise<void> {
  await page.goto('./');
  await page.waitForURL(/\/p\/1\/overview$/);
  await expect(page.getByTestId('live-active-users')).not.toHaveText(/^\s*0?\s*$/);
}

async function setRole(page: Page, role: 'Owner' | 'Viewer'): Promise<void> {
  await page.getByRole('button', { name: /^Demo( controls)?/ }).click();
  await page.getByRole('radio', { name: role }).click();
  await page.keyboard.press('Escape');
}

test('signs in automatically and every screen renders with no console errors', async ({ page }) => {
  const errors = collectErrors(page);
  await openDemo(page);
  await expect(page.getByText('Live demo: runs entirely in your browser with simulated traffic.')).toBeVisible();
  await expect(page.locator('.time-chart canvas').first()).toBeVisible();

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
    await page.getByRole('link', { name: heading }).first().click();
    await expect(page).toHaveURL(new RegExp(`/p/1/${path}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  }
  // A deep link survives a full reload under the base path.
  await page.goto('p/1/funnels');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Funnels/);
  await expect(page.getByText(/users entered · .* converted overall/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('changes persist across reloads, the role switch hides edits, and reset restores the seed', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await openDemo(page);
  await page.goto('p/1/alerts');
  const rule = page.getByRole('row', { name: /Purchases dropped/ });
  await expect(rule).toBeVisible();
  await rule.getByRole('button', { name: 'Delete' }).click();
  await expect(rule).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Alerts/);
  await expect(page.getByText('Checkout errors spike').first()).toBeVisible();
  await expect(rule).toHaveCount(0);

  await expect(page.getByRole('button', { name: 'New alert' })).toBeVisible();
  await setRole(page, 'Viewer');
  await expect(page.getByRole('button', { name: 'New alert' })).toHaveCount(0);
  await setRole(page, 'Owner');
  await expect(page.getByRole('button', { name: 'New alert' })).toBeVisible();

  await page.getByRole('button', { name: /^Demo( controls)?/ }).click();
  await page.getByRole('button', { name: 'Reset demo data' }).click();
  // Reset clears the saved state and reloads the current page.
  await expect(page.getByRole('row', { name: /Purchases dropped/ })).toBeVisible();
});

test('a triggered traffic spike fires the anomaly alert', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: /^Demo( controls)?/ }).click();
  await page.getByRole('button', { name: /Traffic spike/ }).click();
  await expect(page.getByRole('status').filter({ hasText: /running/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.toast').filter({ hasText: 'Alert: Pageview traffic anomaly' }).first()).toBeVisible({ timeout: 150_000 });
});

test('a share link opens the dashboard read-only in another browser', async ({ page, browser }) => {
  await openDemo(page);
  await page.getByRole('link', { name: 'Dashboards' }).first().click();
  await page.getByRole('link', { name: /Growth overview/ }).click();
  await page.getByRole('button', { name: /^Share(d)?$/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Share dashboard' });
  const create = dialog.getByRole('button', { name: 'Create share link' });
  if (await create.isVisible()) await create.click();
  const url = await dialog.getByLabel('Share link').inputValue();
  expect(url).toMatch(/\/streaming-analytics-dashboard\/share\//);

  // A fresh context has none of this browser's saved state.
  const other = await browser.newContext();
  const shared = await other.newPage();
  await shared.goto(url);
  await expect(shared.getByRole('heading', { name: 'Growth overview' })).toBeVisible();
  await expect(shared.locator('.time-chart canvas').first()).toBeVisible();
  await expect(shared.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await other.close();
});
