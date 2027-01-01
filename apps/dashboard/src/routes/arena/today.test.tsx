import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Schemas } from "@/api/client";
import { queryClient } from "@/api/queries";
import type { Reservation, Schedule } from "@/api/reservations";
import { addDays, dayMonth, shortDay, todayIn, weekdayOf } from "@/lib/week";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const today = todayIn("America/Sao_Paulo");
const fromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const game = (name: string, start: number, more: Partial<Reservation> = {}): Reservation => ({
  id: name.replace(/\W/g, "-"),
  code: "K7M2QX",
  court_id: "q1",
  court_name: "Areia 1",
  modality_id: "m1",
  modality_name: "Futevôlei",
  customer: { id: name, name, phone: "+5511987654321" },
  starts_at: fromNow(start),
  ends_at: fromNow(start + 60),
  status: "confirmed",
  source: "staff",
  total_cents: 10000,
  deposit_cents: 0,
  expires_at: null,
  version: 1,
  ...more,
});
const pending = { status: "pending_approval", source: "online" } as const;
const games = [
  game("Ana Reis", -120),
  game("Lia Prado", -30),
  game("Téo Luz", 60, pending),
  game("Gil Nunes", 120),
];
const schedule = (reservations: Reservation[]): Schedule => ({
  timezone: "America/Sao_Paulo",
  courts: [{ id: "q1", name: "Areia 1", status: "active" }],
  open: [],
  reservations,
  blocks: [],
});
const week: Schemas["DayOccupancy"][] = [40, null, 0, 100, 25, 10, 5].map((percent, index) => ({
  date: addDays(today, index),
  reservations: percent ? index + 1 : 0,
  percent,
}));
const arena = (extra: Handlers = {}, can = ["schedule.read", "reservations.read"]): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, context(alpha, "Recepção", can)),
  [`GET ${api}/schedule`]: () => json(200, schedule(games)),
  [`GET ${api}/occupancy`]: () => json(200, week),
  ...extra,
});
const rows = (title: string) => {
  const section = screen.getByRole("heading", { name: title }).closest("section");
  return within(section as HTMLElement).getAllByRole("listitem");
};

beforeEach(() => queryClient.clear());

test("visão geral: mostra o que está acontecendo e o que falta, sem os jogos que acabaram", async () => {
  let asked: URLSearchParams | undefined;
  await open(
    "/t/arenaalpha",
    arena({
      [`GET ${api}/schedule`]: (_, url) => {
        asked = url.searchParams;
        return json(200, schedule(games));
      },
    }),
  );
  await screen.findByRole("heading", { name: "Jogos de hoje" });
  expect(Object.fromEntries(asked ?? [])).toEqual({ from: today, to: today });
  const [playing, waiting, later, ...rest] = rows("Jogos de hoje").map((row) => row.textContent);
  expect(rest).toEqual([]);
  expect(playing).toMatch(/Lia Prado.*Jogando/);
  expect(waiting).toMatch(/Téo Luz/);
  expect(waiting).not.toMatch(/Jogando/);
  // Confirmada é o normal: a linha não repete.
  expect(later).toMatch(/Gil Nunes.*Areia 1, Futevôlei$/);
  expect(screen.getByText(/1 jogo já terminou\./)).toBeTruthy();
});

test("visão geral: a ocupação leva ao dia na agenda e separa dia fechado de dia vazio", async () => {
  await open("/t/arenaalpha", arena());
  await screen.findByRole("heading", { name: "Ocupação em 7 dias" });
  const days = rows("Ocupação em 7 dias");
  expect(days).toHaveLength(7);
  const tomorrow = addDays(today, 1);
  expect(days[0]?.textContent).toBe("Hoje40% de ocupação1 jogo");
  expect(days[1]?.textContent).toBe(
    `${shortDay(weekdayOf(tomorrow))} ${dayMonth(tomorrow)}Fechada0 jogos`,
  );
  expect(days[2]?.textContent).toMatch(/0% de ocupação0 jogos$/);
  const links = days.map((day) => within(day).getByRole("link").getAttribute("href"));
  expect(links[0]).toBe("/t/arenaalpha/agenda");
  expect(links[1]).toBe(`/t/arenaalpha/agenda?dia=${tomorrow}`);
});

test("visão geral: pedidos e datas sem jogo aparecem como pendência, com o caminho", async () => {
  let asked: URLSearchParams | undefined;
  await open(
    "/t/arenaalpha",
    arena({
      [`GET ${api}/reservations`]: (_, url) => {
        asked = url.searchParams;
        return json(200, { items: games.slice(2, 3), next_cursor: null });
      },
    }),
  );
  const link = await screen.findByRole("link", { name: "1 pedido esperando" });
  expect(link.getAttribute("href")).toBe("/t/arenaalpha/reservas?ver=pedidos");
  expect(asked?.getAll("status")).toEqual(["pending_approval", "awaiting_payment"]);
});

test("visão geral: sem pendência não há aviso, e mais de oito jogos levam à agenda", async () => {
  const many = Array.from({ length: 10 }, (_, index) => game(`Cliente ${index}`, 10 + index));
  await open("/t/arenaalpha", arena({ [`GET ${api}/schedule`]: () => json(200, schedule(many)) }));
  await screen.findByRole("link", { name: "Mais 2 jogos na agenda" });
  expect(rows("Jogos de hoje")).toHaveLength(8);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(screen.queryByRole("group", { name: "Precisa de você" })).toBeNull();
});

test("visão geral: diz quando o dia acabou e quando não há jogo", async () => {
  await open(
    "/t/arenaalpha",
    arena({ [`GET ${api}/schedule`]: () => json(200, schedule(games.slice(0, 1))) }),
  );
  expect(await screen.findByText("1 jogo já terminou. Não há mais nenhum hoje.")).toBeTruthy();
  queryClient.setQueryData<Schedule>(
    queryClient
      .getQueryCache()
      .findAll()
      .map(({ queryKey }) => queryKey)
      .find((key) => key.includes("schedule")) ?? [],
    schedule([]),
  );
  expect(await screen.findByText("Nenhum jogo marcado para hoje.")).toBeTruthy();
});

test("visão geral: quem não vê a agenda encontra o que pode fazer, sem pedir os jogos", async () => {
  const refuse = () => json(403, { code: "forbidden", detail: "Sem acesso." });
  await open(
    "/t/arenaalpha",
    arena({ [`GET ${api}/schedule`]: refuse, [`GET ${api}/occupancy`]: refuse }, [
      "customers.read",
    ]),
  );
  expect(await screen.findByRole("heading", { name: "O que você pode fazer aqui" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Jogos de hoje" })).toBeNull();
  expect(screen.queryByText("Sem acesso.")).toBeNull();
});

test("visão geral: tocar no jogo abre a reserva ali mesmo", async () => {
  const user = userEvent.setup();
  await open(
    "/t/arenaalpha",
    arena({
      [`GET ${api}/reservations/Gil-Nunes`]: () =>
        json(200, {
          ...games[3],
          price_lines: [],
          payment_method: null,
          customer_notes: null,
          internal_notes: null,
          cancel_reason: null,
          recurring_id: null,
          free_cancel_until: null,
          history: [],
          actions: [],
        }),
    }),
  );
  await user.click(await screen.findByRole("button", { name: /^Gil Nunes/ }));
  expect(await screen.findByRole("dialog", { name: "Gil Nunes" })).toBeTruthy();
});
