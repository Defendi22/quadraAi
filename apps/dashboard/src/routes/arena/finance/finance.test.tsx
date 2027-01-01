import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Schemas } from "@/api/client";
import type { Account, Entry } from "@/api/payments";
import { queryClient } from "@/api/queries";
import type { ReservationDetail } from "@/api/reservations";
import { todayIn } from "@/lib/week";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";
import { periodOf } from "./cash";

const api = "/api/v1/tenants/a1";
const today = todayIn("America/Sao_Paulo");
const row: ReservationDetail = {
  id: "r1",
  code: "K7M2QX",
  court_id: "q1",
  court_name: "Areia 1",
  modality_id: "m1",
  modality_name: "Futevôlei",
  customer: { id: "c1", name: "Lia Prado", phone: null },
  starts_at: "2099-01-20T13:00:00Z",
  ends_at: "2099-01-20T14:00:00Z",
  status: "confirmed",
  source: "online",
  total_cents: 10000,
  deposit_cents: 3000,
  expires_at: null,
  version: 1,
  created_at: "2026-12-30T12:00:00Z",
  price_lines: [{ name: "Preço base", minutes: 60, price_cents: 10000 }],
  payment_method: "debit_card",
  customer_notes: null,
  internal_notes: null,
  cancel_reason: null,
  recurring_id: null,
  free_cancel_until: "2099-01-19T13:00:00Z",
  history: [],
  actions: ["cancel"],
  whatsapp_url: null,
};
const paid: Entry = {
  id: "p1",
  kind: "payment",
  method: "pix",
  amount_cents: 3000,
  paid_on: "2026-12-30",
  created_at: "2026-12-30T12:00:00Z",
  recorded_by: "Rui",
  voided_at: null,
  voided_by: null,
  void_reason: null,
  can_void: true,
};
const account = (extra: Partial<Account> = {}): Account => ({
  reservation_id: "r1",
  total_cents: 10000,
  deposit_cents: 3000,
  paid_cents: 0,
  returned_cents: 0,
  net_cents: 0,
  missing_cents: 10000,
  situation: "unpaid",
  due: "deposit",
  due_cents: 3000,
  closed_at: null,
  cancelled_late: false,
  entries: [],
  ...extra,
});
const halfway = account({
  paid_cents: 3000,
  net_cents: 3000,
  missing_cents: 7000,
  situation: "partial",
  due: null,
  due_cents: 0,
  entries: [paid],
});
const methods: Schemas["PaymentMethodsOutput"] = {
  version: 1,
  methods: (["pix", "cash", "debit_card", "credit_card"] as const).map((method) => ({
    method,
    channel: "on_site",
    is_active: method !== "credit_card",
    instructions: null,
  })),
};
const pending: Schemas["PendingAccount"] = {
  reservation_id: "r1",
  code: "K7M2QX",
  court_name: "Areia 1",
  modality_name: "Futevôlei",
  customer: { id: "c1", name: "Lia Prado", phone: null },
  starts_at: "2026-12-30T13:00:00Z",
  ends_at: "2026-12-30T14:00:00Z",
  status: "completed",
  total_cents: 10000,
  net_cents: 3000,
  due_cents: 7000,
  cancelled_late: false,
};
const everything = [
  "reservations.read",
  "reservations.write",
  "finance.read",
  "payments.record",
  "payments.refund",
];
const arena = (extra: Handlers = {}, can = everything, modules = ["finance"]): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, { ...context(alpha, "Dona", can), modules }),
  [`GET ${api}/reservations/r1`]: () => json(200, row),
  [`GET ${api}/reservations/r1/payments`]: () => json(200, account()),
  [`GET ${api}/payment-methods`]: () => json(200, methods),
  [`GET ${api}/payments/pending/totals`]: () => json(200, []),
  ...extra,
});
const reservation = "/t/arenaalpha/reservas?reserva=r1";
const section = async () => screen.findByRole("region", { name: "Pagamento" });
const clean = (element: HTMLElement) => (element.textContent ?? "").replaceAll("\u00a0", " ");

beforeEach(() => queryClient.clear());

test("o sinal já vem com o valor e o PIX, e uma repetição usa a mesma chave", async () => {
  const sent: unknown[] = [];
  const keys: (string | null)[] = [];
  let current = account();
  await open(
    reservation,
    arena({
      [`GET ${api}/reservations/r1/payments`]: () => json(200, current),
      [`POST ${api}/reservations/r1/payments`]: (body, _url, headers) => {
        sent.push(body);
        keys.push(headers.get("Idempotency-Key"));
        if (sent.length === 1) return json(503, { code: "unavailable", detail: "Tente de novo." });
        current = halfway;
        return json(201, current);
      },
    }),
  );
  await screen.findByText("Falta o sinal");
  expect(clean(await section())).toContain("Falta o sinalR$ 30,00");
  await userEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
  const form = await screen.findByRole("dialog", { name: "Registrar pagamento" });
  expect(within(form).getByLabelText("Valor")).toHaveProperty("value", "30,00");
  expect(within(form).getByRole("radio", { name: "PIX" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  // A arena não aceita crédito.
  expect(within(form).queryByRole("radio", { name: "Cartão de crédito" })).toBeNull();
  await userEvent.click(within(form).getByRole("button", { name: "Registrar" }));
  expect(await within(form).findByText("Tente de novo.")).toBeTruthy();
  await userEvent.click(within(form).getByRole("button", { name: "Registrar" }));
  await waitFor(() => expect(screen.queryByText("Recebido em")).toBeNull());
  const body = { method: "pix", amount_cents: 3000, paid_on: today };
  expect(sent).toEqual([body, body]);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  const text = clean(await section());
  for (const part of ["Pago em parte", "30/12, por Rui", "FaltaR$ 70,00"]) {
    expect(text).toContain(part);
  }
});

test("a recusa do servidor aparece no campo do valor", async () => {
  await open(
    reservation,
    arena({
      [`GET ${api}/reservations/r1/payments`]: () => json(200, halfway),
      [`POST ${api}/reservations/r1/payments`]: () =>
        json(422, {
          code: "validation_error",
          detail: "Confira os campos destacados.",
          fields: { amount_cents: "O valor passa do que falta receber por esta reserva." },
        }),
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Registrar pagamento" }));
  const form = await screen.findByRole("dialog", { name: "Registrar pagamento" });
  const amount = within(form).getByLabelText("Valor");
  // Sem o sinal para cobrar, vale a forma que o cliente escolheu.
  expect(
    within(form).getByRole("radio", { name: "Cartão de débito" }).getAttribute("aria-checked"),
  ).toBe("true");
  await userEvent.clear(amount);
  await userEvent.type(amount, "abc");
  await userEvent.click(within(form).getByRole("button", { name: "Registrar" }));
  expect(await within(form).findByText("Escreva um valor como 50 ou 50,50.")).toBeTruthy();
  await userEvent.clear(amount);
  await userEvent.type(amount, "900");
  await userEvent.click(within(form).getByRole("button", { name: "Registrar" }));
  expect(await within(form).findByText(/passa do que falta receber/)).toBeTruthy();
});

test("lançamento errado é cancelado com motivo e continua à vista", async () => {
  let sent: unknown;
  let current = halfway;
  await open(
    reservation,
    arena({
      [`GET ${api}/reservations/r1/payments`]: () => json(200, current),
      [`POST ${api}/payments/p1/void`]: (body) => {
        sent = body;
        current = account({
          entries: [
            {
              ...paid,
              voided_at: "2026-12-31T12:00:00Z",
              voided_by: "Ana",
              void_reason: "Repetido",
              can_void: false,
            },
          ],
        });
        return json(200, current);
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: /^Cancelar o lançamento/ }));
  const dialog = await screen.findByRole("alertdialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar lançamento" }));
  expect(sent).toBeUndefined();
  await userEvent.type(within(dialog).getByLabelText("Motivo"), "Repetido");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar lançamento" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent).toEqual({ reason: "Repetido" });
  expect(clean(await section())).toContain("Cancelado por Ana: Repetido");
  expect(screen.queryByRole("button", { name: /^Cancelar o lançamento/ })).toBeNull();
});

test("cancelada depois de paga: devolver ou ficar com o valor", async () => {
  let sent: unknown;
  let current = account({
    paid_cents: 3000,
    net_cents: 3000,
    missing_cents: 7000,
    situation: "partial",
    due: "refund",
    cancelled_late: true,
    entries: [paid],
  });
  await open(
    reservation,
    arena({
      [`GET ${api}/reservations/r1`]: () => json(200, { ...row, status: "cancelled", actions: [] }),
      [`GET ${api}/reservations/r1/payments`]: () => json(200, current),
      [`POST ${api}/reservations/r1/account`]: (body) => {
        sent = body;
        current = { ...current, due: null, due_cents: 0, closed_at: "2026-12-31T12:00:00Z" };
        return json(200, current);
      },
    }),
  );
  await screen.findByText("Falta devolver");
  const text = clean(await section());
  expect(text).toContain("Falta devolverR$ 30,00");
  expect(text).toContain("Cancelada depois do prazo");
  await userEvent.click(screen.getByRole("button", { name: "Registrar devolução" }));
  const form = await screen.findByRole("dialog", { name: "Registrar devolução" });
  expect(within(form).getByLabelText("Valor")).toHaveProperty("value", "30,00");
  await userEvent.click(within(form).getByRole("button", { name: "Voltar" }));
  await userEvent.click(await screen.findByRole("button", { name: "Ficar com o valor" }));
  expect(await screen.findByText(/Fora das pendências desde/)).toBeTruthy();
  expect(sent).toEqual({ closed: true });
  expect(screen.getByRole("button", { name: "Voltar às pendências" })).toBeTruthy();
});

test("o aviso de cancelar a reserva lembra o que já foi recebido", async () => {
  await open(
    reservation,
    arena({ [`GET ${api}/reservations/r1/payments`]: () => json(200, halfway) }),
  );
  await section();
  await screen.findByText("Pago em parte");
  await userEvent.click(screen.getByRole("button", { name: "Cancelar reserva" }));
  expect(clean(await screen.findByRole("alertdialog"))).toContain("já recebeu R$ 30,00");
});

test("a recepção recebe, mas não devolve nem encerra a conta", async () => {
  await open(
    reservation,
    arena({ [`GET ${api}/reservations/r1/payments`]: () => json(200, halfway) }, [
      "reservations.read",
      "payments.record",
    ]),
  );
  expect(await screen.findByRole("button", { name: "Registrar pagamento" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Registrar devolução" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Financeiro" })).toBeNull();
});

test("com o módulo desligado, a reserva mostra só o preço", async () => {
  // A conta não é pedida: o servidor falso recusaria.
  const { [`GET ${api}/reservations/r1/payments`]: _, ...rest } = arena({}, everything, []);
  await open(reservation, rest);
  expect(clean(await section())).toContain("TotalR$ 100,00");
  expect(screen.queryByRole("button", { name: "Registrar pagamento" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Financeiro" })).toBeNull();
});

test("os períodos do caixa viram o mês e o ano certos", () => {
  expect(periodOf("hoje", "2027-01-03")).toEqual({ from: "2027-01-03", to: "2027-01-03" });
  expect(periodOf("semana", "2027-01-03")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
  expect(periodOf("mes", "2027-01-03")).toEqual({ from: "2027-01-01", to: "2027-01-03" });
  expect(periodOf("anterior", "2027-01-03")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  expect(periodOf("anterior", "2028-03-31")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
});

test("caixa: totais por forma, devolução com sinal de menos e período no endereço", async () => {
  const asked: string[] = [];
  const entry = {
    ...paid,
    reservation_id: "r1",
    reservation_code: "K7M2QX",
    customer: row.customer,
  };
  const router = await open(
    "/t/arenaalpha/financeiro",
    arena({
      [`GET ${api}/payments`]: () =>
        json(200, {
          items: [
            { ...entry, id: "p2", kind: "refund", method: "cash", amount_cents: 1000 },
            { ...entry, voided_at: "2026-12-31T12:00:00Z" },
          ],
          next_cursor: null,
        }),
      [`GET ${api}/payments/totals`]: (_body, url) => {
        asked.push(url.search);
        return json(200, {
          received_cents: 18000,
          refunded_cents: 1000,
          net_cents: 17000,
          methods: [{ method: "cash", received_cents: 18000, refunded_cents: 1000 }],
        });
      },
    }),
  );
  const totals = clean(await screen.findByRole("region", { name: "Saldo" }));
  for (const part of ["R$ 170,00", "Recebido R$ 180,00, devolvido R$ 10,00", "Dinheiro"]) {
    expect(totals).toContain(part);
  }
  const list = clean(screen.getByRole("region", { name: "Lançamentos" }));
  expect(list).toContain("devolução em dinheiro");
  expect(list).toContain("−R$ 10,00");
  expect(list).toContain("Cancelado");
  await userEvent.click(screen.getByRole("radio", { name: "Escolher" }));
  expect(router.state.location.search).toBe(`?periodo=escolher&de=${today}&ate=${today}`);
  await userEvent.click(screen.getByRole("radio", { name: "Mês passado" }));
  const { from, to } = periodOf("anterior", today);
  await waitFor(() => expect(asked.at(-1)).toBe(`?from=${from}&to=${to}`));
  expect(router.state.location.search).toBe("?periodo=anterior");
});

test("pendências: cada lista com o seu total, e a linha abre a reserva", async () => {
  const router = await open(
    "/t/arenaalpha/financeiro/pendencias",
    arena({
      [`GET ${api}/payments/pending/totals`]: () =>
        json(200, [
          { due: "receive", count: 1, total_cents: 7000 },
          { due: "refund", count: 1, total_cents: 5000 },
        ]),
      [`GET ${api}/payments/pending`]: (_body, url) =>
        json(200, {
          items:
            url.searchParams.get("due") === "refund"
              ? [{ ...pending, status: "cancelled", cancelled_late: true, due_cents: 5000 }]
              : [pending],
          next_cursor: null,
        }),
    }),
  );
  expect(await screen.findByText("Pagou R$ 30,00 de R$ 100,00")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Pendências, 2" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: /R\$\s70,00/ })).toBeTruthy();
  await userEvent.click(screen.getByRole("radio", { name: /A devolver/ }));
  expect(await screen.findByText("Cancelada fora do prazo")).toBeTruthy();
  expect(router.state.location.search).toBe("?ver=devolver");
  await userEvent.click(screen.getByRole("button", { name: /^Lia Prado/ }));
  expect(await screen.findByRole("dialog", { name: "Lia Prado" })).toBeTruthy();
  expect(router.state.location.search).toBe("?ver=devolver&reserva=r1");
});

test("a visão geral avisa dos pagamentos pendentes", async () => {
  await open(
    "/t/arenaalpha",
    arena(
      {
        [`GET ${api}/schedule`]: () =>
          json(200, {
            timezone: "America/Sao_Paulo",
            courts: [{ id: "q1", name: "Areia 1", status: "active" }],
            open: [],
            reservations: [],
            blocks: [],
          }),
        [`GET ${api}/payments/pending/totals`]: () =>
          json(200, [
            { due: "receive", count: 2, total_cents: 7000 },
            { due: "deposit", count: 1, total_cents: 3000 },
          ]),
      },
      [...everything, "schedule.read"],
    ),
  );
  const link = await screen.findByRole("link", { name: "3 pagamentos pendentes" });
  expect(link.getAttribute("href")).toBe("/t/arenaalpha/financeiro/pendencias");
});
