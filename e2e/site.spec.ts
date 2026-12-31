import {
  arenaUrl,
  certificateNames,
  dns,
  expect,
  expectAccessible,
  expectFitsPhone,
  linkFromEmail,
  login,
  ownUrl,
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

// CA-03: o domínio próprio abre a arena certa por HTTPS, e o subdomínio leva até ele.
test("a arena usa um domínio próprio, do cadastro ao HTTPS", async ({ page, browser, request }) => {
  test.setTimeout(150_000);
  const host = "www.quadrasgamma.test";
  await login(page, owner);
  await page.getByRole("link", { name: "Configurações" }).click();
  const tabs = page.getByRole("navigation", { name: "Configurações" });
  await tabs.getByRole("link", { name: "Domínio" }).click();
  await page.getByRole("link", { name: "Ligar em Módulos" }).click();
  const module = page.getByRole("switch", { name: "Domínio próprio" });
  await module.click();
  await expect(module).toBeChecked();
  await tabs.getByRole("link", { name: "Domínio" }).click();
  await expectAccessible(page);

  const field = page.getByLabel("Domínio da arena");
  const add = page.getByRole("button", { name: "Adicionar domínio" });
  await field.fill("outra.localhost");
  await add.click();
  await expect(page.getByText(/Este endereço é do QuadraAI/)).toBeVisible();
  await field.fill("https://quadrasgamma.test/inicio");
  await add.click();
  const records = page.getByRole("list", { name: `Registros do DNS de ${host}` });
  await expect(records.getByRole("listitem")).toHaveCount(3);
  await expect(records.getByText("Falta")).toHaveCount(3);
  await expectAccessible(page);
  await expectFitsPhone(page);

  const proof = await records.getByText(/^quadraai-verify=/).textContent();
  const ip = await records.getByText(/^[\d.]+$/).textContent();
  await dns("set-txt", { host: "_quadraai-verify.quadrasgamma.test.", value: proof });
  await dns("add-a", { host: `${host}.`, addresses: ["192.0.2.1"] });
  const check = page.getByRole("button", { name: "Conferir agora" });
  await check.click();
  await expect(page.getByText(/Hoje ele leva a 192.0.2.1/)).toBeVisible();
  expect((await request.get(ownUrl("127.0.0.1"), { headers: { Host: host } })).status()).toBe(404);

  await dns("clear-a", { host: `${host}.` });
  await dns("add-a", { host: "dominios.localhost.", addresses: [ip] });
  await dns("set-cname", { host: `${host}.`, target: "dominios.localhost." });
  await dns("add-a", { host: "quadrasgamma.test.", addresses: [ip] });
  // O script de certificados passa a cada 5 segundos neste ambiente.
  const primary = page.getByRole("button", { name: "Usar como principal" });
  await expect(async () => {
    if (await check.isEnabled({ timeout: 500 })) await check.click();
    await expect(primary).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 100_000 });
  await primary.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Usar como principal" }).click();
  await expect(dialog).toBeHidden();
  await page.getByText("Ver registros do DNS").click();
  await expect(records.getByText("Certo")).toHaveCount(3);
  await expectAccessible(page);
  await expectFitsPhone(page);

  // A autoridade de testes não é confiável para o navegador, mas o certificado é deste endereço.
  const visitor = await browser.newContext({ ignoreHTTPSErrors: true });
  const visit = await visitor.newPage();
  const secure = await visit.goto(ownUrl(host, "https"));
  expect(secure?.status()).toBe(200);
  expect(secure?.headers()["strict-transport-security"]).toBe("max-age=2592000");
  expect(await certificateNames(host)).toBe(`DNS:${host}`);
  await expect(visit.getByRole("heading", { level: 1 })).toHaveText("Arena Gamma");
  await expect(visit.goto(ownUrl("www.desconhecido.test", "https"))).rejects.toThrow(/ERR_/);
  await visitor.close();

  for (const other of [`arenagamma.localhost`, "quadrasgamma.test"]) {
    const moved = await request.get(`${ownUrl("127.0.0.1")}robots.txt?a=1`, {
      headers: { Host: other },
      maxRedirects: 0,
    });
    expect([moved.status(), moved.headers().location]).toEqual([
      301,
      `${ownUrl(host)}robots.txt?a=1`,
    ]);
  }

  await page.getByRole("button", { name: `Remover ${host}` }).click();
  await dialog.getByRole("button", { name: "Remover domínio" }).click();
  await expect(page.getByText(host)).toHaveCount(0);
  await page.goto(site);
  await expect(page).toHaveURL(site);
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
