// Visual QA helper: logs in as the demo user and screenshots every main
// screen. Usage: node scripts/screenshots.mjs [outDir] [--mobile] [--dark]
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const args = process.argv.slice(2);
const outDir = args.find((a) => !a.startsWith('--')) ?? 'docs/screenshots';
const mobile = args.includes('--mobile');
const dark = args.includes('--dark');
const base = process.env.WEB_URL ?? 'http://localhost:3400';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome' });
const context = await browser.newContext({
  viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  deviceScaleFactor: mobile ? 2 : 1,
  colorScheme: dark ? 'dark' : 'light',
});
const page = await context.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(`${base}/login`);
await page.screenshot({ path: `${outDir}/login.png` });
await page.getByRole('button', { name: /sign in/i }).click();
await page.waitForURL(/\/p\/\d+\/overview/);
const pid = page.url().match(/\/p\/(\d+)/)[1];

const screens = (process.env.SCREENS ?? 'overview,dashboards,breakdowns,funnels,retention,explorer,sessions,alerts,system,settings').split(',');
for (const s of screens) {
  await page.goto(`${base}/p/${pid}/${s}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(Number(process.env.SETTLE_MS ?? 2500));
  const suffix = mobile ? '-mobile' : dark ? '-dark' : '';
  await page.screenshot({ path: `${outDir}/${s}${suffix}.png`, fullPage: process.env.FULL === '1' });
}
if (errors.length) console.log('console errors:\n' + [...new Set(errors)].join('\n'));
await browser.close();
