import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { queryClient } from "@/api/queries";
import type { ArenaModule, HistoryPage } from "@/api/settings";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const module = (key: string, name: string, extra: Partial<ArenaModule> = {}): ArenaModule => ({
  key,
  name,
  description: `Sobre ${name}.`,
  depends_on: null,
  required_by: [],
  available: true,
  enabled: false,
  effective: false,
  operational: false,
  pending: [],
  ...extra,
});
const booking = module("online_booking", "Reservas online", {
  enabled: true,
  effective: true,
  pending: [{ code: "court_with_price", message: "Defina o preço por hora." }],
});
const roles = module("staff", "Funções personalizadas");
// Como na API: ligado, no plano e sem pendência.
const running = { enabled: true, effective: true, operational: true };
const zap = module("whatsapp", "WhatsApp automático", {
  pending: [{ code: "coming_soon", message: "Ainda não foi lançado." }],
});
const events = module("events", "Eventos", { available: false, enabled: true });

const arena = (extra: Handlers, permissions: string[]): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, context(alpha, "Gerente", permissions)),
  ...extra,
});
const at = (path: string) => `/t/arenaalpha/configuracoes${path}`;

beforeEach(() => queryClient.clear());

test("módulos: liga na hora, e desligar pede confirmação", async () => {
  let all = [booking, roles, zap, events];
  const sent: unknown[] = [];
  const put = (key: string) => (body: unknown) => {
    const { enabled } = body as { enabled: boolean };
    sent.push([key, enabled]);
    all = all.map((item) =>
      item.key !== key
        ? item
        : enabled
          ? { ...item, ...running }
          : { ...item, enabled, effective: false },
    );
    return json(200, all[0]);
  };
  await open(
    at("/modulos"),
    arena(
      {
        [`GET ${api}/modules`]: () => json(200, all),
        [`PUT ${api}/modules/staff`]: put("staff"),
        [`PUT ${api}/modules/online_booking`]: put("online_booking"),
      },
      ["modules.manage"],
    ),
  );
  const custom = await screen.findByRole("switch", { name: "Funções personalizadas" });
  await userEvent.click(custom);
  await waitFor(() => expect(sent).toEqual([["staff", true]]));
  await waitFor(() => expect(custom.ariaChecked).toBe("true"));

  // O que falta aparece, mas o atalho só para quem pode abrir a outra tela.
  expect(screen.getByText("Falta configurar")).toBeTruthy();
  expect(screen.getByText("Defina o preço por hora.")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Ver quadras" })).toBeNull();
  // Em breve e fora do plano não têm chave.
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  expect(screen.getByText(/Estava ligado/)).toBeTruthy();

  await userEvent.click(screen.getByRole("switch", { name: "Reservas online" }));
  expect(sent).toHaveLength(1);
  const dialog = within(screen.getByRole("alertdialog"));
  await userEvent.click(dialog.getByRole("button", { name: "Desligar" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent.at(-1)).toEqual(["online_booking", false]);
});

test("módulos: a recusa aparece na linha, e a chave volta", async () => {
  await open(
    at("/modulos"),
    arena(
      {
        [`GET ${api}/modules`]: () => json(200, [roles]),
        [`PUT ${api}/modules/staff`]: () =>
          json(403, { code: "module_not_in_plan", detail: "Não faz parte do seu plano." }),
      },
      ["modules.manage"],
    ),
  );
  const custom = await screen.findByRole("switch", { name: "Funções personalizadas" });
  await userEvent.click(custom);
  expect(await screen.findByText("Não faz parte do seu plano.")).toBeTruthy();
  expect(custom.ariaChecked).toBe("false");
});

const entry = (id: string, action: string, created_at: string): HistoryPage["items"][number] => ({
  id,
  action,
  entity_type: "court",
  entity_id: "c1",
  actor_kind: "staff",
  actor_user_id: "u1",
  changes: {},
  created_at,
});

test("histórico: agrupa pelo dia da arena e carrega o que é mais antigo", async () => {
  await open(
    at("/historico"),
    arena(
      {
        [`GET ${api}/audit-logs`]: (_, url) =>
          url.searchParams.get("cursor") === "e2"
            ? json(200, {
                items: [entry("e3", "court.created", "2020-03-09T15:00:00Z")],
                names: { u2: "Outra", c1: "Areia 1" },
                next_cursor: null,
              })
            : json(200, {
                items: [
                  // 01:30 em Londres ainda é a noite anterior em São Paulo.
                  entry("e1", "court.updated", "2020-03-11T01:30:00Z"),
                  entry("e2", "court.archived", "2020-03-10T12:00:00Z"),
                ],
                names: { u1: "Marina", c1: "Areia 1" },
                next_cursor: "e2",
              }),
      },
      ["audit.read"],
    ),
  );
  expect(await screen.findByRole("heading", { name: "10/03/2020, terça" })).toBeTruthy();
  expect(screen.getByText("22:30")).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Ver mais antigas" }));
  expect(await screen.findByRole("heading", { name: "09/03/2020, segunda" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ver mais antigas" })).toBeNull();
});

test("configurações: cada pessoa só vê as abas da sua função", async () => {
  const handlers = arena(
    { [`GET ${api}/audit-logs`]: () => json(200, { items: [], names: {}, next_cursor: null }) },
    ["audit.read"],
  );
  // Sem acesso aos dados, abre direto no que pode ver, sem pedir o resto à API.
  const router = await open(at(""), handlers);
  await waitFor(() => expect(router.state.location.pathname).toBe(at("/historico")));
  const tabs = within(await screen.findByRole("navigation", { name: "Configurações" }));
  expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual(["Histórico"]);
  await router.navigate(at("/modulos"));
  expect(await screen.findByText("Sua função não inclui esta tela")).toBeTruthy();
});
