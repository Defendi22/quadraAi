import {
  arenaUrl,
  expect,
  expectAccessible,
  expectFitsPhone,
  linkFromEmail,
  login,
  requestArena,
  test,
} from "./support";

// Só estes roteiros mudam a Arena Gamma. Rodam em ordem, e o último troca a senha da conta.
const owner = "dono@arenagamma.example.com";
const site = arenaUrl("arenagamma");

test("a arena publica a página, muda o que está no ar e tira do ar", async ({ page, request }) => {
  await login(page, owner);
  await page.getByRole("link", { name: "Página pública", exact: true }).click();
  const publish = page.getByRole("button", { name: "Publicar página" });
  await publish.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText(/Ainda falta preencher: Contato e cidade/)).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Publicar" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Preencha a cidade");
  await dialog.getByRole("button", { name: "Cancelar" }).click();

  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel("WhatsApp").fill("92 98765-4321");
  await page.getByLabel("Cidade").fill("Manaus");
  await page.getByLabel("Estado").selectOption("AM");
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Página pública", exact: true }).click();
  await publish.click();
  await dialog.getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText(/Ela está no ar/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Abrir a página" })).toHaveAttribute(
    "href",
    site.replace(/\/$/, ""),
  );
  await expectAccessible(page);
  await expectFitsPhone(page);

  const tabs = page.getByRole("navigation", { name: "Página pública" });
  await tabs.getByRole("link", { name: "Identidade" }).click();
  await page.getByLabel("Cor principal", { exact: true }).fill("#123c69");
  await page.getByRole("button", { name: "Salvar identidade" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();

  // Quem visita: a página inteira vem do servidor, com as cores da arena e sem script.
  const visit = await page.goto(site);
  expect(visit?.status()).toBe(200);
  expect(visit?.headers()["x-robots-tag"]).toBeUndefined();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Arena Gamma");
  await expect(page.getByRole("link", { name: "Chamar no WhatsApp" })).toHaveCSS(
    "background-color",
    "rgb(18, 60, 105)",
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", site);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Gamma/);
  expect(await page.locator("script:not([type='application/ld+json'])").count()).toBe(0);
  const data = JSON.parse((await page.locator("script").textContent()) ?? "");
  expect(data).toMatchObject({ "@type": "SportsActivityLocation", telephone: "+5592987654321" });
  await expectAccessible(page);
  await expectFitsPhone(page);

  const robots = await (await requestArena(request, "arenagamma", "/robots.txt")).text();
  expect(robots).toContain(`Sitemap: ${site}sitemap.xml`);
  const sitemap = await (await requestArena(request, "arenagamma", "/sitemap.xml")).text();
  expect(sitemap).toContain(`<loc>${site}</loc>`);
  expect((await requestArena(request, "arenabeta", "/sitemap.xml")).status()).toBe(404);

  const missing = await page.goto(`${site}nao-existe`);
  expect(missing?.status()).toBe(404);
  await expect(page.getByText("Este endereço não existe no site de Arena Gamma.")).toBeVisible();
  await expectFitsPhone(page);
  await page.getByRole("link", { name: "Ir para o início" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Arena Gamma");

  // Uma mudança salva aparece na visita seguinte.
  await page.goto("/t/arenagamma/pagina/busca");
  await page.getByLabel("Título").fill("Quadras em Manaus");
  await page.getByRole("button", { name: "Salvar busca" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await page.goto(site);
  await expect(page).toHaveTitle("Quadras em Manaus");

  await page.goto("/t/arenagamma/pagina");
  await page.getByRole("button", { name: "Tirar do ar" }).click();
  await dialog.getByRole("button", { name: "Tirar do ar" }).click();
  await expect(publish).toBeVisible();
  const gone = await page.goto(site);
  expect(gone?.headers()["x-robots-tag"]).toBe("noindex");
  await expect(page.getByText(/Em breve/)).toBeVisible();
  await expect(page.getByText("WhatsApp")).toHaveCount(0);
});

test("esqueci a senha: o link troca a senha e só vale uma vez", async ({ page }) => {
  const email = "dono@arenagamma.example.com";
  const started = Date.now();
  await page.goto("/esqueci-a-senha");
  await page.getByLabel("E-mail").fill(email);
  await page.getByRole("button", { name: "Enviar link" }).click();
  await expect(page.getByRole("heading", { name: "Confira seu e-mail" })).toBeVisible();

  const link = await linkFromEmail(email, "/nova-senha", started);
  await page.goto(link);
  await page.getByLabel("Nova senha").fill("outra-senha-boa-91");
  await page.getByRole("button", { name: "Salvar senha" }).click();
  await expect(page.getByText("Senha alterada.")).toBeVisible();

  await login(page, email, "outra-senha-boa-91");
  await expect(page.getByRole("heading", { name: "Arena Gamma" })).toBeVisible();

  await page.goto("about:blank");
  await page.goto(link);
  await page.getByLabel("Nova senha").fill("mais-uma-senha-77");
  await page.getByRole("button", { name: "Salvar senha" }).click();
  await expect(page.getByRole("alert")).toContainText("expirou ou já foi usado");
});
