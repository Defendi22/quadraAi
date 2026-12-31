import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Customer } from "@/api/customers";
import { queryClient } from "@/api/queries";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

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
