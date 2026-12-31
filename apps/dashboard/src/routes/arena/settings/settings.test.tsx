import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { queryClient } from "@/api/queries";
import type {
  ArenaSettings,
  BookingRules,
  Hours,
  PaymentMethods,
  PaymentPolicy,
  SpecialDate,
} from "@/api/settings";
import { dayMonth, todayIn } from "@/lib/week";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const settings: ArenaSettings = {
  name: "Arena Alpha",
  timezone: "America/Sao_Paulo",
  description: null,
  whatsapp: "+5511987654321",
  phone: null,
  email: null,
  address_line: null,
  district: null,
  city: null,
  state: null,
  postal_code: "01310100",
  latitude: null,
  longitude: null,
  legal_name: null,
  document: null,
  social_links: {},
  version: 7,
};
const court = (id: string, name: string) => ({
  id,
  name,
  description: null,
  base_price_cents: 9000,
  capacity: null,
  features: [],
  has_lighting: true,
  is_covered: false,
  media_ids: [],
  modality_ids: [],
  position: 0,
  status: "active",
  version: 1,
});
const hours: Hours = {
  arena: { version: 2, ranges: [{ weekday: 1, open_minute: 480, close_minute: 1320 }] },
  courts: [],
};
const rules: BookingRules = {
  version: 5,
  courts: [],
  default: {
    min_duration_minutes: 60,
    max_duration_minutes: 180,
    duration_step_minutes: 30,
    start_step_minutes: 30,
    buffer_minutes: 0,
    late_tolerance_minutes: 15,
    min_advance_minutes: 60,
    max_advance_days: 21,
    requires_approval: false,
    approval_timeout_minutes: 120,
    cancel_until_minutes: 1440,
    reschedule_until_minutes: 1440,
    max_reschedules: 2,
    max_open_per_customer: 4,
  },
};
const policy: PaymentPolicy = {
  version: 9,
  policy: "on_site",
  deposit_type: null,
  deposit_value: null,
  require_payment_to_confirm: false,
  payment_timeout_minutes: 45,
  pix_key: null,
  pix_key_type: null,
  pix_holder_name: null,
};
const methods: PaymentMethods = {
  version: 9,
  methods: (["pix", "cash", "credit_card", "debit_card"] as const).map((method) => ({
    method,
    channel: "on_site" as const,
    is_active: method !== "cash",
    instructions: null,
  })),
};

const arena = (extra: Handlers = {}, permissions = ["settings.manage"]): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, context(alpha, "Gerente", permissions)),
  [`GET ${api}/settings`]: () => json(200, settings),
  [`GET ${api}/operating-hours`]: () => json(200, hours),
  [`GET ${api}/special-dates`]: () => json(200, []),
  [`GET ${api}/special-dates/holidays`]: () => json(200, []),
  [`GET ${api}/booking-rules`]: () => json(200, rules),
  [`GET ${api}/payment-settings`]: () => json(200, policy),
  [`GET ${api}/payment-methods`]: () => json(200, methods),
  ...extra,
});
const withCourts = ["settings.manage", "schedule.read"];
const courts = { [`GET ${api}/courts`]: () => json(200, [court("c1", "Areia 1")]) };
const at = (path: string) => `/t/arenaalpha/configuracoes${path}`;

beforeEach(() => queryClient.clear());

test("dados: o perfil vira endereço, e a recusa da API cai no campo certo", async () => {
  let refuse = true;
  let sent: Record<string, unknown> = {};
  await open(
    at(""),
    arena({
      [`PUT ${api}/settings`]: (body) => {
        sent = body as Record<string, unknown>;
        if (!refuse) return json(200, { ...settings, version: 8 });
        return json(422, {
          code: "validation_error",
          detail: "Confira os campos.",
          fields: { "social_links.instagram": "Use o endereço do Instagram." },
        });
      },
    }),
  );
  expect(await screen.findByDisplayValue("(11) 98765-4321")).toBeTruthy();
  expect(screen.getByDisplayValue("01310-100")).toBeTruthy();
  await userEvent.type(screen.getByLabelText("Instagram"), "@arenaalpha");
  await userEvent.type(screen.getByLabelText("Posição no mapa"), "aqui");
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText(/Use dois números separados por vírgula/)).toBeTruthy();
  await userEvent.clear(screen.getByLabelText("Posição no mapa"));
  await userEvent.type(screen.getByLabelText("Posição no mapa"), "-23.5505, -46.6333");

  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Use o endereço do Instagram.")).toBeTruthy();
  expect(screen.getByLabelText("Instagram").getAttribute("aria-invalid")).toBe("true");
  refuse = false;
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  expect(sent).toMatchObject({
    version: 7,
    description: null,
    latitude: "-23.550500",
    longitude: "-46.633300",
    social_links: { instagram: "https://instagram.com/arenaalpha", facebook: null },
  });
});

test("horários: copia o dia, e fechar de madrugada conta como dia seguinte", async () => {
  let sent: unknown;
  // Sem permissão para ver quadras, a tela nem pede a lista: o pedido reprovaria o teste.
  await open(
    at("/horarios"),
    arena({
      [`PUT ${api}/operating-hours`]: (body) => {
        sent = body;
        return json(200, { ...hours, arena: { ...(body as object), version: 3 } });
      },
    }),
  );
  const closes = await screen.findByLabelText("segunda: fecha");
  fireEvent.change(closes, { target: { value: "" } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar horário" }));
  expect(await screen.findByText("Preencha a hora de abrir e de fechar.")).toBeTruthy();
  fireEvent.change(closes, { target: { value: "01:00" } });
  expect(screen.getByText("Fecha no dia seguinte")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Copiar horário de segunda" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Copiar para dias úteis" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar horário" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  expect(sent).toEqual({
    version: 2,
    ranges: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, open_minute: 480, close_minute: 1500 })),
  });
  expect(screen.queryByLabelText("Horário de")).toBeNull();
});

test("horários: a quadra ganha semana própria e depois volta a seguir a arena", async () => {
  let current = hours;
  let sent: unknown;
  await open(
    at("/horarios?quadra=c1"),
    arena(
      {
        ...courts,
        [`GET ${api}/operating-hours`]: () => json(200, current),
        [`PUT ${api}/operating-hours/courts/c1`]: (body) => {
          sent = body;
          current = { ...hours, courts: [{ ...hours.arena, court_id: "c1", version: 1 }] };
          return json(200, current);
        },
        [`DELETE ${api}/operating-hours/courts/c1`]: () => {
          current = hours;
          return json(204, null);
        },
      },
      withCourts,
    ),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Definir horário próprio" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar horário de Areia 1" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  // Versão zero cria a semana da quadra, a partir da semana da arena.
  expect(sent).toEqual({ version: 0, ranges: hours.arena.ranges });
  await userEvent.click(await screen.findByRole("button", { name: "Voltar a seguir a arena" }));
  await userEvent.click(screen.getByRole("button", { name: "Seguir a arena" }));
  expect(await screen.findByRole("button", { name: "Definir horário próprio" })).toBeTruthy();
});

test("horários: um toque fecha a arena no feriado, e a data sai da sugestão", async () => {
  // Um feriado de hoje, para o teste não depender do dia em que roda.
  const today = todayIn("America/Sao_Paulo");
  const label = `${dayMonth(today)} Aniversário da cidade`;
  const dates: SpecialDate[] = [];
  let sent: unknown;
  await open(
    at("/horarios"),
    arena({
      [`GET ${api}/special-dates`]: (_, url) =>
        json(200, url.searchParams.get("year") === today.slice(0, 4) ? dates : []),
      [`GET ${api}/special-dates/holidays`]: (_, url) =>
        json(
          200,
          url.searchParams.get("year") === today.slice(0, 4)
            ? [{ date: today, name: "Aniversário da cidade", is_optional: false }]
            : [],
        ),
      [`POST ${api}/special-dates`]: (body) => {
        sent = body;
        dates.push({ id: "d1", court_id: null, ...(body as Omit<SpecialDate, "id" | "court_id">) });
        return json(201, dates[0]);
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: label }));
  expect(await screen.findByText("Aniversário da cidade")).toBeTruthy();
  expect(sent).toEqual({
    date: today,
    is_closed: true,
    label: "Aniversário da cidade",
    ranges: [],
  });
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  expect(screen.getByRole("button", { name: "Apagar" })).toBeTruthy();
});

test("reservas: a quadra só grava o que é diferente da arena", async () => {
  let sent: Record<string, unknown> = {};
  let current = rules;
  await open(
    at("/reservas?quadra=c1"),
    arena(
      {
        ...courts,
        [`GET ${api}/booking-rules`]: () => json(200, current),
        [`PUT ${api}/booking-rules/courts/c1`]: (body) => {
          sent = body as Record<string, unknown>;
          const { version: _, ...overrides } = sent;
          current = {
            ...rules,
            courts: [{ court_id: "c1", version: 1, overrides, effective: rules.default }],
          } as BookingRules;
          return json(200, current);
        },
      },
      withCourts,
    ),
  );
  const approval = await screen.findByLabelText("A reserva é confirmada");
  expect(within(approval).getByRole("option", { name: "Igual à arena: Na hora" })).toBeTruthy();
  await userEvent.selectOptions(approval, "Depois que a equipe aprovar");
  await userEvent.click(screen.getByRole("button", { name: "Salvar regras de Areia 1" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  const { version, requires_approval, ...rest } = sent;
  expect([version, requires_approval]).toEqual([0, true]);
  expect(Object.values(rest).every((value) => value === null)).toBe(true);
  expect(await screen.findByRole("button", { name: "Voltar a seguir a arena" })).toBeTruthy();
});

test("reservas: um valor fora da lista continua disponível", async () => {
  await open(at("/reservas"), arena());
  const limit = await screen.findByLabelText<HTMLSelectElement>("Reservas futuras por cliente");
  expect(limit.value).toBe("4");
  const days = screen.getByLabelText<HTMLSelectElement>("Antecedência máxima");
  expect(days.selectedOptions[0]?.textContent).toBe("21 dias antes");
});

test("pagamentos: a forma salva nesta tela não vira conflito na política", async () => {
  let saved = methods;
  let sent: Record<string, unknown> = {};
  await open(
    at("/pagamentos"),
    arena({
      [`PUT ${api}/payment-methods`]: (body) => {
        saved = { ...(body as PaymentMethods), version: 10 };
        return json(200, saved);
      },
      [`GET ${api}/payment-methods`]: () => json(200, saved),
      [`PUT ${api}/payment-settings`]: (body) => {
        sent = body as Record<string, unknown>;
        if (!sent.pix_key) {
          return json(422, {
            code: "validation_error",
            detail: "Confira os campos.",
            fields: { pix_key: "Informe a chave PIX." },
          });
        }
        return json(200, { ...policy, ...sent, version: 11 });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Dinheiro" }));
  await userEvent.click(screen.getByRole("switch", { name: "A arena aceita" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByText("Não aceita")).toBeNull());

  await userEvent.click(screen.getByRole("radio", { name: "Um sinal antes" }));
  await userEvent.type(screen.getByLabelText("Porcentagem"), "100");
  await userEvent.click(screen.getByRole("button", { name: "Salvar pagamento" }));
  expect(await screen.findByText("Use um número de 1 a 99.")).toBeTruthy();
  await userEvent.clear(screen.getByLabelText("Porcentagem"));
  await userEvent.type(screen.getByLabelText("Porcentagem"), "30");
  await userEvent.click(screen.getByRole("button", { name: "Salvar pagamento" }));
  expect(await screen.findByText("Informe a chave PIX.")).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText("Tipo da chave"), "E-mail");
  await userEvent.type(screen.getByLabelText("Chave"), "pix@example.com");
  await userEvent.type(screen.getByLabelText("Nome de quem recebe"), "Arena Alpha");
  await userEvent.click(screen.getByRole("button", { name: "Salvar pagamento" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  expect(sent).toEqual({
    version: 10,
    policy: "deposit",
    deposit_type: "percent",
    deposit_value: 30,
    // O que a tela não mostra volta como estava.
    require_payment_to_confirm: false,
    payment_timeout_minutes: 45,
    pix_key: "pix@example.com",
    pix_key_type: "email",
    pix_holder_name: "Arena Alpha",
  });
});
