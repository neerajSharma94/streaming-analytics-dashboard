import { defineConfig, devices } from '@playwright/test';

// The suite runs against a live stack (`docker compose up`): web on 3400,
// ingest on 8400. Locally it uses the installed Chrome; CI uses Playwright's Chromium.
export default defineConfig({
  testDir: './e2e',
  // e2e/demo targets the static demo build; see playwright.demo.config.ts.
  testIgnore: ['demo/**'],
  timeout: 150_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.WEB_URL ?? 'http://localhost:3400',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chrome',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}) },
    },
  ],
});
