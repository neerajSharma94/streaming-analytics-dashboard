import { defineConfig, devices } from '@playwright/test';

// Smoke test for the static GitHub Pages demo (`npm run build:demo -w @driftline/web`).
// It serves the demo build with `vite preview` under the Pages base path. Point
// DEMO_URL at a deployed copy to check that instead.
const base = '/streaming-analytics-dashboard/';
const external = process.env.DEMO_URL;

export default defineConfig({
  testDir: './e2e/demo',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-demo' }]] : 'list',
  use: {
    baseURL: external ?? `http://localhost:3401${base}`,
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
  webServer: external
    ? undefined
    : {
        command: 'npm run preview:demo -w @driftline/web',
        url: `http://localhost:3401${base}`,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      },
});
