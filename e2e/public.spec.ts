import { arenaUrl, expect, expectFitsPhone, requestArena, test } from "./support";

test("dois endereços mostram arenas diferentes", async ({ page }) => {
  // Outro roteiro edita e publica o título da Arena Alpha ao mesmo tempo. O da Beta é o padrão.
  for (const [slug, name, title] of [
    ["arenaalpha", "Arena Alpha", /^(?!.*Arena Beta)./],
    ["arenabeta", "Arena Beta", /Arena Beta/],
  ] as const) {
    const response = await page.goto(arenaUrl(slug));
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
    await expect(page).toHaveTitle(title);
    await expectFitsPhone(page);
  }
});

test("cabeçalho forjado não troca a arena", async ({ request }) => {
  const forged = {
    "X-Tenant-Host": "arenaalpha.localhost",
    "X-Forwarded-Host": "arenaalpha.localhost",
  };
  const page = await requestArena(request, "arenabeta", "/", forged);
  expect(await page.text()).toContain("Arena Beta");
  const api = await requestArena(request, "arenabeta", "/api/public/site", forged);
  expect((await api.json()).slug).toBe("arenabeta");
});

test("endereço desconhecido é 404 e não cita arena nenhuma", async ({ page }) => {
  const response = await page.goto(arenaUrl("nao-existe"));
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Página não encontrada");
});

test("endereço de arena não alcança o painel nem o console", async ({ request }) => {
  for (const path of [
    "/api/v1/me",
    "/api/platform/tenants",
    "/api/internal/x",
    "/api/openapi.json",
  ])
    expect((await requestArena(request, "arenaalpha", path)).status(), path).toBe(404);
});
