import {
  createCourt,
  expect,
  expectAccessible,
  expectFitsPhone,
  login,
  panelApi,
  test,
} from "./support";

const DAY = 86_400_000;
const stamp = () => String(Date.now()).slice(-5);
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
const short = (date: string) => `${date.slice(8)}/${date.slice(5, 7)}`;

test("o horário fixo entra na agenda, pula o que está ocupado e é encerrado", async ({ page }) => {
  const court = `Saibro ${stamp()}`;
  const customer = `Nina ${stamp()}`;
  const [first, third, last] = [inDays(4), inDays(18), inDays(53)];
  await login(page, "ana@quadraai.example.com");
  const send = await panelApi(page, "arenaalpha");
  await send("PUT", "/modules/recurring", { enabled: true });
  const { id: courtId } = await createCourt(send, court);
  await send("POST", "/blocked-periods", {
    court_ids: [courtId],
    starts_at: `${third}T18:00:00-03:00`,
    ends_at: `${third}T21:00:00-03:00`,
    reason: "Torneio",
  });

  await page.goto("/t/arenaalpha/reservas");
  await page.getByRole("link", { name: /^Horários fixos/ }).click();
  await page.getByRole("button", { name: "Novo horário fixo" }).click();
  const sheet = page.getByRole("dialog", { name: "Novo horário fixo" });
  await sheet.getByLabel("Cliente").fill(customer);
  await sheet.getByRole("button", { name: `Cadastrar “${customer}”` }).click();
  await sheet.getByLabel("Modalidade").selectOption({ label: `Jogo ${court}` });
  await sheet.getByLabel("Primeiro jogo").fill(first);
  await sheet.getByRole("radio", { name: "19:00" }).click();
  await expect(sheet.getByText("7 jogos para começar, 1 data fica de fora")).toBeVisible();
  await expect(sheet.getByRole("listitem").filter({ hasText: short(third) })).toContainText(
    "Já existe uma reserva ou um bloqueio",
  );
  await expect(sheet.getByText("R$ 90,00", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await sheet.getByRole("button", { name: "Criar pulando 1 data" }).click();

  const details = page.getByRole("dialog", { name: customer });
  await expect(details.getByText("Em vigor")).toBeVisible();
  await expect(details.getByText("Confirmada")).toHaveCount(7);
  await expectAccessible(page);
  await expectFitsPhone(page);

  // A visão geral já conta o jogo na ocupação da semana e leva ao dia dele.
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Visão geral" }).click();
  await expect(page.getByRole("heading", { name: "Jogos de hoje" })).toBeVisible();
  const week = page.getByRole("region", { name: "Ocupação em 7 dias" });
  await expect(week.getByRole("listitem")).toHaveCount(7);
  await expectAccessible(page);
  await expectFitsPhone(page);
  const busy = week.getByRole("listitem").filter({ hasText: short(first) });
  await expect(busy).toContainText(/[1-9]\d* jogos?$/);
  await busy.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/agenda\\?dia=${first}$`));
  await expect(
    page.getByRole("button", { name: new RegExp(`^19:00 às 20:00\\W+${customer}`) }),
  ).toBeVisible();
  await page.goto("/t/arenaalpha/reservas/fixos");
  await page.getByRole("button", { name: new RegExp(`^${customer}`) }).click();

  // Cada jogo é uma reserva comum, que leva de volta ao horário fixo.
  await details
    .getByRole("button", { name: new RegExp(`Abrir a reserva de .*${short(last)}`) })
    .click();
  await page.getByRole("dialog").getByRole("link", { name: "Horário fixo" }).click();
  await expect(details.getByText("Em vigor")).toBeVisible();

  await details.getByRole("button", { name: "Encerrar horário fixo" }).click();
  const ending = page.getByRole("alertdialog");
  await ending.getByRole("radio", { name: "Depois de uma data" }).click();
  await ending.getByLabel("Último dia").fill(third);
  await expect(ending.getByText(/^5 jogos marcados são cancelados/)).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await ending.getByRole("button", { name: "Encerrar horário fixo" }).click();
  await expect(ending).toBeHidden();
  await expect(details.getByText("Confirmada")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: new RegExp(`^${customer}`) })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);

  await page.goto(`/t/arenaalpha/agenda?dia=${first}`);
  await expect(
    page.getByRole("button", { name: new RegExp(`^19:00 às 20:00\\W+${customer}`) }),
  ).toBeVisible();
  await page.goto("/t/arenaalpha/configuracoes/historico");
  await expect(page.getByText(`criou um horário fixo para ${customer}`)).toBeVisible();

  // A quadra só sai do plano depois que o horário acaba.
  const [fixed] = (await send("GET", "/recurring")).filter(
    (item: { customer: { name: string } }) => item.customer.name === customer,
  );
  await send("POST", `/recurring/${fixed.id}/end`, {});
  await send("POST", `/courts/${courtId}/archive`);
});
