import {
  createCourt,
  expect,
  expectAccessible,
  expectFitsPhone,
  login,
  panelApi,
  test,
} from "./support";

const stamp = () => String(Date.now()).slice(-5);
const day = new Date(Date.now() + 12 * 86_400_000).toLocaleDateString("sv-SE", {
  timeZone: "America/Sao_Paulo",
});

test("a equipe recebe, corrige um engano, cancela o jogo e devolve", async ({ page }) => {
  const court = `Duna ${stamp()}`;
  const customer = `Célia ${stamp()}`;
  await login(page, "ana@quadraai.example.com");
  const send = await panelApi(page, "arenaalpha");
  await send("PUT", "/modules/finance", { enabled: true });
  const { id: courtId, modality } = await createCourt(send, court);
  const { id } = await send("POST", "/reservations", {
    court_id: courtId,
    modality_id: modality,
    starts_at: `${day}T10:00:00-03:00`,
    duration_minutes: 60,
    new_customer: { name: customer },
  });

  await page.goto(`/t/arenaalpha/reservas?reserva=${id}`);
  const sheet = page.getByRole("dialog", { name: customer });
  const money = sheet.getByRole("region", { name: "Pagamento" });
  await expect(money.getByText("Não pago")).toBeVisible();
  await expectAccessible(page);

  const pay = async (value: string, method: string) => {
    await money.getByRole("button", { name: "Registrar pagamento" }).click();
    const form = page.getByRole("dialog", { name: "Registrar pagamento" });
    await form.getByLabel("Valor").fill(value);
    await form.getByRole("radio", { name: method }).click();
    return form;
  };
  const form = await pay("95", "Dinheiro");
  await form.getByRole("button", { name: "Registrar", exact: true }).click();
  await expect(form.getByText(/passa do que falta receber/)).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await form.getByLabel("Valor").fill("35,50");
  await form.getByRole("button", { name: "Registrar", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(money.getByText("Pago em parte")).toBeVisible();
  await expect(money.getByText("R$ 54,50", { exact: true })).toBeVisible();

  // O valor saiu errado: cancela, e o engano continua à vista.
  await money.getByRole("button", { name: /^Cancelar o lançamento de R\$\s35,50/ }).click();
  const wrong = page.getByRole("alertdialog");
  await wrong.getByLabel("Motivo").fill("Valor digitado errado");
  await expectAccessible(page);
  await expectFitsPhone(page);
  await wrong.getByRole("button", { name: "Cancelar lançamento" }).click();
  await expect(money.getByText("Não pago")).toBeVisible();
  await expect(money.getByText(/Cancelado por .+: Valor digitado errado/)).toBeVisible();
  const again = await pay("90", "Dinheiro");
  await again.getByRole("button", { name: "Registrar", exact: true }).click();
  await expect(money.getByText("Pago", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  // Cancelar o jogo lembra do dinheiro e deixa a devolução nas pendências.
  await sheet.getByRole("button", { name: "Cancelar reserva" }).click();
  const leaving = page.getByRole("alertdialog");
  await expect(leaving.getByText(/Esta reserva já recebeu R\$\s90,00/)).toBeVisible();
  await leaving.getByLabel("Motivo").fill("Chuva");
  await leaving.getByRole("button", { name: "Cancelar reserva" }).click();
  await expect(money.getByText("Falta devolver")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "Financeiro" }).click();
  await expect(page.getByRole("region", { name: "Saldo" })).toBeVisible();
  const entry = page.getByRole("button", { name: new RegExp(`^${customer}`) });
  await expect(entry).toHaveCount(2);
  await expectAccessible(page);
  await expectFitsPhone(page);
  await page.getByRole("radio", { name: "Escolher" }).click();
  await expect(page.getByLabel("De", { exact: true })).toHaveValue(/^20\d\d-/);
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page.getByRole("link", { name: /^Pendências, \d/ }).click();
  await page.getByRole("radio", { name: /^A devolver/ }).click();
  await expect(entry).toHaveCount(1);
  await expectAccessible(page);
  await expectFitsPhone(page);
  await entry.click();
  await money.getByRole("button", { name: "Registrar devolução" }).click();
  const back = page.getByRole("dialog", { name: "Registrar devolução" });
  await expect(back.getByLabel("Valor")).toHaveValue("90,00");
  await expect(back.getByRole("radio", { name: "Dinheiro" })).toBeChecked();
  await expectAccessible(page);
  await back.getByRole("button", { name: "Registrar", exact: true }).click();
  await expect(money.getByText("Devolvido", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(entry).toHaveCount(0);

  await page.goto("/t/arenaalpha/configuracoes/historico");
  await expect(page.getByText(`registrou uma devolução para ${customer}`)).toBeVisible();
  await send("POST", `/courts/${courtId}/archive`);
});
