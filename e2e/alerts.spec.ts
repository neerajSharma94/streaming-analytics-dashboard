import { expect, test } from '@playwright/test';
import { login, sendEvents } from './helpers';

test('create an alert rule and see it trigger', async ({ page }) => {
  const pid = await login(page);
  const event = `e2e_signal_${Date.now().toString(36)}`;
  const name = `E2E ${event}`;

  await page.goto(`/p/${pid}/alerts`);
  await page.getByRole('button', { name: 'New alert' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Of event').fill(event);
  await dialog.getByLabel('Window (min)').fill('1');
  await dialog.getByRole('combobox', { name: 'Is', exact: true }).selectOption('gt');
  await dialog.getByLabel('Value').fill('5');
  await dialog.getByLabel('Cooldown (min)').fill('0');
  await dialog.getByRole('button', { name: 'Create alert' }).click();
  await expect(dialog).toBeHidden();

  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('OK', { timeout: 90_000 });

  // Push the metric over the threshold. Rules evaluate on complete minutes,
  // so this can take up to a minute plus one evaluation interval.
  await sendEvents(event, 30);
  await expect(row).toContainText('Firing', { timeout: 120_000 });

  // The firing shows up in history and as an in-app notification.
  await expect(page.getByTestId('alert-history')).toContainText(name);
  await expect(page.locator('.bell-count')).toBeVisible();
});
