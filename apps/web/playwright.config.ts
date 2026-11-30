import { defineConfig, devices } from '@playwright/test'
import { SUPERVISOR } from './e2e/helpers'

const PORT = 3100
const { port: SUPERVISOR_PORT, token: SUPERVISOR_TOKEN } = SUPERVISOR

export default defineConfig({
  testDir: './e2e',
  // One server on one embedded database: run serially so tests don't race on order numbers.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // The admin's phone, tablet and touch layouts, in the engines those devices ship. They run
    // after the desktop project, which sets the site up.
    ...[
      'iPhone SE',
      'iPhone 15',
      'Pixel 7',
      'Pixel 7 landscape',
      'iPad Pro 11',
      'iPad Pro 11 landscape',
    ].map((device) => ({
      name: device,
      use: { ...devices[device] },
      testMatch: 'responsive.spec.ts',
      dependencies: ['chromium'],
    })),
  ],
  webServer: [
    // Stands in for `cms serve`, which the site reports updates through.
    {
      command: 'node e2e/fake-supervisor.mjs',
      url: `http://127.0.0.1:${SUPERVISOR_PORT}/health`,
      reuseExistingServer: false,
      env: {
        FAKE_SUPERVISOR_PORT: String(SUPERVISOR_PORT),
        CMS_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN,
      },
    },
    {
      // A fresh database, uploads and mail each run, so the first visit sets the site up.
      command: `node e2e/fresh-data.mjs && pnpm build && pnpm start --port ${PORT}`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
      env: {
        CMS_DATA_DIR: '.data/e2e',
        CMS_UPLOADS_DIR: '.data/e2e-uploads',
        MAIL_FILE_DIR: '.data/e2e-mail',
        DATABASE_URL: '',
        // Where the Library fixture's test bucket signs its upload addresses to.
        LIBRARY_ORIGIN: `http://localhost:${PORT}`,
        // Courier's key stays unset, so its notice shows.
        COURIER_API_KEY: '',
        CMS_SUPERVISOR_URL: `http://127.0.0.1:${SUPERVISOR_PORT}`,
        CMS_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN,
        // The webhooks test's receiver listens on this machine, which a site refuses otherwise.
        CMS_ALLOW_PRIVATE_ADDRESSES: '1',
        // The fake supervisor stands in for npm's search, so the tests need no network.
        CMS_PLUGIN_SEARCH_URL: `http://127.0.0.1:${SUPERVISOR_PORT}/search`,
      },
    },
  ],
})
