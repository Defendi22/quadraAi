import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { beforeEach, expect, test, vi } from "vitest";
import { queryClient } from "@/api/queries";
import { startSession } from "@/api/session";
import { routes } from "@/router";

const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

type Handlers = Record<string, (body: unknown) => Response>;
const alpha = { id: "a1", slug: "arenaalpha", name: "Arena Alpha", status: "active" };
const beta = { id: "b1", slug: "arenabeta", name: "Arena Beta", status: "active" };
const person = { id: "u1", name: "Ana", email: "ana@example.com", is_platform_admin: false };
const context = (tenant: typeof alpha, role: string, permissions: string[]) => ({
  tenant,
  timezone: "America/Sao_Paulo",
  published_at: null,
  public_url: `http://${tenant.slug}.localhost:8080`,
  role: { id: "r", key: null, name: role },
  permissions,
});
const signedIn: Handlers = {
  "POST /api/v1/auth/refresh": () => json(200, { access_token: "t", expires_in: 600 }),
};
const signedOut: Handlers = {
  "POST /api/v1/auth/refresh": () => json(401, { code: "unauthenticated", detail: "Entre." }),
};

async function open(path: string, handlers: Handlers) {
  vi.stubGlobal("fetch", async (input: Request | string, init?: RequestInit) => {
    const request =
      input instanceof Request ? input : new Request(new URL(input, location.origin), init);
    const key = `${request.method} ${new URL(request.url).pathname}`;
    const handler = handlers[key];
    if (!handler) throw new Error(`Pedido inesperado: ${key}`);
    return handler(await request.json().catch(() => null));
  });
  await startSession();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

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
      json(200, [{ id: "p1", code: "inicial", name: "Inicial", description: "Até três quadras." }]),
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
