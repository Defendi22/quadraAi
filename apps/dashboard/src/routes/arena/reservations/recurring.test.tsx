import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Schemas } from "@/api/client";
import { queryClient } from "@/api/queries";
import type { Recurring, RecurringDetail } from "@/api/recurring";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
// Uma terça-feira.
const FIRST = "2099-01-20";
const dates = [FIRST, "2099-01-27", "2099-02-03"];
const at = (date: string) => `${date}T22:00:00Z`;

const weekly: Recurring = {
  id: "f1",
  court_id: "q1",
  court_name: "Areia 1",
  modality_id: "m1",
  modality_name: "Futevôlei",
  customer: { id: "c1", name: "Lia Prado", phone: "+5511987654321" },
  weekday: 2,
  start_minute: 1140,
  duration_minutes: 60,
  price_cents: 9000,
  starts_on: FIRST,
  ends_on: null,
  active: true,
  next_starts_at: at(FIRST),
  skipped: [],
};
const detail: RecurringDetail = {
  ...weekly,
  price_lines: [{ name: "Preço base", minutes: 60, price_cents: 9000 }],
  games: dates.map((date, index) => ({
    reservation_id: `r${index}`,
    starts_at: at(date),
    ends_at: at(date).replace("22:", "23:"),
    status: "confirmed",
  })),
};
const court = {
  id: "q1",
  name: "Areia 1",
  status: "active",
  base_price_cents: 9000,
  modality_ids: ["m1"],
};
const free = {
  timezone: "America/Sao_Paulo",
  courts: [{ court_id: "q1", durations: [60, 90] }],
  slots: [
    { court_id: "q1", starts_at: at(FIRST), ends_at: "2099-01-20T23:00:00Z", total_cents: 9000 },
  ],
};
const preview = (problems: Record<string, string> = {}): Schemas["RecurringPreview"] => ({
  price_cents: 9000,
  price_lines: detail.price_lines,
  dates: dates.map((date) => ({ date, problem: problems[date] ?? null })),
});
const staff = ["reservations.read", "reservations.write", "customers.read", "customers.write"];
const arena = (extra: Handlers = {}, can = staff, modules = ["recurring"]): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, { ...context(alpha, "Recepção", can), modules }),
  [`GET ${api}/courts`]: () => json(200, [court]),
  [`GET ${api}/modalities`]: () =>
    json(200, [{ id: "m1", name: "Futevôlei", is_active: true, position: 0, version: 1 }]),
  [`GET ${api}/availability`]: () => json(200, free),
  [`GET ${api}/recurring`]: () => json(200, [weekly]),
  [`GET ${api}/recurring/f1`]: () => json(200, detail),
  [`POST ${api}/recurring/preview`]: () => json(200, preview()),
  ...extra,
});
const page = "/t/arenaalpha/reservas/fixos";

beforeEach(() => {
  cleanup();
  queryClient.clear();
});

async function fill() {
  await userEvent.click(await screen.findByRole("button", { name: "Novo horário fixo" }));
  const sheet = within(await screen.findByRole("dialog", { name: "Novo horário fixo" }));
  await userEvent.click(sheet.getByRole("button", { name: "Novo cliente" }));
  await userEvent.type(sheet.getByLabelText("Nome"), "Téo Luz");
  await userEvent.clear(sheet.getByLabelText("Primeiro jogo"));
  await userEvent.type(sheet.getByLabelText("Primeiro jogo"), FIRST);
  await userEvent.click(await sheet.findByRole("radio", { name: "19:00" }));
  return sheet;
}

test("as datas em conflito aparecem antes, e confirmar pula só elas", async () => {
  const sent: unknown[] = [];
  await open(
    page,
    arena({
      [`POST ${api}/recurring/preview`]: () =>
        json(200, preview({ "2099-01-27": "A quadra não está aberta em todo este horário." })),
      [`POST ${api}/recurring`]: (body, _, headers) => {
        sent.push(body, headers.get("Idempotency-Key"));
        return json(201, detail);
      },
    }),
  );
  const sheet = await fill();
  await sheet.findByText("2 jogos para começar, 1 data fica de fora");
  expect(sheet.getByText("A quadra não está aberta em todo este horário.")).toBeTruthy();
  await userEvent.click(sheet.getByRole("button", { name: "Criar pulando 1 data" }));
  await screen.findByRole("dialog", { name: "Lia Prado" });
  expect(sent).toEqual([
    {
      court_id: "q1",
      modality_id: "m1",
      starts_on: FIRST,
      start_minute: 1140,
      duration_minutes: 60,
      ends_on: null,
      customer_id: null,
      new_customer: { name: "Téo Luz", phone: null },
      skip: ["2099-01-27"],
      quoted_price_cents: 9000,
    },
    expect.any(String),
  ]);
});

test("se uma data é ocupada no caminho, a lista se atualiza e nada se perde", async () => {
  let taken = false;
  await open(
    page,
    arena({
      [`POST ${api}/recurring/preview`]: () =>
        json(200, preview(taken ? { [FIRST]: "Já existe uma reserva." } : {})),
      [`POST ${api}/recurring`]: () => {
        taken = true;
        return json(409, { code: "conflicts_changed", detail: "As datas livres mudaram." });
      },
    }),
  );
  const sheet = await fill();
  await sheet.findByText("3 jogos para começar");
  await userEvent.click(sheet.getByRole("button", { name: "Criar horário fixo" }));
  await sheet.findByText("As datas livres mudaram.");
  await sheet.findByRole("button", { name: "Criar pulando 1 data" });
  expect(sheet.getByLabelText("Nome")).toHaveProperty("value", "Téo Luz");
});

test("data pulada sozinha vira aviso, até alguém falar com o cliente", async () => {
  let sent: unknown;
  const skipped = [
    { date: "2099-02-10", reason: "Feriado", seen: true },
    { date: "2099-02-17", reason: "Esta quadra está fora de uso.", seen: false },
  ];
  const now = () => (sent ? skipped.map((item) => ({ ...item, seen: true })) : skipped);
  await open(
    page,
    arena({
      [`GET ${api}/recurring`]: () => json(200, [{ ...weekly, skipped: now() }]),
      [`GET ${api}/recurring/f1`]: () => json(200, { ...detail, skipped: now() }),
      [`POST ${api}/recurring/f1/skips/seen`]: (body) => {
        sent = body;
        return json(200, { ...detail, skipped: now() });
      },
    }),
  );
  await screen.findByRole("link", { name: "Horários fixos, 1 aviso" });
  expect(screen.getByText("1 data sem jogo")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Lia Prado, Terça, 19:00 às 20:00" }));
  const sheet = within(await screen.findByRole("dialog", { name: "Lia Prado" }));
  expect(await sheet.findByText("Toda terça, das 19:00 às 20:00")).toBeTruthy();
  expect(await sheet.findByText(/1 data ficou sem jogo/)).toBeTruthy();
  expect(sheet.getByText("Esta quadra está fora de uso.")).toBeTruthy();
  expect(sheet.getByText("Feriado")).toBeTruthy();
  await userEvent.click(sheet.getByRole("button", { name: "Já falei com o cliente" }));
  await waitFor(() => expect(sheet.queryByText(/1 data ficou sem jogo/)).toBeNull());
  expect(sent).toEqual({ dates: ["2099-02-17"] });
  // O motivo continua à vista para quem consultar depois.
  expect(sheet.getByText("Esta quadra está fora de uso.")).toBeTruthy();
});

test("encerrar em uma data diz antes quantos jogos saem", async () => {
  const sent: unknown[] = [];
  await open(
    `${page}?fixo=f1`,
    arena({
      [`GET ${api}/recurring/f1`]: () => json(200, { ...detail, active: sent.length === 0 }),
      [`POST ${api}/recurring/f1/end`]: (body) => {
        sent.push(body);
        return json(200, { ...detail, active: false });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Encerrar horário fixo" }));
  const dialog = within(await screen.findByRole("alertdialog"));
  expect(dialog.getByText(/3 jogos marcados são cancelados/)).toBeTruthy();
  await userEvent.click(dialog.getByRole("radio", { name: "Depois de uma data" }));
  const confirm = dialog.getByRole("button", { name: "Encerrar horário fixo" });
  await userEvent.click(confirm);
  expect(sent).toEqual([]);
  await userEvent.type(dialog.getByLabelText("Último dia"), "2099-01-27");
  expect(await dialog.findByText(/1 jogo marcado é cancelado/)).toBeTruthy();
  await userEvent.click(confirm);
  await screen.findByText("Encerrado");
  expect(sent).toEqual([{ ends_on: "2099-01-27" }]);
});

test("com o módulo desligado, dá para consultar e encerrar, mas não criar", async () => {
  await open(`${page}?fixo=f1`, arena({}, staff, []));
  await screen.findByRole("button", { name: "Encerrar horário fixo" });
  expect(screen.queryByText("Novo horário fixo")).toBeNull();
});

test("quem só consulta não cria nem encerra", async () => {
  await open(`${page}?fixo=f1`, arena({}, ["reservations.read"]));
  await screen.findByText("Próximas datas");
  expect(screen.queryByText("Encerrar horário fixo")).toBeNull();
  expect(screen.queryByText("Novo horário fixo")).toBeNull();
});

test("lista vazia explica o que é, e o módulo desligado diz onde ativar", async () => {
  await open(page, arena({ [`GET ${api}/recurring`]: () => json(200, []) }));
  await screen.findByText("Nenhum horário fixo ainda");
  cleanup();
  queryClient.clear();
  const none = { [`GET ${api}/recurring`]: () => json(200, []) };
  await open(page, arena(none, [...staff, "modules.manage"], []));
  const link = await screen.findByRole("link", { name: "Abrir os módulos" });
  expect(link.getAttribute("href")).toBe("/t/arenaalpha/configuracoes/modulos");
});
