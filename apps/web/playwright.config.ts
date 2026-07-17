import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: process.env.CI ? [["html", { open: "never" }], ["list"]] : "list",
  use: {
    baseURL: "http://127.0.0.1:3200",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] }, grepInvert: /@mobile/ },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
  webServer: {
    command:
      "node apps/api/dist/src/index.js",
    cwd: path.resolve(import.meta.dirname, "../.."),
    url: "http://127.0.0.1:3200/api/health",
    timeout: 30_000,
    reuseExistingServer: !process.env.CI,
    env: {
      NODE_ENV: "development",
      WOX_TOKEN_KEY: "2222222222222222222222222222222222222222222222222222222222222222",
      WOX_DATABASE_PATH: "/tmp/wox-e2e.sqlite",
      WOX_PUBLIC_ORIGIN: "http://127.0.0.1:3200",
      WOX_ALLOWED_DEV_ORIGIN: "http://127.0.0.1:3200",
      WOX_PORT: "3200",
      WOX_X_MODE: "fixture",
    },
  },
});
