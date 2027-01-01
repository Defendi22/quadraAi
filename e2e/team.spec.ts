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
  await expect(guest.getByText("Convite aceito.")).toBeVisible();
  await login(guest, email, "senha-da-clara-42");
  await expect(guest.getByRole("heading", { name: "Arena Alpha", exact: true })).toBeVisible();
  // A recepção não administra a arena: nem no menu, nem pelo endereço.
  await expect(guest.getByRole("link", { name: "Equipe" })).toBeHidden();
  await guest.goto("/t/arenaalpha/configuracoes");
  await expect(guest.getByText("Sua função não inclui esta tela")).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Clara Convidada" }).click();
  await page.getByRole("switch", { name: "Acesso ao painel" }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Sem acesso")).toBeVisible();
  await guest.goto("/t/arenaalpha");
  await expect(guest.getByText("Você não tem acesso a esta arena")).toBeVisible();
  await guest.context().close();

  await page.getByRole("button", { name: "Financeiro", exact: true }).click();
  await expectAccessible(page);
  await expectFitsPhone(page);
});

test("com o módulo ligado, a arena cria uma função só dela", async ({ page }) => {
  await login(page, "dono@arenaalpha.example.com");
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByRole("link", { name: "Módulos" }).click();
  const custom = page.getByRole("switch", { name: "Funções personalizadas" });
  await expect(custom).toBeVisible();
  if (!(await custom.isChecked())) await custom.click();
  await expect(custom).toBeChecked();

  const name = `Zelador ${Date.now() % 100_000}`;
  await page.getByRole("link", { name: "Equipe" }).click();
  await page.getByRole("button", { name: "Criar outra função" }).click();
  await page.getByLabel("Nome").fill(name);
  await page.getByRole("switch", { name: "Ver a agenda" }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Criar função" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Apagar" }).click();
  await page.getByRole("button", { name: "Apagar função" }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeHidden();

  // O nome continua no histórico depois de apagar.
  await page.goto("/t/arenaalpha/configuracoes/historico");
  await expect(page.getByText(`apagou a função ${name}`)).toBeVisible();
  await expect(page.getByText("Passou a poder: Ver a agenda").first()).toBeVisible();
});
