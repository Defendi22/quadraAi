import {
  arenaUrl,
  expect,
  expectAccessible,
  expectFitsPhone,
  linkFromEmail,
  login,
  PASSWORD,
  requestArena,
  test,
  totp,
} from "./support";

test("do cadastro da arena à suspensão e volta", async ({ page, browser }) => {
  test.setTimeout(75_000);
  const started = Date.now();
  const slug = `arena-${Date.now().toString(36)}`;
  const owner = `dono@${slug}.example.com`;

  await test.step("o console exige o segundo fator", async () => {
    await login(page, "super@quadraai.example.com");
    await expect(page.getByRole("heading", { name: "Confirme com o código" })).toBeVisible();
    await expectAccessible(page);
    await page.getByLabel("Código de 6 números").pressSequentially(totp());
    await expect(page.getByRole("heading", { name: "Arenas", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Arena Alpha" })).toBeVisible();
    await expectAccessible(page);
    await expectFitsPhone(page);
  });

  await test.step("a arena nova já tem endereço e aparece sem proprietário", async () => {
    await page.getByRole("link", { name: "Nova arena" }).click();
    await page.getByLabel("Nome da arena").fill("Arena Ponta a Ponta");
    await expect(page.getByLabel("Endereço")).toHaveValue("arena-ponta-a-ponta");
    await page.getByLabel("Endereço").fill(slug);
    await page.getByLabel("Plano").selectOption({ label: "Inicial" });
    await page.getByLabel("E-mail do proprietário").fill(owner);
    await expectAccessible(page);
    await expectFitsPhone(page);
    await page.getByRole("button", { name: "Criar arena" }).click();

    await expect(page.getByRole("heading", { name: "Arena Ponta a Ponta" })).toBeVisible();
    await expect(page.getByText("Sem proprietário")).toBeVisible();
    await expect(page.getByText(`Convite enviado para ${owner}`)).toBeVisible();
    expect((await requestArena(page.request, slug)).status()).toBe(200);
  });

  await test.step("o proprietário aceita o convite e entra", async () => {
    const context = await browser.newContext();
    const ownerPage = await context.newPage();
    await ownerPage.goto(await linkFromEmail(owner, "/convite", started));
    await expect(
      ownerPage.getByRole("heading", { name: "Convite para Arena Ponta a Ponta" }),
    ).toBeVisible();
    await expectAccessible(ownerPage);
    await ownerPage.getByLabel("Seu nome").fill("Pessoa Dona");
    await ownerPage.getByLabel("Crie uma senha").fill("senha-da-dona-42");
    await ownerPage.getByRole("button", { name: "Criar conta e aceitar" }).click();
    await expect(ownerPage.getByText("Convite aceito.")).toBeVisible();
    await ownerPage.getByLabel("E-mail").fill(owner);
    await ownerPage.getByLabel("Senha", { exact: true }).fill("senha-da-dona-42");
    await ownerPage.getByRole("button", { name: "Entrar" }).click();
    await expect(ownerPage.getByRole("heading", { name: "Arena Ponta a Ponta" })).toBeVisible();
    // Arena nova: só o horário já vem pronto, e o checklist leva ao resto.
    await expect(ownerPage.getByText("1 de 6 passos prontos")).toBeVisible();
    await expectAccessible(ownerPage);
    await expectFitsPhone(ownerPage);
    await ownerPage.getByRole("link", { name: "Escolher: Modalidades" }).click();
    await ownerPage
      .getByRole("button", { name: /Beach Tennis/i })
      .first()
      .click();
    await ownerPage.getByRole("link", { name: "Visão geral" }).click();
    await expect(ownerPage.getByText("2 de 6 passos prontos")).toBeVisible();
    await context.close();
  });

  await test.step("suspender pede motivo e senha, e tira a página do ar", async () => {
    await page.reload();
    await expect(page.getByText("1 proprietário ativo.")).toBeVisible();
    await page.getByRole("button", { name: "Suspender arena" }).click();
    const dialog = page.getByRole("dialog", { name: "Suspender Arena Ponta a Ponta?" });
    await dialog.getByLabel("Motivo").fill("Teste de ponta a ponta");
    await dialog.getByLabel("Sua senha").fill("senha-errada");
    await dialog.getByRole("button", { name: "Suspender Arena Ponta a Ponta" }).click();
    await expect(dialog.getByText("A senha não confere.")).toBeVisible();
    await expectAccessible(page);
    await dialog.getByLabel("Sua senha").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Suspender Arena Ponta a Ponta" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Suspensa", { exact: true })).toBeVisible();

    const visitor = await page.context().newPage();
    expect((await visitor.goto(arenaUrl(slug)))?.status()).toBe(503);
    await expect(visitor.getByRole("heading", { level: 1 })).toHaveText("Página fora do ar");
    await expect(visitor.locator("body")).not.toContainText(/suspens/i);
    await visitor.close();
  });

  await test.step("reativar devolve a página", async () => {
    await page.getByLabel("Motivo").fill("Teste concluído");
    await page.getByRole("button", { name: "Reativar arena" }).click();
    await expect(page.getByText("Arena reativada")).toBeVisible();
    expect((await requestArena(page.request, slug)).status()).toBe(200);
  });

  await test.step("busca e filtro ficam no endereço", async () => {
    await page.getByRole("link", { name: "Arenas" }).first().click();
    await page.getByLabel("Buscar arena").fill(slug);
    await expect(page).toHaveURL(new RegExp(`busca=${slug}`));
    await expect(page.getByRole("row")).toHaveCount(2);
    await page.getByRole("link", { name: /Suspensas/ }).click();
    await expect(page.getByText(`Nada encontrado para "${slug}"`)).toBeVisible();
    await page.getByRole("button", { name: "Ver todas" }).click();
    await expect(page.getByRole("link", { name: "Arena Beta" })).toBeVisible();
  });
});
