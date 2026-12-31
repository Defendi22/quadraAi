import type { Page } from "@playwright/test";
import { expect, expectAccessible, expectFitsPhone, login, test } from "./support";

// Horário e regras mudam o que as outras telas mostram. A Arena Beta não é usada por elas.
const owner = "dono@arenabeta.example.com";
async function openTab(page: Page, name: string) {
  await page.getByRole("link", { name: "Configurações" }).click();
  const tabs = page.getByRole("navigation", { name: "Configurações" });
  await tabs.getByRole("link", { name }).click();
}

test("a arena ajusta contato e horário, e o que salvou continua lá", async ({ page }) => {
  await login(page, owner);
  await page.getByRole("link", { name: "Configurações" }).click();
  await expect(page.getByRole("heading", { name: "Configurações", level: 1 })).toBeVisible();
  await page.getByLabel("WhatsApp").fill("11 98765-4321");
  await page.getByLabel("Instagram").fill("@arenabeta");
  await page.getByLabel("Facebook").fill("https://exemplo.com.br/arenabeta");
  await page.getByLabel("Posição no mapa").fill("-23.5505, -46.6333");
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  // Endereço de outro site: a recusa da API aparece no campo.
  await expect(page.getByLabel("Facebook")).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Facebook").fill("");
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("WhatsApp")).toHaveValue("(11) 98765-4321");
  await expect(page.getByLabel("Instagram")).toHaveValue("https://instagram.com/arenabeta");
  await expect(page.getByLabel("Posição no mapa")).toHaveValue("-23.5505, -46.6333");
  await expectAccessible(page);
  await expectFitsPhone(page);

  const tabs = page.getByRole("navigation", { name: "Configurações" });
  await tabs.getByRole("link", { name: "Horários" }).click();
  // Deixa a segunda com um horário só, seja qual for o ponto de partida.
  const monday = page
    .getByRole("listitem")
    .filter({ has: page.getByText("segunda", { exact: true }) });
  await expect(monday.getByRole("button", { name: /segunda.*: remover/ }).first()).toBeVisible();
  while ((await monday.getByRole("button", { name: /: remover/ }).count()) > 0)
    await monday
      .getByRole("button", { name: /: remover/ })
      .first()
      .click();
  await monday.getByRole("button", { name: /Abrir neste dia/ }).click();
  await page.getByLabel("segunda: abre").fill("18:00");
  await page.getByLabel("segunda: fecha").fill("01:30");
  await expect(monday.getByText("Fecha no dia seguinte")).toBeVisible();
  await page.getByRole("button", { name: "Copiar horário de segunda" }).click();
  await page.getByRole("menuitem", { name: "Copiar para dias úteis" }).click();
  await page.getByRole("button", { name: "Salvar horário" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("sexta: fecha")).toHaveValue("01:30");
  await expectAccessible(page);
  await expectFitsPhone(page);
});

test("feriado fecha a arena com um toque, e a data pode ser apagada", async ({ page }) => {
  await login(page, owner);
  await openTab(page, "Horários");
  const holiday = page.getByRole("button", { name: /Natal/ }).first();
  await holiday.click();
  const row = page
    .getByRole("listitem")
    .filter({ hasText: "Fechado" })
    .filter({ hasText: "Natal" });
  await expect(row).toBeVisible();
  await expect(holiday).toBeHidden();

  await page.getByRole("button", { name: "Nova data" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Data").fill(`${new Date().getFullYear() + 1}-06-15`);
  await sheet.getByLabel("Motivo").fill("Torneio de teste");
  await sheet.getByRole("radio", { name: "Abre em outro horário" }).click();
  await expectAccessible(page);
  await sheet.getByRole("button", { name: "Criar data" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Torneio de teste")).toBeVisible();

  for (const name of ["Natal", "Torneio de teste"]) {
    const item = page.getByRole("listitem").filter({ hasText: name });
    await item.getByRole("button", { name: "Apagar" }).click();
    await page.getByRole("button", { name: "Apagar data" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
  }
  await expect(holiday).toBeVisible();
  await expect(page.getByText("Torneio de teste")).toBeHidden();
});

test("regras de reserva e sinal por PIX são salvos", async ({ page }) => {
  await login(page, owner);
  await openTab(page, "Reservas");
  await page.getByLabel("Duração mínima").selectOption({ label: "2h" });
  await page.getByLabel("Duração máxima").selectOption({ label: "1h" });
  await page.getByRole("button", { name: "Salvar regras" }).click();
  await expect(page.locator("select[aria-invalid=true]").first()).toBeVisible();
  await page.getByLabel("Duração mínima").selectOption({ label: "1h" });
  await page.getByLabel("Duração máxima").selectOption({ label: "2h" });
  await page.getByRole("button", { name: "Salvar regras" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page
    .getByRole("navigation", { name: "Configurações" })
    .getByRole("link", { name: "Pagamentos" })
    .click();
  await page.getByRole("button", { name: "Dinheiro", exact: true }).click();
  await page.getByLabel("Orientação para o cliente").fill("Leve trocado");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Leve trocado")).toBeVisible();

  // A forma salva acima muda a versão que a política também usa: não pode virar conflito.
  await page.getByRole("radio", { name: "Um sinal antes" }).click();
  await page.getByLabel("Porcentagem").fill("30");
  await page.getByLabel("Tipo da chave").selectOption({ label: "E-mail" });
  await page.getByLabel("Chave", { exact: true }).fill("pix@arenabeta.example.com");
  await page.getByLabel("Nome de quem recebe").fill("Arena Beta");
  await page.getByRole("button", { name: "Salvar pagamento" }).click();
  await expect(page.getByText("Salvo", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Porcentagem")).toHaveValue("30");
  await expectAccessible(page);
  await expectFitsPhone(page);
});

test("ligar e desligar um módulo aparece no histórico, com quem mudou", async ({ page }) => {
  await login(page, owner);
  await openTab(page, "Módulos");
  const recurring = page.getByRole("switch", { name: "Horário fixo semanal" });
  await expect(recurring).toBeVisible();
  // Funções personalizadas não fazem parte do plano desta arena: aparece, sem chave.
  await expect(page.getByRole("heading", { name: "Fora do seu plano" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Funções personalizadas" })).toBeHidden();
  await expectAccessible(page);
  await expectFitsPhone(page);
  if (await recurring.isChecked()) {
    await recurring.click();
    await page.getByRole("button", { name: "Desligar" }).click();
    await expect(recurring).not.toBeChecked();
  }
  await recurring.click();
  await expect(recurring).toBeChecked();
  await recurring.click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Desligar" }).click();
  await expect(page.getByRole("alertdialog")).toBeHidden();
  await expect(recurring).not.toBeChecked();

  await openTab(page, "Histórico");
  await expect(page.getByRole("heading", { name: "Hoje" })).toBeVisible();
  const rows = page.getByRole("main").getByRole("listitem");
  await expect(rows.filter({ hasText: "desligou o módulo Horário fixo semanal" })).not.toHaveCount(
    0,
  );
  await expect(rows.filter({ hasText: "ligou o módulo Horário fixo semanal" })).not.toHaveCount(0);
  await expect(page.getByText("Alguém da equipe")).toBeHidden();
  await expectAccessible(page);
  await expectFitsPhone(page);
});
