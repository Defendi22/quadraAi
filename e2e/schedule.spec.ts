import type { Page } from "@playwright/test";
import { expect, expectAccessible, expectFitsPhone, login, test } from "./support";

const owner = "dono@arenaalpha.example.com";
const stamp = () => String(Date.now()).slice(-5);
/** Um dia próprio, para a agenda não depender do que os outros roteiros fazem. */
const day = new Date(Date.now() + 9 * 86_400_000).toLocaleDateString("sv-SE", {
  timeZone: "America/Sao_Paulo",
});

/** Uma quadra só deste teste, com horário próprio, criada pela API com a sessão da pessoa. */
async function createCourt(page: Page, name: string) {
  await page.waitForURL(/\/t\//);
  await page.evaluate(
    async ([courtName]) => {
      const session = await fetch("/api/v1/auth/refresh", { method: "POST" });
      const { access_token } = await session.json();
      const headers = {
        Authorization: `Bearer ${access_token}`,
        "Content-Type": "application/json",
      };
      const me = await (await fetch("/api/v1/me", { headers })).json();
      const arena = me.tenants.find((item: { slug: string }) => item.slug === "arenaalpha");
      const send = async (method: string, path: string, body: unknown) => {
        const answer = await fetch(`/api/v1/tenants/${arena.id}${path}`, {
          method,
          headers,
          body: JSON.stringify(body),
        });
        if (!answer.ok) throw new Error(`${path}: ${await answer.text()}`);
        return answer.json();
      };
      const modality = await send("POST", "/modalities", { name: `Jogo ${courtName}` });
      const court = await send("POST", "/courts", {
        name: courtName,
        modality_ids: [modality.id],
        base_price_cents: 9000,
      });
      const ranges = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        weekday,
        open_minute: 480,
        close_minute: 1320,
      }));
      await send("PUT", `/operating-hours/courts/${court.id}`, { version: 0, ranges });
    },
    [name],
  );
}

const newBooking = (page: Page, court: string) =>
  page.getByRole("button", { name: `Reservar: ${court}` });

test("a recepção reserva, reagenda, bloqueia e cancela pela agenda", async ({ page }) => {
  const court = `Areia ${stamp()}`;
  const customer = `Olívia ${stamp()}`;
  const reason = `Troca da areia ${stamp()}`;
  await login(page, owner);
  await createCourt(page, court);
  // Com uma quadra só, o bloqueio não pergunta qual.
  await createCourt(page, `Coberta ${stamp()}`);
  await page.goto(`/t/arenaalpha/agenda?dia=${day}`);
  await expect(page.getByRole("heading", { name: court })).toBeVisible();
  await expectAccessible(page);

  // Um toque na grade já traz a quadra e a hora.
  const lane = newBooking(page, court);
  await lane.scrollIntoViewIfNeeded();
  await lane.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Nova reserva" });
  await expect(sheet.getByLabel("Quadra")).toHaveValue(/.+/);
  await sheet.getByLabel("Cliente").fill(customer);
  await sheet.getByRole("button", { name: `Cadastrar “${customer}”` }).click();
  await sheet.getByLabel("Telefone").fill(`(11) 97${stamp().slice(0, 3)}-${stamp().slice(-4)}`);
  await sheet.getByRole("radio", { name: "10:00" }).click();
  await expect(sheet.getByText("R$ 90,00", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await sheet.getByRole("button", { name: "Reservar", exact: true }).click();
  await expect(sheet).toBeHidden();

  const booked = page.getByRole("button", { name: new RegExp(`^10:00 às 11:00\\W+${customer}`) });
  await booked.click();
  const details = page.getByRole("dialog", { name: customer });
  await expect(details.getByText("Confirmada")).toBeVisible();
  await expectAccessible(page);
  await details.getByRole("button", { name: "Reagendar" }).click();
  const moving = page.getByRole("dialog", { name: "Reagendar" });
  await moving.getByLabel("Duração").selectOption({ label: "1h30" });
  await moving.getByRole("radio", { name: "15:00" }).click();
  await expect(moving.getByText("R$ 135,00", { exact: true })).toBeVisible();
  await moving.getByRole("button", { name: "Reagendar", exact: true }).click();
  await expect(details.getByText(/Reagendada/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(booked).toBeHidden();

  // O horário antigo ficou livre. O bloqueio não passa por cima do novo.
  await page.getByRole("button", { name: "Bloquear" }).click();
  const blocking = page.getByRole("dialog", { name: "Bloquear horário" });
  await blocking.getByRole("button", { name: court }).click();
  await blocking.getByLabel("Às", { exact: true }).fill("10:00");
  await blocking.getByLabel("Até as").fill("16:00");
  await blocking.getByLabel("Motivo").fill(reason);
  await blocking.getByRole("button", { name: "Bloquear" }).click();
  await expect(
    blocking.getByText(`Já existe reserva ou bloqueio neste período em: ${court}.`),
  ).toBeVisible();
  await blocking.getByLabel("Até as").fill("12:00");
  await expectAccessible(page);
  await blocking.getByRole("button", { name: "Bloquear" }).click();
  await expect(blocking).toBeHidden();
  await expectFitsPhone(page);

  await page.getByRole("button", { name: new RegExp(`^10:00 às 12:00\\W+${reason}`) }).click();
  await page.getByRole("button", { name: "Liberar quadra" }).click();
  await page.getByRole("button", { name: "Liberar", exact: true }).click();
  await expect(
    page.getByRole("button", { name: new RegExp(`^10:00 às 12:00\\W+${reason}`) }),
  ).toBeHidden();

  // Pela lista, o cancelamento pede o motivo.
  await page.goto(`/t/arenaalpha/reservas?busca=${encodeURIComponent(customer)}`);
  await expectAccessible(page);
  await expectFitsPhone(page);
  await page.getByRole("button", { name: new RegExp(`^${customer}`) }).click();
  await page.getByRole("button", { name: "Cancelar reserva" }).click();
  await page.getByLabel("Motivo").fill("Chuva");
  await expectAccessible(page);
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar reserva" }).click();
  await expect(page.getByRole("dialog").getByText("Cancelada").first()).toBeVisible();

  await page.goto("/t/arenaalpha/configuracoes/historico");
  await expect(page.getByText(`liberou ${court}`).first()).toBeVisible();
});

test("duas pessoas disputam o mesmo horário e só uma leva", async ({ page, browser }) => {
  const court = `Saibro ${stamp()}`;
  await login(page, owner);
  await createCourt(page, court);
  const other = await browser.newContext({ baseURL: new URL(page.url()).origin, locale: "pt-BR" });
  const rival = await other.newPage();
  await login(rival, "ana@quadraai.example.com");
  await expect(rival).not.toHaveURL(/entrar/);

  const people = [page, rival].map(async (who, index) => {
    await who.goto(`/t/arenaalpha/agenda?dia=${day}`);
    await newBooking(who, court).focus();
    await who.keyboard.press("Enter");
    const sheet = who.getByRole("dialog", { name: "Nova reserva" });
    await sheet.getByLabel("Cliente").fill(`Pessoa ${index}`);
    await sheet.getByRole("button", { name: /^Cadastrar/ }).click();
    await sheet.getByRole("radio", { name: "11:00" }).click();
    await expect(sheet.getByText("R$ 90,00", { exact: true })).toBeVisible();
    return sheet;
  });
  const sheets = await Promise.all(people);
  await Promise.all(
    sheets.map((sheet) => sheet.getByRole("button", { name: "Reservar", exact: true }).click()),
  );
  // Uma tela fecha com a reserva. A outra continua aberta, com o que foi digitado.
  await expect(async () => {
    const open = await Promise.all(sheets.map((sheet) => sheet.isVisible()));
    expect(open.filter(Boolean)).toHaveLength(1);
  }).toPass();
  for (const sheet of sheets) {
    if (!(await sheet.isVisible())) continue;
    await expect(
      sheet.getByText("Este horário acabou de ser ocupado. Escolha outro."),
    ).toBeVisible();
    await expect(sheet.getByRole("radio", { name: "11:00" })).toBeHidden();
  }
  await other.close();
});
