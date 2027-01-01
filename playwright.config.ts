import { defineConfig, devices } from "@playwright/test";

const port = process.env.E2E_HTTP_PORT ?? "8090";
const domain = process.env.E2E_BASE_DOMAIN ?? "localhost";

export default defineConfig({
  testDir: "e2e",
  // Os roteiros mais longos passam de 30 s quando a máquina está ocupada.
  timeout: 60_000,
  expect: { timeout: 7_000 },
  workers: 3,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    // Localmente usa o Chrome instalado. No CI, o Chromium do Playwright.
    channel: process.env.CI ? undefined : "chrome",
    baseURL: `http://app.${domain}:${port}`,
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    trace: "retain-on-failure",
    // Domínios próprios de teste. O .test nunca existe na internet.
    launchOptions: { args: ["--host-resolver-rules=MAP *.test 127.0.0.1"] },
  },
});
