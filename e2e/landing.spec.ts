import { expect, expectAccessible, expectFitsPhone, login, test } from "./support";

const owner = "dono@arenaalpha.example.com";

test("a arena monta a página e vê o resultado antes de salvar", async ({ page }) => {
  await login(page, owner);
  await page.getByRole("link", { name: "Página pública", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Página pública", level: 1 })).toBeVisible();
  const site = page.frameLocator('iframe[title="Prévia da página pública"]');
  await expect(site.getByRole("heading", { level: 1 })).toBeVisible();
  // O CSS e as letras da página chegam ao documento da prévia, com a CSP do painel.
  const font = await site
    .getByRole("heading", { level: 1 })
    .evaluate((heading) => getComputedStyle(heading).fontFamily);
  expect(font).not.toMatch(/Times/);
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page
    .getByRole("button", { name: /^Perguntas frequentes/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { name: "Perguntas frequentes", level: 2 })).toBeVisible();
  const question = `Tem vestiário? ${Date.now()}`;
  await page.getByRole("button", { name: "Adicionar pergunta" }).click();
  await page.getByLabel("Pergunta", { exact: true }).last().fill(question);
  await page.getByLabel("Resposta", { exact: true }).last().fill("Sim, com **chuveiro quente**.");
  await expect(site.getByText(question)).toBeInViewport();
  await page.getByRole("button", { name: "Salvar seção" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Pergunta", { exact: true }).last()).toHaveValue(question);
  await expectAccessible(page);
  await expectFitsPhone(page);

  // Desligada, sai da página; ligada, volta.
  await page.getByRole("link", { name: "Todas as seções" }).click();
  const toggle = page.getByRole("switch", { name: "Mostrar Perguntas frequentes" });
  const before = await toggle.isChecked();
  await toggle.click();
  await expect(toggle).toBeChecked({ checked: !before });
  await expect(site.getByText(question)).toHaveCount(before ? 0 : 1);
  await toggle.click();
  await expect(toggle).toBeChecked({ checked: before });
});

test("cores, letra e textos de busca", async ({ page }) => {
  await login(page, owner);
  await page.getByRole("link", { name: "Página pública", exact: true }).click();
  const tabs = page.getByRole("navigation", { name: "Página pública" });
  await tabs.getByRole("link", { name: "Identidade" }).click();
  await page.getByLabel("Cor principal", { exact: true }).fill("#7a1f3d");
  await page.getByLabel("Letra").selectOption("source-serif");
  const site = page.frameLocator('iframe[title="Prévia da página pública"]');
  await expect
    .poll(() =>
      site
        .getByRole("heading", { level: 1 })
        .evaluate((heading) => getComputedStyle(heading).fontFamily),
    )
    .toMatch(/Source Serif/);
  await page.getByRole("button", { name: "Salvar identidade" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Cor principal", { exact: true })).toHaveValue("#7a1f3d");
  await expectAccessible(page);
  await expectFitsPhone(page);

  await tabs.getByRole("link", { name: "Busca" }).click();
  await page.getByLabel("Título").fill("Quadras de areia em Santos");
  await expect(page.getByText("26 de 70 caracteres.")).toBeVisible();
  await page.getByRole("button", { name: "Salvar busca" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);
});

test("os links da prévia rolam a página sem sair do editor", async ({ page }) => {
  await login(page, owner);
  await page.getByRole("link", { name: "Página pública", exact: true }).click();
  await page.getByRole("radio", { name: "Computador" }).click();
  const site = page.frameLocator('iframe[title="Prévia da página pública"]');
  const link = site.locator('header a[href^="#"]').last();
  const target = (await link.getAttribute("href")) as string;
  await link.click();
  await expect(site.locator(target)).toBeInViewport();
  await expect(page).toHaveURL(/\/pagina$/);
});
