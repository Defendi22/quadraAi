import { expect, test } from "vitest";
import { describe } from "./history";
import { formatMoney } from "./money";

const names = {
  u1: "Marina",
  c1: "Areia 1",
  m1: "Futsal",
  m2: "Padel",
  r1: "Recepção",
  r2: "Financeiro",
  s1: "Rui",
  staff: "Funções personalizadas",
};
const entry = (action: string, changes: Record<string, unknown> = {}, extra = {}) => ({
  id: "x",
  action,
  entity_type: action.split(".")[0] ?? "",
  entity_id: null as string | null,
  actor_kind: "staff",
  actor_user_id: "u1",
  changes,
  created_at: "2026-12-31T12:00:00Z",
  ...extra,
});
const read = (...args: Parameters<typeof entry>) => {
  const { actor, verb, subject, changes } = describe(entry(...args), names);
  return [`${actor} ${verb} ${subject}`.trim(), changes];
};

test("quadra: preço em reais, modalidades pelo nome e situação traduzida", () => {
  expect(
    read(
      "court.updated",
      {
        base_price_cents: [9000, 12000],
        modality_ids: [["m1"], ["m1", "m2"]],
        status: ["active", "maintenance"],
        media_ids: [[], ["f1"]],
        capacity: [null, 8],
        algo_novo: [1, 2],
      },
      { entity_id: "c1" },
    ),
  ).toEqual([
    "Marina alterou a quadra Areia 1",
    [
      { label: "Preço base", before: formatMoney(9000), after: formatMoney(12000) },
      { label: "Modalidades", before: "Futsal", after: "Futsal e Padel" },
      { label: "Situação", before: "Ativa", after: "Em manutenção" },
      { label: "Fotos" },
      { label: "Capacidade", before: "vazio", after: "8" },
    ],
  ]);
});

test("item apagado usa o nome que ficou no registro", () => {
  expect(read("facility.deleted", { name: ["Bar", null] }, { entity_id: "sumiu" })).toEqual([
    "Marina tirou da estrutura Bar",
    [],
  ]);
  expect(
    read("special_date.created", { date: [null, "2027-02-20"], is_closed: [null, true] }),
  ).toEqual([
    "Marina marcou a data especial 20/02/2027",
    [{ label: "Neste dia", after: "fechado" }],
  ]);
});

test("horário e regras dizem se valem para a arena ou para uma quadra", () => {
  const hours = {
    domingo: [[], ["09:00-12:00"]],
    segunda: [["08:00-22:00"], []],
  };
  const type = { entity_type: "operating_hours" };
  expect(read("hours.updated", hours, type)).toEqual([
    "Marina mudou o horário da arena",
    [
      { label: "Segunda", before: "08:00 às 22:00", after: "fechado" },
      { label: "Domingo", before: "fechado", after: "09:00 às 12:00" },
    ],
  ]);
  expect(read("hours.inherited", {}, { ...type, entity_id: "c1" })[0]).toBe(
    "Marina tirou o horário próprio da quadra Areia 1",
  );
  expect(
    read(
      "booking_rules.updated",
      { min_advance_minutes: [null, 60] },
      { entity_type: "booking_rules", entity_id: "c1" },
    ),
  ).toEqual([
    "Marina mudou as regras de reserva da quadra Areia 1",
    [{ label: "Antecedência mínima", before: "igual à arena", after: "1h antes" }],
  ]);
});

test("equipe: função pelo nome e permissões ganhas e perdidas", () => {
  expect(
    read(
      "staff.updated",
      { role_id: ["r1", "r2"], status: ["active", "disabled"] },
      { entity_id: "s1" },
    ),
  ).toEqual([
    "Marina alterou o acesso de Rui",
    [
      { label: "Função", before: "Recepção", after: "Financeiro" },
      { label: "Acesso", before: "Liberado", after: "Retirado" },
    ],
  ]);
  expect(
    read(
      "role.updated",
      { permissions: [["schedule.read"], ["courts.manage"]] },
      { entity_id: "r1" },
    ),
  ).toEqual([
    "Marina alterou a função Recepção",
    [
      { label: "Passou a poder", after: "Gerenciar quadras e preços" },
      { label: "Deixou de poder", after: "Ver a agenda" },
    ],
  ]);
  expect(read("staff.invited", { role: "Recepção" }, { entity_type: "invitation" })).toEqual([
    "Marina convidou uma pessoa para a função Recepção",
    [],
  ]);
});

test("módulo, plataforma, pessoa que saiu e ação desconhecida", () => {
  expect(read("module.enabled", { module: "staff", enabled: [false, true] })).toEqual([
    "Marina ligou o módulo Funções personalizadas",
    [],
  ]);
  const platform = { actor_kind: "platform", actor_user_id: null, entity_id: "a1" };
  expect(read("tenant.plan_changed", {}, platform)[0]).toBe("QuadraAI mudou o plano da arena");
  expect(read("court.reordered", {}, { actor_user_id: "outro" })[0]).toBe(
    "Alguém da equipe mudou a ordem das quadras",
  );
  expect(read("coisa.nova")[0]).toBe("Marina fez uma alteração");
});

test("formas de pagamento: aceite e orientação", () => {
  expect(
    read("payment_methods.updated", {
      cash: [
        [true, null],
        [false, null],
      ],
      pix: [
        [true, null],
        [true, "Mostre o comprovante"],
      ],
    })[1],
  ).toEqual([{ label: "Dinheiro", after: "Não aceita" }, { label: "PIX: orientação" }]);
});

test("cliente: só o que mudou, sem valores, e sem nome para quem não pode vê-lo", () => {
  const known = { ...names, k1: "Joana" };
  const tell = (action: string, id: string, changes = {}) => {
    const row = entry(action, changes, { entity_type: "customer", entity_id: id });
    const { verb, subject, changes: items } = describe(row, known);
    return [`${verb} ${subject}`.trim(), items];
  };
  expect(tell("customer.updated", "k1", { fields: ["marketing_consent_at", "phone"] })).toEqual([
    "alterou o cliente Joana",
    [{ label: "Aceite de novidades" }, { label: "Telefone" }],
  ]);
  expect(tell("customer.created", "k2")).toEqual(["cadastrou um cliente", []]);
  expect(tell("customer.anonymized", "k2")).toEqual(["apagou os dados de um cliente", []]);
});

test("domínio: a frase traz o endereço, inclusive quando foi o sistema", () => {
  const system = { actor_kind: "system", actor_user_id: null };
  expect(read("domain.added", { hostname: [null, "www.a.com.br"] })).toEqual([
    "Marina cadastrou o domínio www.a.com.br",
    [],
  ]);
  expect(read("domain.removed", { hostname: ["www.a.com.br", null] })[0]).toBe(
    "Marina removeu o domínio www.a.com.br",
  );
  expect(
    read(
      "domain.active",
      { hostname: [null, "www.a.com.br"], status: ["provisioning", "active"] },
      system,
    ),
  ).toEqual(["O sistema colocou no ar o domínio www.a.com.br", []]);
});

test("bloqueio: a frase diz a quadra, e os detalhes, quando e por quê", () => {
  const block = {
    court_id: [null, "q1"],
    starts_at: [null, "2027-01-20T13:00:00+00:00"],
    ends_at: [null, "2027-01-20T15:00:00+00:00"],
    reason: [null, "Troca da areia"],
  };
  const row = entry("blocked_period.created", block, { entity_type: "blocked_period" });
  const { verb, subject, changes } = describe(row, { ...names, q1: "Areia 1" });
  expect(`${verb} ${subject}`).toBe("bloqueou Areia 1");
  expect(changes.map((item) => item.label)).toEqual(["Começo", "Fim", "Motivo"]);
  expect(changes[2]).toEqual({ label: "Motivo", after: "Troca da areia" });
});

test("horário fixo: a frase cita o cliente, se quem lê puder vê-lo", () => {
  const created = {
    customer_id: [null, "u1"],
    court_id: [null, "c1"],
    starts_on: [null, "2027-01-05"],
    start_minute: [null, 1140],
    price_cents: [null, 9000],
  };
  expect(read("recurring.created", created, { entity_type: "recurring_reservation" })).toEqual([
    "Marina criou um horário fixo para Marina",
    [
      { label: "Quadra", after: "Areia 1" },
      { label: "Primeiro jogo", after: "05/01/2027" },
      { label: "Começa", after: "19:00" },
      { label: "Preço", after: formatMoney(9000) },
    ],
  ]);
  const ended = { customer_id: ["sumiu", null], ends_on: [null, "2027-02-02"] };
  expect(read("recurring.ended", ended, { entity_type: "recurring_reservation" })).toEqual([
    "Marina encerrou um horário fixo",
    [{ label: "Último dia", after: "02/02/2027" }],
  ]);
});

test("pagamento: quanto, como e de qual reserva", () => {
  const data = { customer_id: "s1", code: "K7M2QX", amount_cents: 9000, method: "pix" };
  const money = { entity_type: "payment" };
  const facts = [
    { label: "Forma", after: "PIX" },
    { label: "Reserva", after: "K7M2QX" },
  ];
  expect(read("payment.recorded", { ...data, paid_on: "2026-12-31" }, money)).toEqual([
    "Marina registrou um pagamento de Rui",
    [{ label: "Valor", after: formatMoney(9000) }, ...facts],
  ]);
  expect(read("payment.voided", { ...data, customer_id: "sumiu", kind: "refund" }, money)).toEqual([
    "Marina cancelou um lançamento",
    [{ label: "Devolução de", after: formatMoney(9000) }, ...facts],
  ]);
  const closed = { customer_id: "s1", code: "K7M2QX", amount_cents: 5000, due: "refund" };
  expect(read("payment.closed", closed, money)).toEqual([
    "Marina tirou das pendências a reserva de Rui",
    [
      { label: "Ficou sem devolver", after: formatMoney(5000) },
      { label: "Reserva", after: "K7M2QX" },
    ],
  ]);
  expect(read("payment.reopened", { customer_id: "s1", code: "K7M2QX" }, money)[0]).toBe(
    "Marina voltou às pendências com a reserva de Rui",
  );
});

test("e-mails: qual deles mudou e como ficou", () => {
  expect(
    read("notification.updated", {
      key: "customer_reminder",
      enabled: [true, false],
      hours_before: [24, 3],
      note: [null, "Leve água"],
    }),
  ).toEqual([
    "Marina mudou o e-mail Lembrete do jogo",
    [
      { label: "É enviado", before: "Sim", after: "Não" },
      { label: "Horas de antecedência", before: "24", after: "3" },
      { label: "Recado", before: "vazio", after: "Leve água" },
    ],
  ]);
});
