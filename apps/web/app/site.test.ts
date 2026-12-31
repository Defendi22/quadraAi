import { afterEach, expect, test, vi } from "vitest";
import { loadSite, type Site } from "./site.server";

const site: Site = {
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
const visit = (path = "/", headers = {}) =>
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
