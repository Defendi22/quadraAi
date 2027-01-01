import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadSite, type Site } from "./site.server";

const site: Site = {
  page: null,
  name: "Arena Alpha",
  slug: "arenaalpha",
  is_published: false,
  canonical_url: "http://arenaalpha.localhost:8080",
  is_canonical_host: true,
};

function api(reply: () => Response) {
  const spy = vi.fn(async (_url: string, _init: RequestInit) => reply());
  vi.stubGlobal("fetch", spy);
  return spy;
}
// Um endereço por teste: o site de cada um fica guardado no processo.
let host = "";
let count = 0;
beforeEach(() => {
  host = `arena${count++}.localhost`;
});
const visit = (path = "/", headers: Record<string, string> = { "X-Tenant-Host": host }) =>
  loadSite(new Request(`http://interno:3000${path}`, { headers }));
const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (thrown) => thrown,
  );

afterEach(() => vi.unstubAllGlobals());

test("pergunta à API pela arena do endereço que o Nginx informou", async () => {
  const fetch = api(() => Response.json(site));
  await expect(visit("/", { "X-Tenant-Host": "arenaalpha.localhost" })).resolves.toEqual(site);
  expect(fetch.mock.calls[0]?.[1].headers).toEqual({ "X-Tenant-Host": "arenaalpha.localhost" });
});

test("endereço secundário leva ao principal e mantém o caminho", async () => {
  api(() => Response.json({ ...site, is_canonical_host: false }));
  const response = (await caught(visit("/quadras?dia=1"))) as Response;
  expect(response.status).toBe(301);
  expect(response.headers.get("Location")).toBe("http://arenaalpha.localhost:8080/quadras?dia=1");
});

test("o caminho não consegue trocar o site de destino", async () => {
  api(() => Response.json({ ...site, is_canonical_host: false }));
  const response = (await caught(visit("//fora.example/x"))) as Response;
  expect(new URL(response.headers.get("Location") ?? "").host).toBe("arenaalpha.localhost:8080");
});

test.each([
  [404, 404],
  [403, 503],
  [500, 503],
])("resposta %i da API vira %i", async (from, to) => {
  api(() => new Response("{}", { status: from }));
  await expect(caught(visit())).resolves.toMatchObject({ init: { status: to } });
});

test("API fora do ar vira 503", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("recusado")));
  await expect(caught(visit())).resolves.toMatchObject({ init: { status: 503 } });
});

test("só baixa o site de novo quando ele mudou", async () => {
  const replies = [
    Response.json(site, { headers: { ETag: '"1"' } }),
    new Response(null, { status: 304 }),
    Response.json({ ...site, name: "Arena Nova" }, { headers: { ETag: '"2"' } }),
  ];
  const fetch = api(() => replies.shift() as Response);
  await visit();
  await expect(visit()).resolves.toEqual(site);
  await expect(visit()).resolves.toMatchObject({ name: "Arena Nova" });
  expect(
    fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("If-None-Match")),
  ).toEqual([null, '"1"', '"1"']);
});

test("a cópia de um endereço nunca responde por outro", async () => {
  api(() => Response.json(site, { headers: { ETag: '"1"' } }));
  await visit();
  const fetch = api(() => new Response("{}", { status: 404 }));
  await expect(caught(visit("/", { "X-Tenant-Host": "outra.localhost" }))).resolves.toMatchObject({
    init: { status: 404 },
  });
  expect(new Headers(fetch.mock.calls[0]?.[1].headers).has("If-None-Match")).toBe(false);
});

test("com a API fora do ar, a última versão continua; suspensa, sai na hora", async () => {
  api(() => Response.json(site, { headers: { ETag: '"1"' } }));
  await visit();
  api(() => new Response("{}", { status: 500 }));
  await expect(visit()).resolves.toEqual(site);
  api(() => new Response("{}", { status: 403 }));
  await expect(caught(visit())).resolves.toMatchObject({ init: { status: 503 } });
  // Depois da suspensão, nem a cópia antiga sobra.
  api(() => new Response("{}", { status: 500 }));
  await expect(caught(visit())).resolves.toMatchObject({ init: { status: 503 } });
});
