import { defineConfig } from "@playwright/test";
import { BASE_URL } from "./containers.ts";

// CI uses the Chrome already on the runner; elsewhere CHROME_PATH names a Chromium. No browser is downloaded.
const executablePath = process.env["CHROME_PATH"];
const args = ["--no-proxy-server"];

export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  globalSetup: "./global-setup.ts",
  reporter: [["list"], ["html", { open: "never", outputFolder: "../playwright-report" }]],
  outputDir: "../test-results",
  use: {
    baseURL: BASE_URL, locale: "ja-JP", actionTimeout: 15_000, trace: "retain-on-failure", screenshot: "only-on-failure",
    ...(executablePath ? { launchOptions: { executablePath, args } } : { channel: "chrome", launchOptions: { args } }),
  },
});
