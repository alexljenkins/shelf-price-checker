import { defineConfig, devices } from '@playwright/test';

const endpoint = process.env.SHELF_TEST_URL;

export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  use: {
    ...devices['Pixel 7'],
    baseURL: endpoint || 'http://127.0.0.1:4178',
    channel: 'chrome',
  },
  webServer: endpoint ? undefined : {
    command: 'pnpm preview --host 127.0.0.1 --port 4178 --strictPort',
    url: 'http://127.0.0.1:4178',
    reuseExistingServer: false,
  },
});
