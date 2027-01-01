import { expect, expectAccessible, expectFitsPhone, login, test } from "./support";

test("quem trabalha em duas arenas troca entre elas, com a função de cada uma", async ({
  page,
}) => {
  await login(page, "ana@quadraai.example.com");
  await expect(page.getByRole("heading", { name: "Suas arenas" })).toBeVisible();
  await expectFitsPhone(page);

  await page.getByRole("link", { name: "Arena Alpha" }).click();
  await expect(page.getByRole("heading", { name: "Arena Alpha" })).toBeVisible();
  await expect(page.getByText("Administrador", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Equipe" })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page.getByRole("button", { name: /Trocar de lugar/ }).click();
  await page.getByRole("menuitem", { name: "Arena Beta" }).click();
  await expect(page.getByRole("heading", { name: "Arena Beta" })).toBeVisible();
  await expect(page.getByText("Recepção", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Equipe" })).toBeHidden();

  // A sessão sobrevive a recarregar a página, sem token guardado no navegador.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Arena Beta" })).toBeVisible();
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);

  await page.getByRole("button", { name: "Sua conta" }).click();
  await page.getByRole("menuitem", { name: "Sair" }).click();
  await expect(page.getByRole("heading", { name: "Entrar no painel" })).toBeVisible();
  await page.goto("/t/arenabeta");
  await expect(page).toHaveURL(/\/entrar\?voltar=%2Ft%2Farenabeta$/);
});

test("proprietário não abre outra arena nem o console", async ({ page }) => {
  await login(page, "dono@arenaalpha.example.com");
  await expect(page).toHaveURL(/\/t\/arenaalpha$/);
  await page.goto("/t/arenabeta");
  await expect(page.getByText("Você não tem acesso a esta arena")).toBeVisible();
  await page.goto("/platform");
  await expect(page.getByText("Não encontramos esta página")).toBeVisible();
});

test("senha errada explica o erro sem dizer se a conta existe", async ({ page }) => {
  await login(page, "dono@arenabeta.example.com", "senha-errada");
  const wrong = await page.getByRole("alert").textContent();
  await login(page, "ninguem@example.com", "senha-errada");
  await expect(page.getByRole("alert")).toHaveText(wrong ?? "");
  await expectAccessible(page);
  await expectFitsPhone(page);
});
