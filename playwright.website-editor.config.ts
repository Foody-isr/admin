import { defineConfig, devices } from "@playwright/test";

// Tailwind loads its TypeScript config through its own loader, including on Node 23+.
const nodeOptions = [
  process.env.NODE_OPTIONS,
  Number(process.versions.node.split(".")[0]) >= 23 ? "--no-experimental-strip-types" : "",
].filter(Boolean).join(" ");
const apiPort = Number(process.env.FOODY_WEBSITE_EDITOR_API_PORT || 18081);
const apiOrigin = `http://127.0.0.1:${apiPort}`;

// The fixture holds all draft/publication writes in memory.
export default defineConfig({
  testDir: "./tests/website-editor",
  testMatch: ["catering-access.spec.ts", "checkout-fields.spec.ts", "campaign-editor.spec.ts", "item-modal.spec.ts", "receipt-editor.spec.ts", "footer-recovery.spec.ts", "order-service-colors.spec.ts", "order-typography.spec.ts", "order-list-styles.spec.ts", "category-menu.spec.ts", "menu-tabs.spec.ts", "mobile-menu-layout.spec.ts", "video-upload.spec.ts", "video-carousel.spec.ts", "text-image-backgrounds.spec.ts", "text-section-dimensions.spec.ts", "draft-concurrency.spec.ts", "mobile-experience.spec.ts", "main-logo.spec.ts"],
  outputDir: "test-results/website-editor",
  workers: 1,
  projects: process.env.FOODY_MENU_LAYOUT === "1" ? [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ] : undefined,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3003",
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 15_000,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node tests/redesign/website-editor-server.mjs",
      port: apiPort,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: process.env.FOODY_WEB_PREVIEW_PRODUCTION === "1"
        ? "npx next start --port 3000"
        : "npx next dev --port 3000",
      cwd: process.env.FOODY_WEB_DIR || "../foodyweb",
      port: 3000,
      reuseExistingServer: !process.env.CI,
      env: {
        NODE_OPTIONS: nodeOptions,
        NEXT_PUBLIC_API_BASE_URL: apiOrigin,
        NEXT_PUBLIC_ADMIN_ORIGIN: "http://localhost:3003",
      },
    },
    {
      command: process.env.FOODY_PREVIEW_PRODUCTION === "1"
        ? "npx next start --port 3003"
        : "npx next dev --port 3003",
      port: 3003,
      reuseExistingServer: !process.env.CI,
      env: {
        NODE_OPTIONS: nodeOptions,
        NEXT_PUBLIC_API_URL: apiOrigin,
        NEXT_PUBLIC_WEB_URL: "http://localhost:3000",
      },
    },
  ],
});
