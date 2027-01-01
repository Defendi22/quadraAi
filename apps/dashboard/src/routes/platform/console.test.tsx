import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { ArenaDetail, Entitlements, Plan, PlanModule } from "@/api/console";
import { type Handlers, json, open, person, signedIn } from "@/test-app";
import { describe } from "./history";

const plan = (id: string, name: string, more: Partial<Plan> = {}): Plan => ({
  id,
  code: id,
  name,
  description: "",
  price_cents: null,
  is_active: true,
  modules: ["online_booking"],
  limits: { active_courts: 3, staff_users: 2 },
  arenas: 0,
  version: 1,
  ...more,
});
const module = (key: string, name: string, depends_on: string | null = null): PlanModule => ({
  key,
  name,
  description: "",
  depends_on,
  released: true,
});
const modules = [
  module("online_booking", "Reservas online"),
  module("finance", "Gestão financeira"),
  module("online_payments", "Pagamentos online", "finance"),
];
const premium = plan("p2", "Premium", {
  price_cents: 39_900,
  modules: modules.map(({ key }) => key),
  limits: { active_courts: null, staff_users: null },
  arenas: 12,
  version: 4,
});
const inicial = plan("p1", "Inicial", { price_cents: 9_900 });

const arena: ArenaDetail = {
  id: "a1",
  slug: "arenaalpha",
  name: "Arena Alpha",
  status: "active",
  plan_name: "Premium",
  subscription_status: "active",
  has_owner: true,
  created_at: "2026-12-01T12:00:00Z",
  timezone: "America/Manaus",
  published_at: null,
  owners_active: 1,
  owner_invitation: null,
  subscription: {
    plan_id: "p2",
    status: "active",
    situation: "current",
    contracted_price_cents: 35_000,
    current_period_end: "2027-01-10",
    trial_ends_on: null,
    internal_note: null,
    version: 3,
  },
  domains: [
    {
      id: "d1",
      hostname: "arenaalpha.localhost",
      url: "http://arenaalpha.localhost:8080",
      kind: "platform",
      status: "active",
      is_primary: true,
    },
  ],
  history: [],
};
const rights: Entitlements = {
  modules: modules.map(({ key, name }) => ({
    key,
    name,
    in_plan: true,
    available: true,
    enabled: key !== "online_payments",
    released: true,
    exception: null,
  })),
  limits: [
    { key: "active_courts", in_plan: null, limit: null, used: 5, exception: null },
    { key: "staff_users", in_plan: null, limit: null, used: 2, exception: null },
  ],
};

const console_: Handlers = {
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, is_platform_admin: true, tenants: [] }),
  "GET /api/platform/plans": () => json(200, [inicial, premium]),
  "GET /api/platform/modules": () => json(200, modules),
  "GET /api/platform/tenants/a1": () => json(200, arena),
  "GET /api/platform/tenants/a1/entitlements": () => json(200, rights),
};

test("plano: diminuir o que arenas já usam pede confirmação", async () => {
  let sent: unknown;
  await open("/platform/planos/p2", {
    ...console_,
    "PUT /api/platform/plans/p2": (body) => {
      sent = body;
      return json(200, { ...premium, ...(body as object), version: 5 });
    },
  });
  // Tirar a base leva junto o que depende dela.
  await userEvent.click(await screen.findByRole("switch", { name: "Gestão financeira" }));
  const payments = screen.getByRole<HTMLButtonElement>("switch", { name: "Pagamentos online" });
  expect(payments.getAttribute("aria-checked")).toBe("false");
  expect(payments.disabled).toBe(true);
  await userEvent.click(screen.getByRole("switch", { name: "Sem limite de quadras ativas" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText(/Use um número a partir de 1/)).toBeTruthy();
  await userEvent.type(screen.getByLabelText("Quadras ativas"), "8");
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

  const dialog = await screen.findByRole("alertdialog", { name: /plano de 12 arenas/ });
  expect(dialog.textContent).toContain("Gestão financeira sai do plano.");
  expect(dialog.textContent).toContain("Pagamentos online sai do plano.");
  expect(dialog.textContent).toContain("Quadras ativas: o limite cai para 8.");
  expect(sent).toBeUndefined();
  await userEvent.click(within(dialog).getByRole("button", { name: "Salvar assim mesmo" }));
  await waitFor(() =>
    expect(sent).toEqual({
      name: "Premium",
      description: "",
      price_cents: 39_900,
      is_active: true,
      modules: ["online_booking"],
      limits: { active_courts: 8, staff_users: null },
      version: 4,
    }),
  );
  expect(await screen.findByText("Salvo")).toBeTruthy();
});

test("contrato: trocar de plano traz o preço dele e avisa o que muda", async () => {
  let sent: unknown;
  await open("/platform/a1/contrato", {
    ...console_,
    "PUT /api/platform/tenants/a1/subscription": (body) => {
      sent = body;
      return json(200, { ...arena, plan_name: "Inicial" });
    },
  });
  await userEvent.click(await screen.findByRole("button", { name: "Editar contrato" }));
  const price = screen.getByLabelText<HTMLInputElement>("Preço por mês");
  expect(price.value).toBe("350,00");
  await screen.findByRole("option", { name: "Inicial" });
  await userEvent.selectOptions(screen.getByLabelText("Plano"), "p1");
  expect(price.value).toBe("99,00");
  // Pagamentos online estava desligado: não é perda para esta arena.
  expect(await screen.findByText(/Param de funcionar: Gestão financeira\./)).toBeTruthy();
  expect(screen.getByText(/a arena usa 5 e o plano vai até 3/)).toBeTruthy();

  await userEvent.click(screen.getByRole("radio", { name: "Em teste" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar contrato" }));
  expect(await screen.findByText("Informe até quando vai o teste.")).toBeTruthy();
  await userEvent.type(screen.getByLabelText("Teste até"), "2099-01-31");
  await userEvent.type(screen.getByLabelText("Observação interna"), "Ligar em janeiro");
  await userEvent.click(screen.getByRole("button", { name: "Salvar contrato" }));
  await waitFor(() =>
    expect(sent).toEqual({
      version: 3,
      plan_id: "p1",
      status: "trialing",
      contracted_price_cents: 9_900,
      current_period_end: "2027-01-10",
      trial_ends_on: "2099-01-31",
      internal_note: "Ligar em janeiro",
    }),
  );
});

test("exceção: vale até o fim do dia no relógio da arena", async () => {
  let sent: unknown;
  await open("/platform/a1/contrato", {
    ...console_,
    "POST /api/platform/tenants/a1/features": (body) => {
      sent = body;
      return json(200, {});
    },
  });
  await userEvent.click(
    await screen.findByRole("button", { name: "Criar exceção: Quadras ativas" }),
  );
  await userEvent.click(screen.getByRole("switch", { name: "Sem limite de quadras ativas" }));
  await userEvent.type(screen.getByLabelText("Limite desta arena"), "6");
  await userEvent.type(screen.getByLabelText("Vale até"), "2099-01-31");
  await userEvent.type(screen.getByLabelText("Motivo"), "Cortesia de verão");
  await userEvent.click(screen.getByRole("button", { name: "Salvar exceção" }));
  await waitFor(() =>
    expect(sent).toEqual({
      limit_key: "active_courts",
      limit_value: 6,
      reason: "Cortesia de verão",
      // Manaus fica quatro horas atrás de UTC.
      expires_at: "2099-02-01T04:00:00.000Z",
    }),
  );
});

test("endereço: desativar pede motivo e some do topo da arena", async () => {
  let sent: unknown;
  await open("/platform/a1", {
    ...console_,
    "POST /api/platform/domains/d1/disable": (body) => {
      sent = body;
      const [domain] = arena.domains;
      return json(200, { ...arena, domains: [{ ...domain, status: "disabled" }] });
    },
  });
  expect(await screen.findByRole("link", { name: "Abrir página pública" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Desativar arenaalpha.localhost" }));
  await userEvent.click(screen.getByRole("button", { name: "Desativar endereço" }));
  expect(await screen.findByText("Escreva o motivo.")).toBeTruthy();
  expect(sent).toBeUndefined();
  await userEvent.type(screen.getByLabelText("Motivo"), "Uso indevido");
  await userEvent.click(screen.getByRole("button", { name: "Desativar endereço" }));
  expect(await screen.findByText("Desativado")).toBeTruthy();
  expect(sent).toEqual({ reason: "Uso indevido" });
  expect(screen.queryByRole("link", { name: "Abrir página pública" })).toBeNull();
});

test("convidar proprietário pede a senha de quem está no console", async () => {
  const sent: unknown[] = [];
  await open("/platform/a1", {
    ...console_,
    "POST /api/platform/tenants/a1/owner-invitation": (body) => {
      sent.push(body);
      return sent.length === 1
        ? json(403, {
            code: "password_mismatch",
            detail: "A senha não confere.",
            fields: { password: "A senha não confere." },
          })
        : json(200, {
            ...arena,
            owner_invitation: { email: "nova@example.com", expires_at: "2099-01-08T12:00:00Z" },
          });
    },
  });
  await userEvent.click(await screen.findByRole("button", { name: "Convidar proprietário" }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.type(dialog.getByLabelText("E-mail"), "nova@example.com");
  await userEvent.click(dialog.getByRole("button", { name: "Enviar convite" }));
  expect(await dialog.findByText("Informe sua senha.")).toBeTruthy();
  expect(sent).toEqual([]);
  await userEvent.type(dialog.getByLabelText("Sua senha"), "errada");
  await userEvent.click(dialog.getByRole("button", { name: "Enviar convite" }));
  expect(await dialog.findByText("A senha não confere.")).toBeTruthy();
  await userEvent.type(dialog.getByLabelText("Sua senha"), "-certa");
  await userEvent.click(dialog.getByRole("button", { name: "Enviar convite" }));
  expect(await screen.findByText(/Convite enviado para nova@example.com/)).toBeTruthy();
  expect(sent[1]).toEqual({ email: "nova@example.com", password: "errada-certa" });
});

test("histórico do console diz o que mudou", () => {
  const read = (action: string, changes: Record<string, unknown>) =>
    describe({ action, changes }, modules);
  expect(
    read("tenant.plan_changed", {
      plan: ["Premium", "Inicial"],
      contracted_price_cents: [null, 9_900],
      trial_ends_on: ["2027-01-10", null],
      status: ["trialing", "active"],
    }),
  ).toEqual({
    title: "Plano trocado",
    details: [
      "Plano: de Premium para Inicial",
      "Preço: de sem preço para R$\u00a099,00",
      "Fim do teste: de 10 jan 2027 para sem data",
      "Situação: de Em teste para Ativo",
    ],
  });
  expect(read("tenant.feature_set", { limit_key: "active_courts" }).details).toEqual([
    "Quadras ativas: sem limite",
  ]);
  expect(read("tenant.feature_set", { module_key: "finance", effect: "deny" }).details).toEqual([
    "Gestão financeira: bloqueado",
  ]);
  expect(read("tenant.feature_removed", { removed: "finance" }).details).toEqual([
    "Gestão financeira",
  ]);
});

test("jogos no período: soma as arenas, compara com antes e troca o período", async () => {
  const user = userEvent.setup();
  const totals = { total: 1240, previous: 1000, online: 700, staff: 0, recurring: 540, arenas: 3 };
  const none = { total: 0, previous: 2, online: 0, staff: 0, recurring: 0, arenas: 0 };
  const asked: (string | null)[] = [];
  await open("/platform", {
    ...console_,
    "GET /api/platform/tenants": () => json(200, { items: [arena], next_cursor: null }),
    "GET /api/platform/tenants/counts": () =>
      json(200, { active: 3, suspended: 0, cancelled: 0, without_owner: 0 }),
    "GET /api/platform/metrics/reservations": (_, url) => {
      asked.push(url.searchParams.get("days"));
      return json(200, url.searchParams.get("days") === "7" ? none : totals);
    },
  });
  const block = await screen.findByRole("region", { name: "Jogos no período" });
  expect(block.textContent).toContain("1.240");
  expect(block.textContent).toContain(
    "Em 3 arenas: 700 pela página e 540 de horário fixo. 240 a mais que nos 30 dias anteriores.",
  );
  await user.click(screen.getByRole("radio", { name: "7 dias" }));
  await waitFor(() => expect(block.textContent).toContain("2 a menos que nos 7 dias anteriores."));
  expect(block.textContent).not.toContain("arenas:");
  expect(asked).toEqual(["30", "7"]);
});
