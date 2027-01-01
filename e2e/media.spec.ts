import { expect, PASSWORD, requestArena, test } from "./support";

test("imagem sai do navegador, passa pelo worker e fica pública", async ({ page, request }) => {
  const mediaHost = { Host: `media.localhost:${process.env.E2E_HTTP_PORT ?? "8090"}` };
  // O Node do Windows não resolve *.localhost, então o endereço assinado vai pelo cabeçalho Host.
  const direct = (url: string) => url.replace("media.localhost", "127.0.0.1");
  const api = async (method: string, path: string, token = "", data?: unknown) =>
    request.fetch(`http://127.0.0.1:${process.env.E2E_HTTP_PORT ?? "8090"}/api/v1${path}`, {
      method,
      data,
      headers: {
        Host: `app.localhost:${process.env.E2E_HTTP_PORT ?? "8090"}`,
        Authorization: `Bearer ${token}`,
      },
    });

  const credentials = { email: "dono@arenagamma.example.com", password: PASSWORD };
  const { access_token: token } = await (await api("POST", "/auth/login", "", credentials)).json();
  const [arena] = (await (await api("GET", "/me", token)).json()).tenants;
  const base = `/tenants/${arena.id}/media`;

  await page.goto("/entrar");
  const picture = await page.screenshot();
  const started = await api("POST", `${base}/uploads`, token, {
    kind: "photo",
    mime_type: "image/png",
    size_bytes: picture.length,
    alt_text: "Tela de entrada",
  });
  expect(started.status()).toBe(201);
  const { media, upload_url, headers } = await started.json();

  const url = direct(upload_url);
  const put = (body: Buffer, type = "image/png") =>
    request.put(url, { data: body, headers: { ...headers, ...mediaHost, "Content-Type": type } });
  expect((await put(Buffer.concat([picture, Buffer.from("x")]))).status()).toBe(403);
  expect((await put(picture, "text/html")).status()).toBe(403);
  expect((await put(picture)).status()).toBe(200);
  // O arquivo original não pode ser lido de fora, nem com o endereço assinado.
  expect((await request.get(url, { headers: mediaHost })).status()).toBe(403);

  await api("POST", `${base}/${media.id}/complete`, token);
  let ready = media;
  await expect(async () => {
    ready = await (await api("GET", `${base}/${media.id}`, token)).json();
    expect(ready.status).toBe("ready");
  }).toPass({ timeout: 20_000 });

  const file = await request.get(direct(ready.variants[0].url), { headers: mediaHost });
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toBe("image/webp");
  expect(file.headers()["cache-control"]).toContain("immutable");
  expect(file.headers()["x-content-type-options"]).toBe("nosniff");
  expect(file.headers()["content-security-policy"]).toContain("sandbox");
});

test("o endereço de arquivos não lista nem expõe o armazenamento", async ({ request }) => {
  for (const path of [
    "/",
    "/quadraai-media",
    "/quadraai-media/",
    "/quadraai-uploads/",
    "/api/v1/me",
  ])
    expect((await requestArena(request, "media", path)).status(), path).toBeGreaterThanOrEqual(403);
});
