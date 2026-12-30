import { defineConfig } from "playwright/test";

const port = Number(process.env.TEST_APP_PORT ?? 3310);
const controlPort = Number(process.env.TEST_APP_CONTROL_PORT ?? 3311);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "tests/browser",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  retries: 1,
  failOnFlakyTests: true,
  timeout: 30_000,
  globalTimeout: 5 * 60 * 1000,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    channel: process.env.CI ? undefined : (process.env.PLAYWRIGHT_CHANNEL || "chrome"),
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tools/test-app.mjs --port ${port} --control-port ${controlPort}`,
    url: `${baseURL}/about`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
