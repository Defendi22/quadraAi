import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Court, Modality } from "@/api/arena";
import { queryClient } from "@/api/queries";
import type { ReservationDetail, Schedule } from "@/api/reservations";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";
import { hoursOf } from "./grid";

const api = "/api/v1/tenants/a1";
const DAY = "2099-01-20";
const at = (hour: number) => `${DAY}T${String(hour + 3).padStart(2, "0")}:00:00Z`;

const court = {
  id: "q1",
  name: "Areia 1",
  description: null,
  status: "active",
  is_covered: false,
  has_lighting: true,
  capacity: null,
  base_price_cents: 10000,
  features: [],
  modality_ids: ["m1"],
  media_ids: [],
  position: 0,
  version: 1,
} satisfies Court;
const modality = {
  id: "m1",
  catalog_id: null,
  name: "Futevôlei",
  description: null,
  media_id: null,
  is_active: true,
  position: 0,
  version: 1,
} satisfies Partial<Modality>;
const booked: ReservationDetail = {
  id: "r1",
  code: "K7M2QX",
  court_id: "q1",
  court_name: "Areia 1",
  modality_id: "m1",
  modality_name: "Futevôlei",
  customer: { id: "c1", name: "Lia Prado", phone: "+5511987654321" },
  starts_at: at(10),
  ends_at: at(11),
  status: "confirmed",
  source: "staff",
  total_cents: 10000,
  deposit_cents: 0,
  expires_at: null,
  version: 1,
  created_at: "2026-12-30T12:00:00Z",
  price_lines: [{ name: "Preço base", minutes: 60, price_cents: 10000 }],
  payment_method: null,
  customer_notes: null,
  internal_notes: null,
  cancel_reason: null,
  recurring_id: null,
  free_cancel_until: "2099-01-19T13:00:00Z",
  history: [
    {
      from_status: null,
      to_status: "confirmed",
      created_at: "2026-12-30T12:00:00Z",
      actor_kind: "staff",
      actor_name: "Rui",
      reason: null,
      previous_starts_at: null,
      previous_ends_at: null,
      previous_court_name: null,
    },
  ],
  actions: ["reschedule", "cancel"],
  whatsapp_url: "https://wa.me/5511987654321?text=Ol%C3%A1%2C%20Lia!",
};
const pending: ReservationDetail = {
  ...booked,
  id: "r2",
  customer: { ...booked.customer, name: "Téo Luz" },
  starts_at: at(14),
  ends_at: at(15),
  status: "pending_approval",
  source: "online",
  expires_at: "2099-01-19T13:00:00Z",
  actions: ["approve", "reject", "reschedule", "cancel"],
};
const schedule = (extra: Partial<Schedule> = {}): Schedule => ({
  timezone: "America/Sao_Paulo",
  courts: [{ id: "q1", name: "Areia 1", status: "active" }],
  open: [{ court_id: "q1", starts_at: at(8), ends_at: at(20) }],
  reservations: [booked, pending],
  blocks: [],
  ...extra,
});
const free = {
  timezone: "America/Sao_Paulo",
  courts: [{ court_id: "q1", durations: [60, 90] }],
  slots: [9, 16].map((hour) => ({
    court_id: "q1",
    starts_at: at(hour),
    ends_at: at(hour + 1),
    total_cents: 10000,
  })),
};
const quote = {
  total_cents: 10000,
  deposit_cents: 0,
  price_lines: booked.price_lines,
  problem: null,
  can_override: false,
};
const staff = [
  "schedule.read",
  "reservations.read",
  "reservations.write",
  "reservations.approve",
  "customers.read",
  "customers.write",
];
const arena = (extra: Handlers = {}, can = staff): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, context(alpha, "Recepção", can)),
  [`GET ${api}/courts`]: () => json(200, [court]),
  [`GET ${api}/modalities`]: () => json(200, [modality]),
  [`GET ${api}/recurring`]: () => json(200, []),
  [`GET ${api}/schedule`]: () => json(200, schedule()),
  [`GET ${api}/availability`]: () => json(200, free),
  [`POST ${api}/reservations/quote`]: () => json(200, quote),
  [`GET ${api}/reservations/r1`]: () => json(200, booked),
  [`GET ${api}/reservations/r2`]: () => json(200, pending),
  [`GET ${api}/customers`]: () =>
    json(200, {
      items: [
        { id: "c1", name: "Lia Prado", phone: "+5511987654321", email: null, is_blocked: false },
      ],
      next_cursor: null,
    }),
  ...extra,
});
const agenda = `/t/arenaalpha/agenda?dia=${DAY}`;

beforeEach(() => queryClient.clear());

test("o eixo cobre o que abre e o que acontece, em horas cheias", () => {
  const column = { key: "q1", title: "", courtId: "q1", date: DAY };
  expect(hoursOf([column], schedule())).toEqual({ start: 480, end: 1200 });
  const late = schedule({
    open: [{ court_id: "q1", starts_at: `${DAY}T21:30:00Z`, ends_at: "2099-01-21T05:00:00Z" }],
    reservations: [],
  });
  // Passa da meia-noite: o resto fica no dia seguinte.
  expect(hoursOf([column], late)).toEqual({ start: 1080, end: 1440 });
  expect(hoursOf([column], schedule({ open: [], reservations: [] }))).toEqual({
    start: 480,
    end: 1320,
  });
});

test("reserva para um cliente da lista, em um horário livre", async () => {
  let sent: unknown;
  let key: string | null = "";
  await open(
    agenda,
    arena({
      [`POST ${api}/reservations`]: (body, _url, headers) => {
        sent = body;
        key = headers.get("Idempotency-Key");
        return json(201, booked);
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Nova reserva" }));
  const sheet = await screen.findByRole("dialog", { name: "Nova reserva" });
  await userEvent.click(within(sheet).getByRole("button", { name: "Reservar" }));
  expect(await within(sheet).findByText("Escolha um cliente ou cadastre um novo.")).toBeTruthy();
  await userEvent.type(within(sheet).getByLabelText("Cliente"), "lia");
  await userEvent.click(await within(sheet).findByRole("button", { name: /Lia Prado/ }));
  await userEvent.click(await within(sheet).findByRole("radio", { name: "16:00" }));
  expect(await within(sheet).findByText("R$ 100,00")).toBeTruthy();
  await userEvent.click(within(sheet).getByRole("button", { name: "Reservar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent).toEqual({
    court_id: "q1",
    modality_id: "m1",
    starts_at: `${DAY}T19:00:00.000Z`,
    duration_minutes: 60,
    override_rules: false,
    quoted_total_cents: 10000,
    customer_id: "c1",
    new_customer: null,
    internal_notes: null,
  });
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
});

test("cliente novo entra pela própria reserva, e o conflito aparece sem perder nada", async () => {
  let sent: Record<string, unknown> = {};
  await open(
    agenda,
    arena({
      [`GET ${api}/customers`]: () => json(200, { items: [], next_cursor: null }),
      [`POST ${api}/reservations`]: (body) => {
        sent = body as Record<string, unknown>;
        return json(409, {
          code: "slot_unavailable",
          detail: "Este horário acabou de ser ocupado.",
        });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Nova reserva" }));
  const sheet = await screen.findByRole("dialog", { name: "Nova reserva" });
  await userEvent.type(within(sheet).getByLabelText("Cliente"), "Bia Reis");
  await userEvent.click(within(sheet).getByRole("button", { name: "Cadastrar “Bia Reis”" }));
  await userEvent.type(within(sheet).getByLabelText("Telefone"), "11912345678");
  await userEvent.click(await within(sheet).findByRole("radio", { name: "09:00" }));
  await userEvent.click(within(sheet).getByRole("button", { name: "Reservar" }));
  expect(await within(sheet).findByText("Este horário acabou de ser ocupado.")).toBeTruthy();
  expect(sent.new_customer).toEqual({ name: "Bia Reis", phone: "11912345678" });
  expect(within(sheet).getByLabelText("Nome")).toHaveProperty("value", "Bia Reis");
});

test("só quem pode vê a opção de reservar fora das regras", async () => {
  const outside = { ...quote, problem: "A quadra está fechada neste horário.", can_override: true };
  const handlers = { [`POST ${api}/reservations/quote`]: () => json(200, outside) };
  await opened(handlers, staff);
  expect(screen.queryByRole("switch")).toBeNull();
  cleanup();
  queryClient.clear();
  await opened(handlers, [...staff, "reservations.override_rules"]);
  expect(await screen.findByRole("switch", { name: "Reservar fora das regras" })).toBeTruthy();
});

async function opened(handlers: Handlers, can: string[]) {
  await open(agenda, arena(handlers, can));
  await userEvent.click(await screen.findByRole("button", { name: "Nova reserva" }));
  await userEvent.click(await screen.findByRole("radio", { name: "09:00" }));
  await screen.findByText("A quadra está fechada neste horário.");
}

test("o pedido é aprovado ali mesmo, e recusar substitui cancelar", async () => {
  let approved = false;
  const router = await open(
    agenda,
    arena({
      [`GET ${api}/reservations/r2`]: () =>
        json(200, approved ? { ...pending, status: "confirmed", actions: ["cancel"] } : pending),
      [`POST ${api}/reservations/r2/approve`]: () => {
        approved = true;
        return json(200, { ...pending, status: "confirmed", actions: ["cancel"] });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: /Téo Luz/ }));
  expect(router.state.location.search).toContain("reserva=r2");
  const sheet = await screen.findByRole("dialog", { name: "Téo Luz" });
  expect(await within(sheet).findByText("Esperando resposta")).toBeTruthy();
  expect(within(sheet).queryByRole("button", { name: "Cancelar reserva" })).toBeNull();
  expect(within(sheet).getByRole("button", { name: "Recusar" })).toBeTruthy();
  await userEvent.click(within(sheet).getByRole("button", { name: "Aprovar" }));
  expect(await within(sheet).findByText("Confirmada")).toBeTruthy();
});

test("cancelar pede o motivo antes", async () => {
  let sent: unknown;
  await open(
    `${agenda}&reserva=r1`,
    arena({
      [`POST ${api}/reservations/r1/cancel`]: (body) => {
        sent = body;
        return json(200, { ...booked, status: "cancelled", actions: [], cancel_reason: "Chuva" });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Cancelar reserva" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText(/Avise o cliente/)).toBeTruthy();
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar reserva" }));
  expect(sent).toBeUndefined();
  await userEvent.type(within(dialog).getByLabelText("Motivo"), "Chuva");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar reserva" }));
  await waitFor(() => expect(sent).toEqual({ reason: "Chuva" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("a reserva mostra os e-mails que o cliente recebeu e a mensagem pronta", async () => {
  const mail = { created_at: "2026-12-30T12:00:00Z", sent_at: null };
  await open(
    `${agenda}&reserva=r1`,
    arena({
      [`GET ${api}/reservations/r1/messages`]: () =>
        json(200, {
          items: [
            { ...mail, event: "confirmed", status: "sent", sent_at: "2026-12-30T12:01:00Z" },
            { ...mail, event: "reminder", status: "retrying" },
          ],
          sends: ["cancelled"],
          address: "lia@example.com",
          refused: false,
        }),
    }),
  );
  expect(await screen.findByText("por e-mail, enviado 30/12 às 09:01")).toBeTruthy();
  expect(screen.getByText(/ainda não saiu/)).toBeTruthy();
  expect(screen.getByText("Para lia@example.com")).toBeTruthy();
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Escrever no WhatsApp" });
  expect(link.href).toBe(booked.whatsapp_url);
  await userEvent.click(screen.getByRole("button", { name: "Cancelar reserva" }));
  expect(await screen.findByText(/O cliente recebe um e-mail/)).toBeTruthy();
});

test("a reserva de quem não recebe e-mail diz isso antes de a equipe responder", async () => {
  await open(`${agenda}&reserva=r1`, arena());
  expect(await screen.findByText("Este cliente não recebe e-mail.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Cancelar reserva" }));
  expect(await screen.findByText(/Avise o cliente: ele não recebe e-mail/)).toBeTruthy();
});

test("endereço recusado: a tela pede para avisar o cliente por outro meio", async () => {
  await open(
    `${agenda}&reserva=r1`,
    arena({
      [`GET ${api}/reservations/r1/messages`]: () =>
        json(200, {
          items: [
            {
              event: "confirmed",
              status: "refused",
              created_at: "2026-12-30T12:00:00Z",
              sent_at: null,
            },
          ],
          sends: ["cancelled"],
          address: "errado@example.com",
          refused: true,
        }),
    }),
  );
  expect(await screen.findByText(/recusado. Confira o endereço/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Cancelar reserva" }));
  expect(await screen.findByText(/o último e-mail para ele foi recusado/)).toBeTruthy();
  expect(screen.queryByText(/O cliente recebe um e-mail/)).toBeNull();
});

test("reagendar manda a versão e mostra o preço de antes", async () => {
  let sent: unknown;
  await open(
    `${agenda}&reserva=r1`,
    arena({
      [`POST ${api}/reservations/quote`]: () => json(200, { ...quote, total_cents: 14000 }),
      [`POST ${api}/reservations/r1/reschedule`]: (body) => {
        sent = body;
        return json(200, { ...booked, version: 2 });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Reagendar" }));
  const sheet = await screen.findByRole("dialog", { name: "Reagendar" });
  await userEvent.click(await within(sheet).findByRole("radio", { name: "16:00" }));
  expect(await within(sheet).findByText(/antes R\$\s100,00/)).toBeTruthy();
  await userEvent.click(within(sheet).getByRole("button", { name: "Reagendar" }));
  await waitFor(() =>
    expect(sent).toMatchObject({ version: 1, quoted_total_cents: 14000, court_id: "q1" }),
  );
});

test("quem só consulta vê a agenda sem criar nem bloquear", async () => {
  await open(agenda, arena({}, ["schedule.read"]));
  expect(await screen.findByRole("button", { name: /Lia Prado/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Nova reserva" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Bloquear" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Reservar:/ })).toBeNull();
});

test("bloquear todas as quadras de uma vez", async () => {
  let sent: unknown;
  await open(
    agenda,
    arena({
      [`GET ${api}/courts`]: () => json(200, [court, { ...court, id: "q2", name: "Areia 2" }]),
      [`POST ${api}/blocked-periods`]: (body) => {
        sent = body;
        return json(201, []);
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Bloquear" }));
  const sheet = await screen.findByRole("dialog", { name: "Bloquear horário" });
  await userEvent.click(within(sheet).getByRole("button", { name: "Todas" }));
  await userEvent.type(within(sheet).getByLabelText("Às"), "08:00");
  await userEvent.type(within(sheet).getByLabelText("Até as"), "12:00");
  await userEvent.type(within(sheet).getByLabelText("Motivo"), "Troca da areia");
  await userEvent.click(within(sheet).getByRole("button", { name: "Bloquear" }));
  await waitFor(() =>
    expect(sent).toEqual({
      court_ids: ["q1", "q2"],
      starts_at: `${DAY}T11:00:00.000Z`,
      ends_at: `${DAY}T15:00:00.000Z`,
      reason: "Troca da areia",
    }),
  );
});

test("com uma quadra só, o bloqueio já é dela", async () => {
  let sent: { court_ids?: string[] } = {};
  await open(
    agenda,
    arena({
      [`POST ${api}/blocked-periods`]: (body) => {
        sent = body as typeof sent;
        return json(201, []);
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Bloquear" }));
  const sheet = await screen.findByRole("dialog", { name: "Bloquear horário" });
  within(sheet).getByText(/Ninguém reserva Areia 1/);
  expect(within(sheet).queryByRole("button", { name: "Areia 1" })).toBeNull();
  await userEvent.type(within(sheet).getByLabelText("Às"), "08:00");
  await userEvent.type(within(sheet).getByLabelText("Até as"), "12:00");
  await userEvent.type(within(sheet).getByLabelText("Motivo"), "Troca da areia");
  await userEvent.click(within(sheet).getByRole("button", { name: "Bloquear" }));
  await waitFor(() => expect(sent.court_ids).toEqual(["q1"]));
});

test("a lista começa pelas próximas e filtra os pedidos", async () => {
  const asked: URLSearchParams[] = [];
  await open(
    "/t/arenaalpha/reservas",
    arena({
      [`GET ${api}/reservations`]: (_, url) => {
        asked.push(url.searchParams);
        return json(200, { items: [booked], next_cursor: null });
      },
    }),
  );
  expect(await screen.findByRole("button", { name: /Lia Prado/ })).toBeTruthy();
  expect(asked[0]?.get("soonest")).toBe("true");
  expect(asked[0]?.get("from")).toMatch(/^\d{4}-\d\d-\d\d$/);
  await userEvent.click(screen.getByRole("radio", { name: "Pedidos" }));
  await waitFor(() =>
    expect(asked.at(-1)?.getAll("status")).toEqual(["pending_approval", "awaiting_payment"]),
  );
  await userEvent.click(screen.getByRole("button", { name: /Lia Prado/ }));
  expect(await screen.findByRole("dialog", { name: "Lia Prado" })).toBeTruthy();
});
