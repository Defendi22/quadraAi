import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { queryClient } from "@/api/queries";
import { alpha, beta, context, json, open, person, signedIn, signedOut } from "@/test-app";

beforeEach(() => queryClient.clear());

test("sem sessão, guarda a página pedida e volta para ela depois de entrar", async () => {
  const router = await open("/t/arenaalpha", {
    ...signedOut,
    "POST /api/v1/auth/login": () => json(200, { access_token: "t", expires_in: 600 }),
    "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
    "GET /api/v1/tenants/a1/context": () => json(200, context(alpha, "Recepção", [])),
  });
  await userEvent.type(await screen.findByLabelText("E-mail"), "ana@example.com");
  await userEvent.type(screen.getByLabelText("Senha"), "segredo-bom");
  await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
  expect(await screen.findByRole("heading", { name: "Arena Alpha" })).toBeTruthy();
  expect(router.state.location.pathname).toBe("/t/arenaalpha");
});

test("quem tem duas arenas escolhe e troca, e cada uma mostra a própria função", async () => {
  await open("/", {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha, beta] }),
    "GET /api/v1/tenants/a1/context": () =>
      json(200, context(alpha, "Administrador", ["staff.manage"])),
    "GET /api/v1/tenants/b1/context": () => json(200, context(beta, "Recepção", ["schedule.read"])),
  });
  await userEvent.click(await screen.findByRole("link", { name: "Arena Alpha" }));
  expect(await screen.findByText("Gerenciar funcionários")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: /Trocar de lugar/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Arena Beta" }));
  expect(await screen.findByText("Recepção")).toBeTruthy();
  expect(screen.queryByText("Gerenciar funcionários")).toBeNull();
});

test("arena que não é da pessoa não aparece nem é consultada", async () => {
  await open("/t/arenabeta", {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  });
  expect(await screen.findByText("Você não tem acesso a esta arena")).toBeTruthy();
});

test("o console não abre para quem não é da plataforma", async () => {
  await open("/platform", {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  });
  expect(await screen.findByText("Não encontramos esta página")).toBeTruthy();
});

test("nova arena sugere o endereço e mostra o conflito no campo certo", async () => {
  let sent: unknown;
  await open("/platform/nova", {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, is_platform_admin: true, tenants: [] }),
    "GET /api/platform/plans": () =>
      json(200, [
        {
          id: "p1",
          code: "inicial",
          name: "Inicial",
          description: "Até três quadras.",
          is_active: true,
        },
        { id: "p0", code: "antigo", name: "Antigo", description: "", is_active: false },
      ]),
    "POST /api/platform/tenants": (body) => {
      sent = body;
      return json(409, {
        code: "slug_taken",
        detail: "Em uso.",
        fields: { slug: "Esse endereço já está em uso." },
      });
    },
  });
  await userEvent.type(await screen.findByLabelText("Nome da arena"), "Arena São José");
  const slug = screen.getByLabelText<HTMLInputElement>("Endereço");
  expect(slug.value).toBe("arena-sao-jose");
  await screen.findByRole("option", { name: "Inicial" });
  // Plano fora de venda não entra em contrato novo.
  expect(screen.queryByRole("option", { name: "Antigo" })).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText("Plano"), "p1");
  await userEvent.type(screen.getByLabelText("E-mail do proprietário"), "dono@example.com");
  await userEvent.click(screen.getByRole("button", { name: "Criar arena" }));

  expect(await screen.findByText("Esse endereço já está em uso.")).toBeTruthy();
  expect(slug.getAttribute("aria-invalid")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(slug));
  expect(sent).toEqual({
    name: "Arena São José",
    slug: "arena-sao-jose",
    plan_id: "p1",
    timezone: "America/Sao_Paulo",
    owner_email: "dono@example.com",
  });
});

test("visão geral: o checklist leva ao que falta e some quando a página está no ar", async () => {
  let published: string | null = null;
  let steps = [
    { key: "contact", done: true },
    { key: "modality", done: false },
    { key: "court", done: false },
  ];
  const handlers = {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
    "GET /api/v1/tenants/a1/context": () =>
      json(200, {
        ...context(alpha, "Administrador", ["landing.manage"]),
        published_at: published,
      }),
    "GET /api/v1/tenants/a1/setup": () => json(200, steps),
  };
  await open("/t/arenaalpha", handlers);
  expect(await screen.findByText(/1 de 3 passos prontos/)).toBeTruthy();
  const next = screen.getByRole("link", { name: "Escolher: Modalidades" });
  expect(next.getAttribute("href")).toBe("/t/arenaalpha/modalidades");
  expect(screen.getByRole("link", { name: "Rever: Contato e cidade" })).toBeTruthy();
  cleanup();

  queryClient.clear();
  steps = steps.map((step) => ({ ...step, done: true }));
  await open("/t/arenaalpha", handlers);
  expect(await screen.findByText("Sua parte está pronta")).toBeTruthy();
  cleanup();

  queryClient.clear();
  published = "2026-12-31T12:00:00Z";
  await open("/t/arenaalpha", handlers);
  expect(await screen.findByText("A página pública está no ar.")).toBeTruthy();
  expect(screen.queryByText("Sua parte está pronta")).toBeNull();
});

test("quem salva e volta logo à visão geral vê o passo pronto", async () => {
  let done = false;
  let finish = () => {};
  const catalog = [{ id: "k1", key: "padel", name: "Padel", icon: "padel" }];
  await open("/t/arenaalpha/modalidades", {
    ...signedIn,
    "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
    "GET /api/v1/tenants/a1/context": () =>
      json(200, context(alpha, "Administrador", ["catalog.manage"])),
    "GET /api/v1/tenants/a1/modalities": () => json(200, []),
    "GET /api/v1/tenants/a1/modalities/catalog": () => json(200, catalog),
    "POST /api/v1/tenants/a1/modalities": async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      done = true;
      return json(201, { id: "m1", name: "Padel", catalog_id: "k1", is_active: true, version: 1 });
    },
    "GET /api/v1/tenants/a1/setup": () =>
      json(200, [
        { key: "modality", done },
        { key: "court", done: false },
      ]),
  });
  await userEvent.click(await screen.findByRole("button", { name: "Padel" }));
  await userEvent.click(screen.getByRole("link", { name: "Visão geral" }));
  expect(await screen.findByText(/0 de 2 passos prontos/)).toBeTruthy();
  finish();
  expect(await screen.findByText(/1 de 2 passos prontos/)).toBeTruthy();
});
