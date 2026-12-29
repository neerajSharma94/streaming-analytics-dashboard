import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';

export const INGEST_URL = process.env.INGEST_URL ?? 'http://localhost:8400';
export const STOREFRONT_KEY = process.env.DEMO_STOREFRONT_KEY ?? 'dl_live_demo_storefront_local_only';

export async function login(page: Page): Promise<number> {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/p\/\d+\/overview/);
  return Number(page.url().match(/\/p\/(\d+)\//)![1]);
}

/** Run the real traffic generator (from source) for a while. */
export function startGenerator(args: string[]): ChildProcess {
  const root = resolve(import.meta.dirname, '..');
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/generator/src/index.ts', '--ingest-url', INGEST_URL, '--control-port', '0', '--quiet', ...args], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return child;
}

export async function readNumber(page: Page, testId: string): Promise<number> {
  const text = await page.getByTestId(testId).textContent();
  return Number((text ?? '').replace(/[^\d.]/g, ''));
}

export async function sendEvents(name: string, count: number, distinctPrefix = 'e2e'): Promise<void> {
  const events = Array.from({ length: count }, (_, i) => ({ event: name, anonymousId: `${distinctPrefix}-${i % 5}`, properties: { i } }));
  const res = await fetch(`${INGEST_URL}/v1/batch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${STOREFRONT_KEY}` },
    body: JSON.stringify({ batch: events }),
  });
  expect(res.status).toBe(202);
}
