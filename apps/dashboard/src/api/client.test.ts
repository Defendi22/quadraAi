import { beforeEach, expect, test, vi } from "vitest";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Cada teste importa os módulos de novo: a sessão vive na memória do módulo. */
async function load(handler: (path: string, token: string | null) => Response | Error) {
  vi.resetModules();
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: Request | string) => {
    const request = input instanceof Request ? input : new Request(new URL(input, location.origin));
    const path = new URL(request.url).pathname;
    calls.push(path);
    const result = handler(path, request.headers.get("Authorization"));
    if (result instanceof Error) throw result;
    return result;
  });
  const { api, call } = await import("./client");
  const session = await import("./session");
  return { calls, me: () => call(api.GET("/api/v1/me")), api, call, session };
}

const REFRESH = "/api/v1/auth/refresh";
beforeEach(() => vi.unstubAllGlobals());

test("vários pedidos com token vencido renovam a sessão uma vez só", async () => {
  const app = await load((path, token) => {
    if (path === REFRESH) return json(200, { access_token: "novo", expires_in: 600 });
    return token === "Bearer novo" ? json(200, { name: "Ana" }) : json(401, { code: "x" });
  });
  app.session.openSession({ access_token: "velho", expires_in: 600 });

  const people = await Promise.all([app.me(), app.me(), app.me()]);

  expect(people.map((person) => person.name)).toEqual(["Ana", "Ana", "Ana"]);
  expect(app.calls.filter((path) => path === REFRESH)).toHaveLength(1);
});

test("renova antes de usar um token prestes a vencer", async () => {
  const app = await load((path, token) =>
    path === REFRESH
      ? json(200, { access_token: "novo", expires_in: 600 })
      : json(token === "Bearer novo" ? 200 : 500, {}),
  );
  app.session.openSession({ access_token: "velho", expires_in: 10 });
  await app.me();
  expect(app.calls).toEqual([REFRESH, "/api/v1/me"]);
});

test("cookie recusado encerra a sessão com o erro da API, sem repetir o pedido", async () => {
  const app = await load(() => json(401, { code: "unauthenticated", detail: "Entre." }));
  app.session.openSession({ access_token: "velho", expires_in: 600 });
  await expect(app.me()).rejects.toMatchObject({ status: 401, detail: "Entre." });
  expect(app.calls).toEqual(["/api/v1/me", REFRESH]);
});

test("falta de rede vira uma mensagem clara", async () => {
  const app = await load(() => new TypeError("Failed to fetch"));
  app.session.openSession({ access_token: "ok", expires_in: 600 });
  await expect(app.me()).rejects.toMatchObject({ code: "network" });
});

test("senha errada não tenta renovar a sessão", async () => {
  const app = await load(() => json(401, { code: "invalid_credentials", detail: "Não confere." }));
  const login = app.call(
    app.api.POST("/api/v1/auth/login", { body: { email: "a@b.co", password: "x" } }),
  );
  await expect(login).rejects.toMatchObject({ detail: "Não confere." });
  expect(app.calls).toEqual(["/api/v1/auth/login"]);
});
