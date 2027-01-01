import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { vi } from "vitest";
import { queryClient } from "@/api/queries";
import { startSession } from "@/api/session";
import { routes } from "@/router";

/** Abre o painel inteiro com um servidor falso. Pedido sem resposta combinada reprova o teste. */
export const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export type Handlers = Record<
  string,
  (body: unknown, url: URL, headers: Headers) => Response | Promise<Response>
>;
export const alpha = { id: "a1", slug: "arenaalpha", name: "Arena Alpha", status: "active" };
export const beta = { id: "b1", slug: "arenabeta", name: "Arena Beta", status: "active" };
export const person = { id: "u1", name: "Ana", email: "ana@example.com", is_platform_admin: false };
export const context = (tenant: typeof alpha, role: string, permissions: string[]) => ({
  tenant,
  timezone: "America/Sao_Paulo",
  published_at: null,
  public_url: `http://${tenant.slug}.localhost:8080`,
  role: { id: "r", key: null, name: role },
  permissions,
  modules: [] as string[],
  limits: [{ key: "active_courts", used: 1, limit: 3 as number | null }],
});
export const signedIn: Handlers = {
  "POST /api/v1/auth/refresh": () => json(200, { access_token: "t", expires_in: 600 }),
};
export const signedOut: Handlers = {
  "POST /api/v1/auth/refresh": () => json(401, { code: "unauthenticated", detail: "Entre." }),
};

/** Toda entrada no painel passa pela visão geral. */
const everywhere: Handlers = {
  "GET /api/v1/tenants/a1/setup": () => json(200, []),
  "GET /api/v1/tenants/b1/setup": () => json(200, []),
  ...Object.fromEntries(
    ["a1", "b1"].flatMap((id) => [
      [
        `GET /api/v1/tenants/${id}/schedule`,
        () =>
          json(200, {
            timezone: "America/Sao_Paulo",
            courts: [],
            open: [],
            reservations: [],
            blocks: [],
          }),
      ],
      [`GET /api/v1/tenants/${id}/occupancy`, () => json(200, [])],
      [`GET /api/v1/tenants/${id}/reservations`, () => json(200, { items: [], next_cursor: null })],
      [`GET /api/v1/tenants/${id}/recurring`, () => json(200, [])],
      [`GET /api/v1/tenants/${id}/notifications/unread`, () => json(200, { unread: 0 })],
    ]),
  ),
};

export async function open(path: string, given: Handlers) {
  const handlers = { ...everywhere, ...given };
  vi.stubGlobal("fetch", async (input: Request | string, init?: RequestInit) => {
    const request =
      input instanceof Request ? input : new Request(new URL(input, location.origin), init);
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;
    const handler =
      handlers[key] ??
      // Toda reserva aberta mostra os e-mails dela. Sem nada combinado, não há nenhum.
      (/^GET .*\/(reservations|recurring)\/[^/]+\/messages$/.test(key) &&
        (() => json(200, { items: [], sends: [], address: null, refused: false })));
    if (!handler) throw new Error(`Pedido inesperado: ${key}`);
    return handler(await request.json().catch(() => null), url, request.headers);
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
