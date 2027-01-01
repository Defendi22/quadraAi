import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { queryClient } from "@/api/queries";
import type { ArenaDomain, ArenaDomains, ArenaModule } from "@/api/settings";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const platform: ArenaDomain = {
  id: "p1",
  hostname: "arenaalpha.quadraai.com.br",
  root_hostname: null,
  url: "https://arenaalpha.quadraai.com.br",
  kind: "platform",
  status: "active",
  reason: null,
  is_primary: true,
  can_be_primary: false,
  checking: false,
  last_checked_at: null,
  deadline: null,
  records: [],
};
const own = (extra: Partial<ArenaDomain> = {}): ArenaDomain => ({
  ...platform,
  id: "d1",
  hostname: "www.arena.com.br",
  root_hostname: "arena.com.br",
  url: "https://www.arena.com.br",
  kind: "custom",
  status: "pending_verification",
  is_primary: false,
  deadline: "2027-01-07T12:00:00Z",
  records: [
    {
      type: "TXT",
      name: "_quadraai-verify",
      value: "quadraai-verify=abc",
      purpose: "Comprova que o domínio é da arena",
      optional: false,
      state: "waiting",
      message: "Ainda não encontramos este registro.",
    },
    {
      type: "CNAME",
      name: "www",
      value: "dominios.quadraai.com.br",
      purpose: "Leva www.arena.com.br à página da arena",
      optional: false,
      state: "wrong",
      message: "Hoje ele leva a 104.21.0.1.",
    },
  ],
  ...extra,
});
const answer = (items: ArenaDomain[], extra: Partial<ArenaDomains> = {}): ArenaDomains => ({
  module_available: true,
  module_enabled: true,
  items,
  ...extra,
});
const show = (extra: Handlers, permissions = ["domains.manage"]) =>
  open("/t/arenaalpha/configuracoes/dominio", {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
    [`GET ${api}/context`]: () => json(200, context(alpha, "Gerente", permissions)),
    ...extra,
  });

beforeEach(() => queryClient.clear());

test("cadastra um domínio, copia o registro e acompanha a conferência", async () => {
  const user = userEvent.setup();
  let state = answer([platform]);
  const sent: unknown[] = [];
  await show({
    [`GET ${api}/domains`]: () => json(200, state),
    [`POST ${api}/domains`]: (body) => {
      sent.push(body);
      if (sent.length === 1) {
        return json(422, {
          code: "validation_error",
          detail: "Confira os campos destacados.",
          fields: { hostname: "Este endereço é do QuadraAI." },
        });
      }
      state = answer([platform, own()]);
      return json(201, state);
    },
    [`POST ${api}/domains/d1/verify`]: () => {
      const [, waiting] = answer([platform, own({ checking: true })]).items;
      state = answer([platform, own({ status: "provisioning", records: [] })]);
      return json(200, answer([platform, waiting as ArenaDomain]));
    },
  });
  const field = await screen.findByLabelText("Domínio da arena");
  await user.type(field, "x.quadraai.com.br");
  await user.click(screen.getByRole("button", { name: "Adicionar domínio" }));
  await screen.findByText("Este endereço é do QuadraAI.");
  await user.clear(field);
  await user.type(field, "arena.com.br");
  await user.click(screen.getByRole("button", { name: "Adicionar domínio" }));

  const records = await screen.findByRole("list", { name: "Registros do DNS de www.arena.com.br" });
  expect(sent.at(-1)).toEqual({ hostname: "arena.com.br" });
  expect(within(records).getByText("Corrigir")).toBeTruthy();
  expect(within(records).getByText("Hoje ele leva a 104.21.0.1.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Copiar valor do registro TXT" }));
  expect(await navigator.clipboard.readText()).toBe("quadraai-verify=abc");

  await user.click(screen.getByRole("button", { name: "Conferir agora" }));
  await screen.findByText("Consultando o DNS");
  await screen.findByText(/O DNS está certo/, {}, { timeout: 4_000 });
});

test("domínio no ar vira o principal, e remover devolve o endereço do QuadraAI", async () => {
  const live = own({ status: "active", can_be_primary: true, deadline: null });
  let state = answer([platform, live]);
  await show({
    [`GET ${api}/domains`]: () => json(200, state),
    [`POST ${api}/domains/d1/make-primary`]: () => {
      state = answer([
        { ...live, is_primary: true, can_be_primary: false },
        { ...platform, is_primary: false, can_be_primary: true },
      ]);
      return json(200, state);
    },
    [`DELETE ${api}/domains/d1`]: () => {
      state = answer([platform]);
      return json(200, state);
    },
  });
  await userEvent.click(await screen.findByRole("button", { name: "Usar como principal" }));
  const dialog = screen.getByRole("alertdialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Usar como principal" }));
  await waitFor(() => {
    const row = screen.getByRole("link", { name: "www.arena.com.br" }).closest("li");
    expect(within(row as HTMLElement).getByText("Principal")).toBeTruthy();
  });
  await userEvent.click(screen.getByRole("button", { name: "Remover www.arena.com.br" }));
  expect(screen.getByText(/volta a ser o principal/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Remover domínio" }));
  await waitFor(() => expect(screen.queryByText("www.arena.com.br")).toBeNull());
});

test("falha, bloqueio e recurso desligado explicam o que fazer", async () => {
  await show(
    {
      [`GET ${api}/domains`]: () =>
        json(
          200,
          answer(
            [
              platform,
              own({ status: "degraded", is_primary: true }),
              own({ id: "d2", hostname: "www.b.com.br", status: "disabled", reason: "blocked" }),
            ],
            { module_enabled: false },
          ),
        ),
    },
    ["domains.manage", "modules.manage"],
  );
  await screen.findByText(/Corrija o registro indicado até 07 jan 2027/);
  expect(screen.getByText(/divulgue arenaalpha.quadraai.com.br/)).toBeTruthy();
  expect(screen.getByText(/Fale com o suporte/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remover www.b.com.br" })).toBeNull();
  expect(screen.getByRole("link", { name: "Ligar em Módulos" })).toBeTruthy();
  expect(screen.queryByLabelText("Domínio da arena")).toBeNull();
});

test("voltar ao domínio antes de o módulo ser gravado não deixa a tela no estado antigo", async () => {
  const user = userEvent.setup();
  let enabled = false;
  let read = 0;
  let finish = () => {};
  const saved = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const item: ArenaModule = {
    key: "custom_domain",
    name: "Domínio próprio",
    description: "A página no endereço da arena.",
    available: true,
    enabled: false,
    effective: false,
    operational: false,
    pending: [],
    depends_on: null,
    required_by: [],
  };
  await show(
    {
      [`GET ${api}/domains`]: () => {
        read += 1;
        return json(200, answer([platform], { module_enabled: enabled }));
      },
      [`GET ${api}/modules`]: () => json(200, [{ ...item, enabled }]),
      [`PUT ${api}/modules/custom_domain`]: async () => {
        await saved;
        enabled = true;
        return json(200, [{ ...item, enabled }]);
      },
    },
    ["domains.manage", "modules.manage"],
  );
  await user.click(await screen.findByRole("link", { name: "Ligar em Módulos" }));
  await user.click(await screen.findByRole("switch", { name: "Domínio próprio" }));
  await user.click(screen.getByRole("link", { name: "Domínio" }));
  await waitFor(() => expect(read).toBe(2));
  await screen.findByRole("link", { name: "Ligar em Módulos" });
  finish();
  await screen.findByLabelText("Domínio da arena");
});
