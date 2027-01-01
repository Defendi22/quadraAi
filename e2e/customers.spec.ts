import { readFile } from "node:fs/promises";
import { expect, expectAccessible, expectFitsPhone, login, test } from "./support";

test("a arena cadastra, encontra, bloqueia, entrega e apaga os dados de um cliente", async ({
  page,
}) => {
  const number = String(Date.now()).slice(-4);
  const phone = `(11) 98765-${number}`;
  const name = `Zélia Conceição ${number}`;
  await login(page, "dono@arenaalpha.example.com");
  await page.getByRole("link", { name: "Clientes" }).click();
  await expect(page.getByRole("heading", { name: "Clientes", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Novo cliente" }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page.getByText("Escreva o nome do cliente.")).toBeVisible();
  await page.getByLabel("Nome").fill(name);
  await page.getByLabel("Telefone").fill(phone);
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page.getByText("Cliente cadastrado")).toBeVisible();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Chamar no WhatsApp" })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page.getByRole("button", { name: "Bloquear cliente" }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Bloquear", exact: true }).click();
  await expect(page.getByRole("button", { name: "Desbloquear cliente" })).toBeFocused();

  // O arquivo é lido pelo cliente, no celular dele.
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Baixar dados" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(
    new RegExp(`^dados-zelia-conceicao-${number}-.*html$`),
  );
  await expect(
    page.getByText("Arquivo baixado. Ficou de fora o que só a equipe vê."),
  ).toBeVisible();
  const reader = await page.context().newPage();
  await reader.setContent(await readFile(await download.path(), "utf-8"));
  await expect(reader.getByRole("heading", { name: `Dados de ${name}` })).toBeVisible();
  await expect(reader.getByText(phone)).toBeVisible();
  await expectAccessible(reader);
  await expectFitsPhone(reader);
  await reader.close();

  // Sem acento, fora de ordem, e só entre os bloqueados.
  await page.getByRole("link", { name: "Clientes" }).last().click();
  await page.getByRole("searchbox").fill(`${number} zelia`);
  await page.getByRole("radio", { name: "Bloqueados" }).click();
  await expect(page.getByRole("link", { name })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  // O mesmo telefone não entra duas vezes.
  await page.getByRole("link", { name: "Novo cliente" }).click();
  await page.getByLabel("Nome").fill("Outra pessoa");
  await page.getByLabel("Telefone").fill(phone);
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await page.getByRole("link", { name: "Ver quem usa este telefone" }).click();
  await page.getByRole("button", { name: /sair|descartar/i }).click();
  await page.getByRole("link", { name }).click();

  await page.getByRole("button", { name: "Apagar dados pessoais" }).click();
  await page.getByRole("button", { name: "Apagar dados", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Clientes", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name })).toBeHidden();

  await page.goto("/t/arenaalpha/configuracoes/historico");
  await expect(page.getByText("baixou os dados de um cliente").first()).toBeVisible();
  await expect(page.getByText("apagou os dados de um cliente").first()).toBeVisible();
  await expect(page.getByText(name)).toBeHidden();
});
