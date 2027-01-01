import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import type { Customer, CustomerExport } from "@/api/customers";
import { queryClient } from "@/api/queries";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";
import { customerFile } from "./customer-file";

const api = "/api/v1/tenants/a1";
const joana: Customer = {
  id: "c1",
  name: "Joana Lima",
  phone: "+5511987654321",
  email: "joana@example.com",
  is_blocked: false,
  notes: "Prefere a quadra 2",
  marketing_consent_at: null,
  anonymized_at: null,
  created_at: "2026-12-30T12:00:00Z",
  version: 4,
};
const page = (items: Partial<Customer>[], next: string | null = null) =>
  json(200, { items, next_cursor: next });

const arena = (extra: Handlers = {}, can = ["customers.read", "customers.write"]): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, context(alpha, "Recepção", can)),
  [`GET ${api}/customers`]: () => page([joana]),
  [`GET ${api}/customers/c1`]: () => json(200, joana),
  ...extra,
});

beforeEach(() => queryClient.clear());

test("a busca espera a pausa, vai para o endereço e a volta a conserva", async () => {
  const asked: string[] = [];
  const router = await open(
    "/t/arenaalpha/clientes",
    arena({
      [`GET ${api}/customers`]: (_, url) => {
        asked.push(url.search);
        return page([joana]);
      },
    }),
  );
  await userEvent.type(await screen.findByRole("searchbox"), "joana");
  await waitFor(() => expect(router.state.location.search).toBe("?busca=joana"));
  await waitFor(() => expect(asked).toEqual(["", "?search=joana"]));
  await userEvent.click(screen.getByRole("link", { name: "Joana Lima" }));
  await userEvent.click(await screen.findByRole("link", { name: "Clientes", current: false }));
  await waitFor(() => expect(router.state.location.search).toBe("?busca=joana"));
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "joana");
});

test("quem não foi encontrado já entra no cadastro", async () => {
  const router = await open(
    "/t/arenaalpha/clientes?busca=(11) 91234-5678",
    arena({ [`GET ${api}/customers`]: () => page([]) }),
  );
  await userEvent.click(await screen.findByRole("link", { name: "Cadastrar cliente" }));
  expect(await screen.findByLabelText("Telefone")).toHaveProperty("value", "(11) 91234-5678");
  expect(screen.getByLabelText("Nome")).toHaveProperty("value", "");
  expect(router.state.location.pathname).toBe("/t/arenaalpha/clientes/novo");
});

test("carrega o restante da lista a pedido", async () => {
  await open(
    "/t/arenaalpha/clientes",
    arena({
      [`GET ${api}/customers`]: (_, url) =>
        url.searchParams.get("cursor") === "c1"
          ? page([{ ...joana, id: "c2", name: "Rui", phone: null }])
          : page([joana], "c1"),
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Ver mais clientes" }));
  expect(await screen.findByRole("link", { name: "Rui" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Joana Lima" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ver mais clientes" })).toBeNull();
});

test("telefone repetido aponta o campo e leva a quem o usa", async () => {
  let sent: unknown;
  await open(
    "/t/arenaalpha/clientes/novo",
    arena({
      [`POST ${api}/customers`]: (body) => {
        sent = body;
        const message = "Já existe um cliente com este telefone.";
        return json(409, { code: "phone_taken", detail: message, fields: { phone: message } });
      },
    }),
  );
  await userEvent.type(await screen.findByLabelText("Nome"), "Joana");
  await userEvent.type(screen.getByLabelText("Telefone"), "(11) 98765-4321");
  await userEvent.click(screen.getByRole("button", { name: "Cadastrar cliente" }));
  expect(await screen.findByText("Já existe um cliente com este telefone.")).toBeTruthy();
  expect(sent).toEqual({
    name: "Joana",
    phone: "(11) 98765-4321",
    email: null,
    notes: null,
    marketing_consent: false,
  });
  const link = screen.getByRole("link", { name: "Ver quem usa este telefone" });
  expect(link.getAttribute("href")).toContain("clientes?busca=%2811%29+98765-4321");
});

test("bloquear não perde o que está sendo digitado nem a versão do formulário", async () => {
  let now = joana;
  const sent: Record<string, unknown>[] = [];
  await open(
    "/t/arenaalpha/clientes/c1",
    arena({
      [`GET ${api}/customers/c1`]: () => json(200, now),
      [`PATCH ${api}/customers/c1`]: (body) => {
        const { version, marketing_consent, ...values } = body as Record<string, unknown>;
        sent.push(body as Record<string, unknown>);
        expect(version).toBe(now.version);
        now = { ...now, ...values, phone: joana.phone, version: now.version + 1 };
        return json(200, now);
      },
    }),
  );
  const notes = await screen.findByLabelText("Observações");
  await userEvent.type(notes, " e joga às terças");
  await userEvent.click(screen.getByRole("button", { name: "Bloquear cliente" }));
  await userEvent.click(await screen.findByRole("button", { name: "Bloquear" }));
  const undo = await screen.findByRole("button", { name: "Desbloquear cliente" });
  await waitFor(() => expect(document.activeElement).toBe(undo));
  expect(screen.getByText("Bloqueado")).toBeTruthy();
  expect(notes).toHaveProperty("value", "Prefere a quadra 2 e joga às terças");

  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  expect(sent.map((body) => [body.version, body.is_blocked, body.notes])).toEqual([
    [4, true, undefined],
    [5, undefined, "Prefere a quadra 2 e joga às terças"],
  ]);
});

test("apagar os dados volta para a lista sem perguntar do formulário", async () => {
  let sent: unknown;
  const router = await open(
    "/t/arenaalpha/clientes/c1",
    arena({
      [`POST ${api}/customers/c1/anonymize`]: (body) => {
        sent = body;
        return json(200, { ...joana, name: "Cliente anonimizado", anonymized_at: "2026-12-31" });
      },
    }),
  );
  await userEvent.type(await screen.findByLabelText("Nome"), " Prado");
  await userEvent.click(screen.getByRole("button", { name: "Apagar dados pessoais" }));
  await userEvent.click(await screen.findByRole("button", { name: "Apagar dados" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/t/arenaalpha/clientes"));
  expect(sent).toEqual({ version: 4 });
});

test("quem só consulta vê os dados, sem formulário nem ações", async () => {
  await open("/t/arenaalpha/clientes/c1", arena({}, ["customers.read"]));
  expect(await screen.findByText("(11) 98765-4321")).toBeTruthy();
  expect(screen.getByText("Prefere a quadra 2")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Chamar no WhatsApp" }).getAttribute("href")).toBe(
    "https://wa.me/5511987654321",
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Bloquear cliente" })).toBeNull();
});

test("sem a permissão, nem o menu nem o endereço abrem os clientes", async () => {
  await open("/t/arenaalpha/clientes", arena({}, ["schedule.read"]));
  expect(await screen.findByText("Sua função não inclui esta tela")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Clientes" })).toBeNull();
});

const exported: CustomerExport = {
  arena_name: "Arena Alpha",
  timezone: "America/Manaus",
  exported_at: "2027-01-05T01:30:00Z",
  customer: {
    name: "Joana <b>Lima</b>",
    phone: joana.phone,
    email: null,
    marketing_consent_at: null,
    created_at: joana.created_at,
    notes: null,
    is_blocked: null,
  },
  reservations: [
    {
      code: "K7M2Q",
      court_name: "Areia 1",
      modality_name: "Futevôlei",
      starts_at: "2027-01-05T02:00:00Z",
      ends_at: "2027-01-05T03:00:00Z",
      status: "cancelled",
      source: "online",
      total_cents: 9000,
      deposit_cents: 3000,
      payment_method: "pix",
      contact_email: null,
      payments: [
        { kind: "payment", method: "pix", amount_cents: 3000, paid_on: "2027-01-02" },
        { kind: "refund", method: "cash", amount_cents: 3000, paid_on: "2027-01-03" },
      ],
      created_at: "2027-01-02T12:00:00Z",
      cancelled_at: "2027-01-03T12:00:00Z",
      staff_notes: [],
    },
  ],
  recurring: [
    {
      court_name: "Areia 1",
      modality_name: "Futevôlei",
      weekday: 2,
      start_minute: 1140,
      duration_minutes: 60,
      price_cents: 9000,
      starts_on: "2027-01-05",
      ends_on: null,
    },
  ],
  staff_only_omitted: true,
};

test("o arquivo do cliente sai no fuso da arena e com tudo escapado", () => {
  const { name, html } = customerFile(exported);
  expect(name).toBe("dados-joana-b-lima-b-2027-01-04.html");
  expect(html.startsWith("<!doctype html><html")).toBe(true);
  expect(html).not.toContain("<b>");
  const file = new DOMParser().parseFromString(html, "text/html");
  const text = (file.body.textContent ?? "").replaceAll("\u00a0", " ");
  for (const part of [
    "Dados de Joana <b>Lima</b>",
    "Gerado em 04 jan 2027, às 21:30.",
    "04 jan 2027, segunda, 22:00 às 23:00",
    "Areia 1, Futevôlei. Cancelada.",
    "R$ 90,00, com sinal de R$ 30,00",
    "Pago em 02 jan 2027: R$ 30,00, PIX.",
    "Devolvido em 03 jan 2027: R$ 30,00, Dinheiro.",
    "Código K7M2Q",
    "Toda terça, das 19:00 às 20:00",
    "sem data para acabar",
  ]) {
    expect(text).toContain(part);
  }
  expect(text).not.toContain("equipe");
});

test("baixar os dados deixa de fora o que é da equipe, a menos que alguém ligue", async () => {
  const asked: string[] = [];
  const files: Blob[] = [];
  URL.createObjectURL = (file) => {
    files.push(file as Blob);
    return "blob:x";
  };
  URL.revokeObjectURL = () => {};
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
  await open(
    "/t/arenaalpha/clientes/c1",
    arena(
      {
        [`GET ${api}/customers/c1/export`]: (_, url) => {
          asked.push(url.search);
          const all = url.searchParams.get("staff_only") === "true";
          return json(200, {
            ...exported,
            customer: { ...exported.customer, notes: all ? "Paga atrasado" : null },
            staff_only_omitted: !all,
          });
        },
      },
      ["customers.read", "customers.export"],
    ),
  );
  const button = await screen.findByRole("button", { name: "Baixar dados" });
  await userEvent.click(button);
  expect(
    await screen.findByText("Arquivo baixado. Ficou de fora o que só a equipe vê."),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("switch", { name: "Incluir o que só a equipe vê" }));
  expect(screen.queryByText(/Arquivo baixado/)).toBeNull();
  await userEvent.click(button);
  expect(await screen.findByText("Arquivo baixado.")).toBeTruthy();
  expect(asked).toEqual(["?staff_only=false", "?staff_only=true"]);
  expect(names).toHaveLength(2);
  expect(files.map((file) => file.type)).toEqual(Array(2).fill("text/html;charset=utf-8"));
  vi.restoreAllMocks();
});

test("sem a permissão própria, ninguém vê o botão de baixar", async () => {
  await open("/t/arenaalpha/clientes/c1", arena());
  expect(await screen.findByRole("button", { name: "Bloquear cliente" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Baixar dados" })).toBeNull();
});
