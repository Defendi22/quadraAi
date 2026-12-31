import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Court, Modality, PriceDay, PricingRule } from "@/api/arena";
import { queryClient } from "@/api/queries";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";
import { axisOf, priceScale } from "./prices/price-map";

const api = "/api/v1/tenants/a1";
const court: Court = {
  id: "c1",
  name: "Areia 1",
  description: null,
  position: 0,
  version: 4,
  capacity: 8,
  base_price_cents: 9000,
  status: "active",
  is_covered: false,
  has_lighting: true,
  features: [],
  modality_ids: ["m1"],
  media_ids: [],
};
const modality: Modality = {
  id: "m1",
  name: "Futevôlei",
  description: null,
  position: 0,
  version: 1,
  catalog_id: null,
  icon: "custom",
  media_id: null,
  is_active: true,
};
const night: PricingRule = {
  id: "r1",
  name: "Noite",
  court_id: null,
  modality_id: null,
  weekdays: [1],
  start_minute: 1080,
  end_minute: 1320,
  price_cents: 13000,
  valid_from: null,
  valid_until: null,
  priority: 0,
  is_active: true,
  version: 2,
};
const segment = (start: number, end: number, cents: number, rule: PricingRule | null = null) => ({
  rule_id: rule?.id ?? null,
  name: rule?.name ?? "Preço base",
  start_minute: start,
  end_minute: end,
  price_cents: cents,
});
const week: PriceDay[] = [
  { date: "2026-12-28", segments: [segment(480, 1080, 9000), segment(1080, 1320, 13000, night)] },
  ...["29", "30", "31"].map((day) => ({
    date: `2026-12-${day}`,
    segments: [segment(480, 1320, 9000)],
  })),
  ...["01", "02", "03"].map((day) => ({ date: `2027-01-${day}`, segments: [] })),
];

const arena = (
  permissions: string[],
  extra: Handlers = {},
  status = "active",
  limit: number | null = 3,
): Handlers => {
  const tenant = { ...alpha, status };
  return {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [tenant] }),
    [`GET ${api}/context`]: () =>
      json(200, {
        ...context(tenant, "Administrador", permissions),
        limits: [{ key: "active_courts", used: 1, limit }],
      }),
    [`GET ${api}/courts`]: () => json(200, [court]),
    [`GET ${api}/modalities`]: () => json(200, [modality]),
    [`GET ${api}/pricing-rules`]: () => json(200, [night]),
    [`GET ${api}/pricing-rules/week`]: () => json(200, week),
    [`POST ${api}/pricing-rules/simulate`]: () => json(200, { total_cents: 13000, lines: [] }),
    ...extra,
  };
};
const manager = ["courts.manage"];

beforeEach(() => queryClient.clear());

test("o menu mostra só o que a função permite, e o endereço direto explica a recusa", async () => {
  await open("/t/arenaalpha/quadras", arena(["schedule.read"]));
  expect(await screen.findByText("Sua função não inclui esta tela")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Visão geral" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Quadras" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Preços" })).toBeNull();
});

test("arena suspensa consulta as quadras, mas não oferece alteração", async () => {
  await open("/t/arenaalpha/quadras/c1", arena(manager, {}, "suspended"));
  expect(await screen.findByText("Esta arena está suspensa")).toBeTruthy();
  const name = await screen.findByLabelText("Nome");
  expect(name.matches(":disabled")).toBe(true);
  expect(screen.queryByRole("button", { name: "Salvar alterações" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Arquivar quadra" })).toBeNull();
});

test("salvar a quadra envia a versão lida e o preço em centavos", async () => {
  let sent: Record<string, unknown> = {};
  let saved = court;
  await open(
    "/t/arenaalpha/quadras/c1",
    arena(manager, {
      [`GET ${api}/courts`]: () => json(200, [saved]),
      [`PATCH ${api}/courts/c1`]: (body) => {
        sent = body as Record<string, unknown>;
        saved = { ...court, base_price_cents: 12050, version: 5 };
        return json(200, saved);
      },
    }),
  );
  const price = await screen.findByLabelText("Preço base");
  await userEvent.clear(price);
  await userEvent.type(price, "cento e vinte");
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Escreva um valor como 120 ou 120,50.")).toBeTruthy();
  expect(sent).toEqual({});

  await userEvent.clear(price);
  await userEvent.type(price, "120,5");
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  expect(sent).toMatchObject({ version: 4, base_price_cents: 12050, modality_ids: ["m1"] });

  await userEvent.click(screen.getByRole("switch", { name: "Quadra coberta" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(sent).toMatchObject({ version: 5, is_covered: true }));
});

test("se outra pessoa salvou antes, nada é sobrescrito e dá para ver a versão atual", async () => {
  let current = court;
  await open(
    "/t/arenaalpha/quadras/c1",
    arena(manager, {
      [`GET ${api}/courts`]: () => json(200, [current]),
      [`PATCH ${api}/courts/c1`]: () =>
        json(409, { code: "version_conflict", detail: "Outra pessoa alterou antes de você." }),
    }),
  );
  const name = await screen.findByLabelText<HTMLInputElement>("Nome");
  await userEvent.type(name, " nova");
  current = { ...court, name: "Areia central", version: 5 };
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Outra pessoa alterou antes de você.")).toBeTruthy();
  expect(name.value).toBe("Areia 1 nova");
  await userEvent.click(screen.getByRole("button", { name: "Descartar e ver a versão atual" }));
  await waitFor(() => expect(name.value).toBe("Areia central"));
  expect(screen.queryByText("Outra pessoa alterou antes de você.")).toBeNull();
});

test("sair com alterações não salvas pede confirmação", async () => {
  const router = await open("/t/arenaalpha/quadras/c1", arena(manager));
  await userEvent.type(await screen.findByLabelText("Nome"), "!");
  const menu = screen.getByRole("navigation", { name: "Principal" });
  await userEvent.click(within(menu).getByRole("link", { name: "Preços" }));
  const ask = await screen.findByRole("alertdialog");
  expect(router.state.location.pathname).toBe("/t/arenaalpha/quadras/c1");
  await userEvent.click(within(ask).getByRole("button", { name: "Sair sem salvar" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/t/arenaalpha/precos"));
});

test("com o plano cheio, a quadra nova nasce desativada", async () => {
  let sent: unknown;
  await open(
    "/t/arenaalpha/quadras/nova",
    arena(
      manager,
      {
        [`POST ${api}/courts`]: (body) => {
          sent = body;
          return json(201, { ...court, id: "c2", name: "Areia 2", status: "inactive" });
        },
      },
      "active",
      1,
    ),
  );
  expect(await screen.findByRole("radio", { name: "Ativa" })).toHaveProperty("disabled", true);
  await userEvent.type(screen.getByLabelText("Nome"), "Areia 2");
  await userEvent.click(screen.getByRole("button", { name: "Criar quadra" }));
  await waitFor(() => expect(sent).toMatchObject({ name: "Areia 2", status: "inactive" }));
});

test("o mapa abre a regra do horário, e o fim à meia-noite vira o dia seguinte", async () => {
  let sent: unknown;
  await open(
    "/t/arenaalpha/precos?semana=2026-12-28",
    arena(manager, {
      [`PATCH ${api}/pricing-rules/r1`]: (body) => {
        sent = body;
        return json(200, { ...night, version: 3 });
      },
    }),
  );
  expect(await screen.findByText(/vai de R\$\s90 a R\$\s130 por hora/)).toBeTruthy();
  await userEvent.click(
    screen.getByRole("button", { name: /segunda, das 18:00 às 22:00: R\$\s130,00 por hora/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Noite" });
  const end = within(sheet).getByLabelText("Até");
  await userEvent.clear(end);
  await userEvent.type(end, "00:00");
  expect(within(sheet).getByText("Termina no dia seguinte.")).toBeTruthy();
  await userEvent.click(within(sheet).getByRole("button", { name: "ter, terça" }));
  await userEvent.click(within(sheet).getByRole("button", { name: "Salvar regra" }));
  await waitFor(() =>
    expect(sent).toMatchObject({
      version: 2,
      weekdays: [1, 2],
      start_minute: 1080,
      end_minute: 1440,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a escala separa os extremos e o eixo cobre a semana", () => {
  const color = priceScale(week);
  expect(color(9000)).toContain("bg-price-1");
  expect(color(13000)).toContain("bg-price-5");
  expect(color(0)).toContain("warning");
  expect(axisOf(week)).toEqual({ start: 480, end: 1320 });
  expect(axisOf([{ date: "2026-12-28", segments: [segment(450, 1490, 1)] }])).toEqual({
    start: 420,
    end: 1500,
  });
});
