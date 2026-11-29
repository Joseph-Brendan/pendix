import path from "node:path"

const WEB_PORT = 4473
const API_PORT = 4401

export default {
  testDir: "./tests/web",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: "retain-on-failure",
    viewport: { width: 1280, height: 900 },
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: [
    {
      command: "bun test/helpers/e2e-server.ts",
      cwd: path.resolve(import.meta.dirname, "../apps/cloud"),
      url: `http://127.0.0.1:${API_PORT}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...process.env,
        E2E_API_PORT: String(API_PORT),
        E2E_WEB_URL: `http://127.0.0.1:${WEB_PORT}`,
      },
    },
    {
      command: `./node_modules/.bin/vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      cwd: path.resolve(import.meta.dirname, "../apps/web"),
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...process.env,
        VITE_API_URL: `http://127.0.0.1:${API_PORT}`,
      },
    },
  ],
}
