import { expect, expectAccessible, expectFitsPhone, login, test } from "./support";

// Os arquivos rodam ao mesmo tempo, e courts.spec.ts muda as modalidades da Arena Alpha.
const owner = "dono@arenabeta.example.com";

test("a arena monta modalidades e estrutura a partir do catálogo", async ({ page }) => {
  await login(page, owner);
  const stamp = Date.now() % 100_000;

  await page.getByRole("link", { name: "Modalidades", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Modalidades", level: 1 })).toBeVisible();
  for (const name of ["Badminton", "Squash"]) {
    await page.getByRole("button", { name }).click();
    await expect(page.getByText(`${name}: na lista.`)).toBeAttached();
  }
  const own = `Peteca ${stamp}`;
  await page.getByRole("button", { name: "Criar outra modalidade" }).click();
  await page.getByLabel("Nome").fill(own);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Criar modalidade" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("button", { name: own, exact: true })).toBeVisible();

  await page.getByRole("button", { name: `Ordem de ${own}` }).click();
  await page.getByRole("menuitem", { name: "Mover para cima" }).click();
  const rows = page.getByRole("button", { name: /^Ordem de / });
  await expect(rows.last()).toHaveAccessibleName("Ordem de Squash");
  await page.reload();
  await expect(rows.last()).toHaveAccessibleName("Ordem de Squash");

  await page.getByRole("button", { name: own, exact: true }).click();
  await page.getByRole("switch", { name: "Modalidade ativa" }).click();
  await page.getByRole("button", { name: "Salvar modalidade" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Desativada")).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page.getByRole("link", { name: "Estrutura" }).click();
  await page.getByRole("button", { name: "Bicicletário" }).click();
  await page.getByRole("button", { name: "Bicicletário", exact: true }).click();
  await page.getByLabel("Descrição").fill("Ao lado da recepção");
  await page.getByRole("switch", { name: "Mostrar na página pública" }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Salvar item" }).click();
  await expect(page.getByText("Ao lado da recepção")).toBeVisible();
  await expect(page.getByText("Fora da página")).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await page.getByRole("button", { name: "Bicicletário", exact: true }).click();
  await page.getByRole("button", { name: "Apagar" }).click();
  await page.getByRole("button", { name: "Apagar item" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Ao lado da recepção")).toBeHidden();
});

test("a arena divulga um serviço com foto e depois arquiva", async ({ page }) => {
  await login(page, owner);
  await page.getByRole("link", { name: "Serviços" }).click();
  await page.getByRole("link", { name: "Novo serviço" }).click();
  const name = `Aula ${Date.now() % 100_000}`;
  await page.getByLabel("Nome").fill(name);
  await page.getByRole("radio", { name: "A partir de" }).click();
  await page.getByLabel("Preço", { exact: true }).fill("80");
  await page.getByLabel("Quando acontece").fill("Terças e quintas à noite");
  const picture = await page.screenshot();
  await page
    .getByLabel("Escolher foto")
    .setInputFiles({ name: "aula.png", mimeType: "image/png", buffer: picture });
  await page.getByLabel("O que a foto mostra").fill("Turma na areia");
  await page.getByRole("button", { name: "Enviar foto" }).click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 20_000 });
  await expectAccessible(page);
  await page.getByRole("button", { name: "Criar serviço" }).click();
  await expect(page.getByText("Serviço criado")).toBeVisible();
  await expect(page.getByAltText("Turma na areia")).toBeVisible();
  await expectFitsPhone(page);

  await page.getByRole("link", { name: "Serviços" }).first().click();
  await expect(page.getByText("Aula · Terças e quintas à noite")).toBeVisible();
  await expect(page.getByText("R$ 80,00")).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page.getByRole("link", { name }).click();
  await page.getByRole("button", { name: "Arquivar serviço" }).click();
  await page.getByRole("button", { name: `Arquivar ${name}` }).click();
  await expect(page).toHaveURL(/\/servicos$/);
  await expect(page.getByText(name)).toBeHidden();
});
