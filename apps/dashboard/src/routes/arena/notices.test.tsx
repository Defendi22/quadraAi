import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Notice, NoticeOption, NoticeSettings } from "@/api/notices";
import { queryClient } from "@/api/queries";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const notice = (id: string, extra: Partial<Notice> = {}): Notice => ({
  id,
  event: "requested",
  created_at: "2026-12-30T12:00:00Z",
  read: false,
  reservation_id: id,
  recurring_id: null,
  customer_name: "Lia Prado",
  court_name: "Areia 1",
  starts_at: "2099-01-20T21:00:00Z",
  ...extra,
});
const option = (key: NoticeOption["key"], extra: Partial<NoticeOption> = {}): NoticeOption => ({
  key,
  enabled: true,
  locked: false,
  hours_before: null,
  accepts_note: false,
  note: null,
  ...extra,
});
const settings = (extra: Partial<NoticeSettings> = {}): NoticeSettings => ({
  blocker: null,
  arena_email: "contato@example.com",
  options: [
    option("customer_confirmed", { locked: true, accepts_note: true }),
    option("customer_reminder", { hours_before: 24, accepts_note: true }),
    option("customer_cancelled"),
    option("staff_booked", { enabled: false }),
  ],
  ...extra,
});
const arena = (extra: Handlers, can: string[], tenant = alpha): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [tenant] }),
  [`GET ${api}/context`]: () => json(200, context(tenant, "Gerente", can)),
  ...extra,
});
const reader = ["reservations.read"];
const page = "/t/arenaalpha/configuracoes/avisos";

beforeEach(() => queryClient.clear());

test("o sino conta os novos, e abrir a lista marca até o mais recente", async () => {
  const marked: unknown[] = [];
  const router = await open(
    "/t/arenaalpha",
    arena(
      {
        [`GET ${api}/notifications/unread`]: () => json(200, { unread: 12 }),
        [`GET ${api}/notifications`]: (_body, url) =>
          url.searchParams.get("cursor")
            ? json(200, { items: [notice("n1", { event: "expired" })], next_cursor: null })
            : json(200, {
                items: [
                  notice("n3"),
                  notice("n2", {
                    event: "recurring_skipped",
                    reservation_id: null,
                    recurring_id: "f1",
                    starts_at: null,
                    read: true,
                  }),
                ],
                next_cursor: "n2",
              }),
        [`POST ${api}/notifications/read`]: (body) => {
          marked.push(body);
          return json(200, { unread: 0 });
        },
      },
      reader,
    ),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Avisos, 12 novos" }));
  const sheet = within(await screen.findByRole("dialog", { name: "Avisos" }));
  const first = await sheet.findByRole("link", { name: /^Novo: ?Lia Prado pediu um horário/ });
  expect(within(first).getByText("Areia 1, ter 20/01 às 18:00")).toBeTruthy();
  await waitFor(() => expect(marked).toEqual([{ until: "n3" }]));
  // Depois de contados como lidos, os novos seguem marcados enquanto a lista está aberta.
  expect(sheet.getByRole("link", { name: /^Novo:/ })).toBeTruthy();
  expect(
    sheet.getByRole("link", { name: /^O horário fixo de Lia Prado/ }).getAttribute("href"),
  ).toBe("/t/arenaalpha/reservas/fixos?fixo=f1");
  await userEvent.click(sheet.getByRole("button", { name: "Ver mais antigos" }));
  expect(await sheet.findByText("O pedido de Lia Prado venceu sem resposta")).toBeTruthy();
  // Quem não cuida das configurações não recebe o atalho.
  expect(sheet.queryByRole("link", { name: /Escolher os e-mails/ })).toBeNull();

  await userEvent.click(first);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Avisos" })).toBeNull());
  await waitFor(() => expect(router.state.location.pathname).toBe("/t/arenaalpha/reservas"));
  expect(router.state.location.search).toBe("?reserva=n3");
  expect(screen.getByRole("button", { name: "Avisos", hidden: true })).toBeTruthy();
});

test("sem avisos, a lista explica o que aparece ali", async () => {
  await open(
    "/t/arenaalpha",
    arena(
      { [`GET ${api}/notifications`]: () => json(200, { items: [], next_cursor: null }) },
      reader,
    ),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Avisos" }));
  expect(await screen.findByText("Nenhum aviso ainda")).toBeTruthy();
});

test("quem não vê reservas não tem sino", async () => {
  await open("/t/arenaalpha", arena({}, ["courts.manage"]));
  expect(await screen.findByRole("link", { name: "Quadras" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Avisos/ })).toBeNull();
});

test("arena suspensa lê os avisos sem marcar nada", async () => {
  await open(
    "/t/arenaalpha",
    arena(
      {
        [`GET ${api}/notifications`]: () => json(200, { items: [notice("n1")], next_cursor: null }),
      },
      reader,
      { ...alpha, status: "suspended" },
    ),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Avisos" }));
  // Marcar como lido seria um pedido sem resposta combinada, e o teste reprovaria.
  expect(await screen.findByRole("link", { name: /Lia Prado pediu/ })).toBeTruthy();
});

test("cada e-mail liga e desliga na hora, e a confirmação não desliga", async () => {
  let current = settings();
  const sent: unknown[] = [];
  const put = (key: NoticeOption["key"]) => (body: unknown) => {
    sent.push(body);
    current = settings({
      options: current.options.map((item) =>
        item.key === key ? { ...item, ...(body as object) } : item,
      ),
    });
    return json(200, current);
  };
  await open(
    page,
    arena(
      {
        [`GET ${api}/notification-settings`]: () => json(200, current),
        [`PUT ${api}/notification-settings/staff_booked`]: put("staff_booked"),
        [`PUT ${api}/notification-settings/customer_reminder`]: put("customer_reminder"),
      },
      ["settings.manage"],
    ),
  );
  expect(await screen.findByText("contato@example.com")).toBeTruthy();
  const confirmed = screen.getByRole<HTMLButtonElement>("switch", { name: "Reserva confirmada" });
  expect([confirmed.disabled, confirmed.ariaChecked]).toEqual([true, "true"]);

  const booked = screen.getByRole("switch", { name: "Nova reserva pela página" });
  await userEvent.click(booked);
  await waitFor(() => expect(booked.ariaChecked).toBe("true"));
  expect(sent).toEqual([{ enabled: true, hours_before: null, note: null }]);

  await userEvent.click(
    screen.getByRole("button", { name: "Mudar antecedência e recado: Lembrete do jogo" }),
  );
  const sheet = within(await screen.findByRole("dialog", { name: "Lembrete do jogo" }));
  await userEvent.selectOptions(sheet.getByLabelText("Quando enviar"), "3 horas antes");
  await userEvent.type(sheet.getByLabelText("Recado da arena"), "x");
  await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
  expect(await sheet.findByText("Escreva pelo menos 2 letras.")).toBeTruthy();
  await userEvent.type(sheet.getByLabelText("Recado da arena"), " Leve água ");
  await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent.at(-1)).toEqual({ enabled: true, hours_before: 3, note: "x Leve água" });
  expect(screen.getByText("3 horas antes de cada jogo.")).toBeTruthy();
  expect(screen.getByText("Recado: x Leve água")).toBeTruthy();
});

test.each([
  ["not_in_plan", /não fazem parte do seu plano/, undefined],
  ["module_off", /Nenhum e-mail está saindo/, "Ver módulos"],
  ["no_email", /Falta o e-mail da arena/, "Informar o e-mail"],
] as const)("o que impede o envio aparece no topo: %s", async (blocker, title, link) => {
  await open(
    page,
    arena({ [`GET ${api}/notification-settings`]: () => json(200, settings({ blocker })) }, [
      "settings.manage",
      "modules.manage",
    ]),
  );
  expect(await screen.findByText(title)).toBeTruthy();
  const main = within(screen.getByRole("alert"));
  expect(main.queryAllByRole("link").map((item) => item.textContent)).toEqual(link ? [link] : []);
});
