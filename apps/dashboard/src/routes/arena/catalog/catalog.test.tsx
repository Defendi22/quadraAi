import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { type Facility, type Modality, missingFrom, type Service } from "@/api/arena";
import { queryClient } from "@/api/queries";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const futsal: Modality = {
  id: "m1",
  name: "Futsal",
  description: null,
  position: 0,
  version: 3,
  catalog_id: "k1",
  icon: "futsal",
  media_id: null,
  is_active: true,
};
const parking: Facility = {
  id: "f1",
  name: "Estacionamento",
  description: null,
  position: 0,
  version: 2,
  catalog_id: "k5",
  icon: "estacionamento",
  show_on_landing: true,
  is_active: true,
};
const lesson: Service = {
  id: "s1",
  name: "Aula de tênis",
  description: null,
  position: 0,
  version: 6,
  kind: "class",
  price_mode: "from",
  price_cents: 8000,
  availability: { summary: "Terças à noite" },
  cta_action: "whatsapp",
  is_active: true,
  media_ids: [],
};
const catalog = [
  { id: "k1", key: "futsal", name: "Futsal", icon: "futsal" },
  { id: "k2", key: "padel", name: "Padel", icon: "padel" },
  { id: "k3", key: "tenis", name: "Tênis", icon: "tenis" },
];

/** Só a permissão de catálogo: um pedido de quadras reprova o teste. */
const arena = (extra: Handlers = {}, status = "active"): Handlers => {
  const tenant = { ...alpha, status };
  return {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [tenant] }),
    [`GET ${api}/context`]: () => json(200, context(tenant, "Marketing", ["catalog.manage"])),
    [`GET ${api}/modalities`]: () => json(200, [futsal]),
    [`GET ${api}/modalities/catalog`]: () => json(200, catalog),
    [`GET ${api}/facilities`]: () => json(200, [parking]),
    [`GET ${api}/facilities/catalog`]: () => json(200, []),
    [`GET ${api}/services`]: () => json(200, [lesson]),
    ...extra,
  };
};

beforeEach(() => queryClient.clear());

test("um toque traz a modalidade do catálogo e o foco segue na lista", async () => {
  const list = [futsal];
  let sent: unknown;
  await open(
    "/t/arenaalpha/modalidades",
    arena({
      [`GET ${api}/modalities`]: () => json(200, list),
      [`POST ${api}/modalities`]: (body) => {
        sent = body;
        list.push({ ...futsal, id: "m2", name: "Padel", catalog_id: "k2" });
        return json(201, list[1]);
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Padel" }));
  expect(await screen.findByText("Padel: na lista.")).toBeTruthy();
  expect(sent).toEqual({ catalog_id: "k2" });
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Tênis" })),
  );
  // Agora "Padel" é uma linha da lista, com o menu de ordem.
  expect(screen.getByRole("button", { name: "Ordem de Padel" })).toBeTruthy();
});

test("se outra pessoa trouxe o item antes, a recusa já vem com a lista atual", async () => {
  let list = [futsal];
  await open(
    "/t/arenaalpha/modalidades",
    arena({
      [`GET ${api}/modalities`]: () => json(200, list),
      [`POST ${api}/modalities`]: () => {
        list = [futsal, { ...futsal, id: "m2", name: "Padel", catalog_id: "k2" }];
        return json(409, { code: "name_taken", detail: "Já existe um item com esse nome." });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Padel" }));
  expect(await screen.findByText("Já existe um item com esse nome.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Ordem de Padel" })).toBeTruthy();
});

test("o catálogo esconde o que a arena já tem, mesmo com outro nome", () => {
  expect(missingFrom(catalog, [{ ...futsal, name: "Futsal de salão" }]).map((i) => i.id)).toEqual([
    "k2",
    "k3",
  ]);
  expect(missingFrom(catalog, [{ catalog_id: null, name: "PADEL" }]).map((i) => i.id)).toEqual([
    "k1",
    "k3",
  ]);
});

test("desativar a modalidade avisa o que some antes de salvar", async () => {
  let sent: unknown;
  await open(
    "/t/arenaalpha/modalidades",
    arena({
      [`GET ${api}/modalities/m1/impact`]: () =>
        json(200, {
          courts: 2,
          courts_without_other: 1,
          pricing_rules: 0,
          upcoming_reservations: 3,
        }),
      [`PATCH ${api}/modalities/m1`]: (body) => {
        sent = body;
        return json(200, { ...futsal, is_active: false, version: 4 });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Futsal" }));
  const sheet = await screen.findByRole("dialog", { name: "Futsal" });
  await userEvent.click(within(sheet).getByRole("switch", { name: "Modalidade ativa" }));
  expect(
    await within(sheet).findByText(
      "2 quadras deixam de oferecer Futsal. 1 quadra fica sem nenhuma modalidade. 3 reservas marcadas continuam na agenda.",
    ),
  ).toBeTruthy();
  expect(sent).toBeUndefined();
  await userEvent.click(within(sheet).getByRole("button", { name: "Salvar modalidade" }));
  await waitFor(() => expect(sent).toMatchObject({ version: 3, is_active: false }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("conflito na estrutura não sobrescreve e mostra a versão atual", async () => {
  let current = parking;
  const versions: unknown[] = [];
  await open(
    "/t/arenaalpha/estrutura",
    arena({
      [`GET ${api}/facilities`]: () => json(200, [current]),
      [`PATCH ${api}/facilities/f1`]: (body) => {
        versions.push((body as Facility).version);
        return json(409, { code: "version_conflict", detail: "Outra pessoa alterou antes." });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Estacionamento" }));
  await userEvent.type(await screen.findByLabelText("Descrição"), "10 vagas");
  current = { ...parking, description: "30 vagas", version: 3 };
  await userEvent.click(screen.getByRole("button", { name: "Salvar item" }));
  expect(await screen.findByText("Outra pessoa alterou antes.")).toBeTruthy();
  // Insistir continua mandando a versão antiga, que a API recusa.
  await userEvent.click(screen.getByRole("button", { name: "Salvar item" }));
  await waitFor(() => expect(versions).toEqual([2, 2]));
  await userEvent.click(
    await screen.findByRole("button", { name: "Descartar e ver a versão atual" }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Descrição")).toHaveProperty("value", "30 vagas"),
  );
});

test("serviço sob consulta é salvo sem valor, e com preço exige um", async () => {
  let sent: unknown;
  await open(
    "/t/arenaalpha/servicos/s1",
    arena({
      [`PATCH ${api}/services/s1`]: (body) => {
        sent = body;
        return json(200, { ...lesson, price_mode: "on_request", price_cents: null, version: 7 });
      },
    }),
  );
  await userEvent.clear(await screen.findByLabelText("Preço"));
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Escreva um valor como 80 ou 80,50.")).toBeTruthy();
  expect(sent).toBeUndefined();

  await userEvent.click(screen.getByRole("radio", { name: "Sob consulta" }));
  expect(screen.queryByLabelText("Preço")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  expect(sent).toMatchObject({
    version: 6,
    price_mode: "on_request",
    price_cents: null,
    availability: { summary: "Terças à noite" },
  });
});

test("arena suspensa consulta o catálogo, mas não oferece alteração", async () => {
  await open("/t/arenaalpha/modalidades", arena({}, "suspended"));
  await userEvent.click(await screen.findByRole("button", { name: "Futsal" }));
  const sheet = await screen.findByRole("dialog", { name: "Futsal" });
  expect(within(sheet).getByLabelText("Nome").matches(":disabled")).toBe(true);
  expect(within(sheet).queryByRole("button", { name: "Salvar modalidade" })).toBeNull();
  expect(screen.queryByText("Acrescentar")).toBeNull();
});
