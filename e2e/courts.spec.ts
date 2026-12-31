import { expect, expectAccessible, expectFitsPhone, login, test } from "./support";

test("a arena cadastra uma quadra com foto e define o preço da noite", async ({ page }) => {
  await login(page, "dono@arenaalpha.example.com");
  await page.getByRole("link", { name: "Quadras" }).click();
  await expect(page.getByRole("heading", { name: "Quadras", level: 1 })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("link", { name: "Nova quadra" }).click();

  const name = `Areia ${Date.now() % 100_000}`;
  await page.getByLabel("Nome").fill(name);
  await page.getByRole("button", { name: "Trazer do catálogo" }).click();
  const item = page.getByRole("menuitem").first();
  const modality = (await item.textContent()) ?? "";
  await item.click();
  await expect(page.getByRole("button", { name: modality, pressed: true })).toBeVisible();
  await page.getByLabel("Preço base").fill("90");

  // A foto vai do navegador ao armazenamento, com a CSP e o CORS de verdade.
  const picture = await page.screenshot();
  await page
    .getByLabel("Escolher foto")
    .setInputFiles({ name: "quadra.png", mimeType: "image/png", buffer: picture });
  await expect(page.getByAltText("Prévia da foto escolhida")).toBeVisible();
  await page.getByLabel("O que a foto mostra").fill("Quadra de areia vista de cima");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Enviar foto" }).click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 20_000 });
  const photo = page.getByAltText("Quadra de areia vista de cima");
  await expect(photo).toBeVisible();

  await page.getByRole("button", { name: "Criar quadra" }).click();
  await expect(page.getByText("Quadra criada")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Nome")).toHaveValue(name);
  await expect(page.getByLabel("Preço base")).toHaveValue("90,00");
  await photo.scrollIntoViewIfNeeded();
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page.getByRole("link", { name: "Preços" }).first().click();
  await page.getByLabel("Quadra", { exact: true }).selectOption({ label: name });
  await expect(page.getByText(`${name} custa R$ 90 por hora em toda a semana.`)).toBeVisible();
  await page.getByRole("button", { name: "Nova regra" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Nome").fill("Noite de teste");
  await sheet.getByLabel("Preço", { exact: true }).fill("130");
  await sheet.getByRole("button", { name: "Todos" }).click();
  await sheet.getByLabel("Quadra").selectOption({ label: name });
  await expectAccessible(page);
  await sheet.getByRole("button", { name: "Criar regra" }).click();
  await expect(sheet).toBeHidden();

  await expect(page.getByText(`${name} vai de R$ 90 a R$ 130 por hora`)).toBeVisible();
  // Metade antes e metade depois das 18:00: (90 + 130) / 2.
  await page.getByLabel("Início").fill("17:30");
  await expect(page.getByText("R$ 110,00", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page
    .getByRole("button", { name: /Noite de teste\. Abrir a regra/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Apagar" }).click();
  await page.getByRole("button", { name: "Apagar regra" }).click();
  await expect(page.getByText(`${name} custa R$ 90 por hora em toda a semana.`)).toBeVisible();

  await page.getByRole("link", { name: "Quadras" }).click();
  await page.getByRole("link", { name }).click();
  await page.getByRole("button", { name: "Arquivar quadra" }).click();
  await page.getByRole("button", { name: `Arquivar ${name}` }).click();
  await expect(page).toHaveURL(/\/quadras$/);
  await expect(page.getByText(name)).toBeHidden();
});

test("a recepção não vê quadras nem preços no menu", async ({ page }) => {
  await login(page, "ana@quadraai.example.com");
  await page.getByRole("link", { name: "Arena Beta" }).click();
  await expect(page.getByRole("heading", { name: "Arena Beta" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Visão geral" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Quadras" })).toBeHidden();
  await page.goto("/t/arenabeta/precos");
  await expect(page.getByText("Sua função não inclui esta tela")).toBeVisible();
  await expectAccessible(page);
});
