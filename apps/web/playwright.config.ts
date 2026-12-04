import { defineConfig, devices } from "@playwright/test";

const E2E_DB = process.env.E2E_DATABASE_URL ?? "postgres://quickle:quickle@localhost:5432/quickle_e2e";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:5173", trace: "off" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "pnpm --filter @quickle/server exec tsx src/scripts/e2e-server.ts",
      url: "http://127.0.0.1:3000/api/health",
      reuseExistingServer: false,
      env: {
        NODE_ENV: "test",
        APP_URL: "http://localhost:5173",
        DATABASE_URL: E2E_DB,
        AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-0123456789",
        RATE_LIMIT: "off",
        LOG_LEVEL: "warn",
        PORT: "3000",
      },
    },
    {
      command: "pnpm exec vite --port 5173 --strictPort",
      url: "http://localhost:5173",
      reuseExistingServer: false,
    },
  ],
});
