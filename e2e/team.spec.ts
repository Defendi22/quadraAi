import { expect, expectAccessible, expectFitsPhone, linkFromEmail, login, test } from "./support";

test("o dono convida, a pessoa entra com a função dela e perde o acesso depois", async ({
  page,
  browser,
}) => {
  const email = `convidada.${Date.now()}@example.com`;
  await login(page, "dono@arenaalpha.example.com");
  await page.getByRole("link", { name: "Equipe" }).click();
  await expect(page.getByRole("heading", { name: "Equipe", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Convidar pessoa" }).click();
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Função").selectOption({ label: "Recepção" });
  await expectAccessible(page);
  const started = Date.now();
  await page.getByRole("button", { name: "Enviar convite" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(await linkFromEmail(email, "/convite", started));
  await guest.getByLabel(/nome/i).fill("Clara Convidada");
  await guest.getByLabel("Crie uma senha").fill("senha-da-clara-42");
  await guest.getByRole("button", { name: /Entrar|Aceitar|Criar/ }).click();
  await expect(guest.getByRole("heading", { name: "Arena Alpha" })).toBeVisible();
  // A recepção não administra a arena: nem no menu, nem pelo endereço.
  await expect(guest.getByRole("link", { name: "Equipe" })).toBeHidden();
  await guest.goto("/t/arenaalpha/configuracoes");
  await expect(guest.getByRole("heading", { name: "Configurações" })).toBeHidden();

  await page.reload();
  await page.getByRole("button", { name: "Clara Convidada" }).click();
  await page.getByRole("switch", { name: "Acesso ao painel" }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Sem acesso")).toBeVisible();
  await guest.goto("/t/arenaalpha");
  await expect(guest.getByRole("heading", { name: "Arena Alpha" })).toBeHidden();
  await guest.context().close();

  await page.getByRole("button", { name: "Financeiro", exact: true }).click();
  await expectAccessible(page);
  await expectFitsPhone(page);
});
