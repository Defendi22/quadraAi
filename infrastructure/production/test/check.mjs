// SÓ PARA TESTE. Usa a plataforma de fora, como um navegador. Quem chama é o run.sh.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { deflateSync } from "node:zlib";

const [dir, mode] = process.argv.slice(2);
const read = (name) => readFileSync(`${dir}/${name}`, "utf8").trim();
const ca = [read("acme-root.pem"), read("ca/bundle.pem")];
const password = read("password");
const DOMAIN = "quadraai.com.br";
const PANEL = `https://app.${DOMAIN}`;
const ports = { "https:": 8143, "http:": 8180 };

// O certificado é conferido de verdade. Só a porta muda, porque 80 e 443 podem estar em uso.
function call(url, { method = "GET", headers = {}, body } = {}) {
  const { protocol, hostname, pathname, search } = new URL(url);
  const port = hostname.startsWith("s3.") ? 8110 : ports[protocol];
  const data = body && !Buffer.isBuffer(body) ? Buffer.from(JSON.stringify(body)) : body;
  const extra = data ? { "Content-Length": data.length } : {};
  if (data !== body) extra["Content-Type"] = "application/json";
  return new Promise((resolve, reject) => {
    const request = (protocol === "https:" ? https : http).request(
      {
        host: "127.0.0.1",
        port,
        servername: hostname,
        ca,
        method,
        path: pathname + search,
        headers: { Host: hostname, ...extra, ...headers },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          resolve({
            status: response.statusCode,
            headers: response.headers,
            text,
            json: () => JSON.parse(text),
          });
        });
      },
    );
    request.on("error", reject);
    request.end(data);
  });
}
const api = (method, path, token, body) =>
  call(`${PANEL}/api${path}`, {
    method,
    body,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
const ok = (message) => console.log(`  ok  ${message}`);
async function until(what, attempt) {
  for (let i = 0; i < 40; i++) {
    const found = await attempt();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`demorou demais: ${what}`);
}

function totp(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac("sha1", key).update(step).digest();
  const code = (hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

function png(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type, data) => {
    const head = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of head) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, head, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height, 120);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function edge() {
  const plain = await call(`http://app.${DOMAIN}/entrar?a=1`);
  assert.equal(plain.status, 301);
  assert.equal(plain.headers.location, `${PANEL}/entrar?a=1`);
  ok(`HTTP ${plain.status} -> ${plain.headers.location}`);

  const home = await call(`${PANEL}/entrar`);
  assert.equal(home.status, 200);
  for (const name of [
    "strict-transport-security",
    "content-security-policy",
    "x-content-type-options",
    "referrer-policy",
    "permissions-policy",
    "cross-origin-opener-policy",
  ]) {
    assert.ok(home.headers[name], name);
    ok(`${name}: ${home.headers[name]}`);
  }
  for (const path of ["/api/openapi.json", "/api/internal/certificate-hostnames"]) {
    assert.equal((await call(PANEL + path)).status, 404);
    ok(`${path} 404`);
  }
  const unknown = await call(`https://nao-existe.${DOMAIN}/`);
  assert.equal(unknown.status, 404);
  ok(`nao-existe.${DOMAIN} 404`);
  await assert.rejects(call("https://www.outro-dominio.com.br/"));
  ok("domínio de fora: conexão TLS recusada");
}

async function signIn(email) {
  const login = await api("POST", "/v1/auth/login", "", { email, password });
  assert.equal(login.status, 200, login.text);
  return login;
}

async function createArena() {
  const owner = { email: "dono@arena-prova.com.br", password };
  if ((await api("POST", "/v1/auth/login", "", owner)).status === 200) return;
  const { mfa_challenge } = (await signIn(`prova@${DOMAIN}`)).json();
  const admin = await api("POST", "/v1/auth/login/totp", "", {
    challenge: mfa_challenge,
    code: totp(read("totp")),
  });
  assert.equal(admin.status, 200, admin.text);
  ok("Super Admin entrou com segundo fator");
  const token = admin.json().access_token;
  const plans = (await api("GET", "/platform/plans", token)).json();
  const list = Array.isArray(plans) ? plans : plans.items;
  const made = await api("POST", "/platform/tenants", token, {
    name: "Arena Prova",
    slug: "arenaprova",
    plan_id: list.at(-1).id,
    owner_email: "dono@arena-prova.com.br",
  });
  assert.equal(made.status, 201, made.text);
  ok("arena criada pelo console");

  const invitation = await until("convite por e-mail", async () => {
    const { messages } = await (await fetch("http://127.0.0.1:8125/api/v1/messages")).json();
    if (!messages.length) return null;
    return (await fetch(`http://127.0.0.1:8125/api/v1/message/${messages[0].ID}`)).json();
  });
  const [, invite] = invitation.Text.match(/#token=(\S+)/);
  ok(`e-mail recebido por STARTTLS: "${invitation.Subject}"`);
  const body = { token: invite, name: "Dona Prova", password };
  assert.equal((await api("POST", "/v1/auth/invitations/accept", "", body)).status, 204);
}

async function upload(base, token) {
  const picture = png(900, 600);
  const started = await api("POST", `${base}/media/uploads`, token, {
    kind: "photo",
    mime_type: "image/png",
    size_bytes: picture.length,
    alt_text: "Quadra da prova",
  });
  assert.equal(started.status, 201, started.text);
  const { media, upload_url, headers } = started.json();
  const preflight = await call(upload_url, {
    method: "OPTIONS",
    headers: {
      Origin: PANEL,
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert.equal(preflight.headers["access-control-allow-origin"], PANEL, preflight.text);
  const sent = await call(upload_url, {
    method: "PUT",
    body: picture,
    headers: { ...headers, "Content-Type": "image/png", Origin: PANEL },
  });
  assert.equal(sent.status, 200, sent.text);
  ok(`imagem enviada direto ao S3 (${new URL(upload_url).host})`);
  await api("POST", `${base}/media/${media.id}/complete`, token);
  const ready = await until("imagem pronta", async () => {
    const found = (await api("GET", `${base}/media/${media.id}`, token)).json();
    return found.status === "ready" && found;
  });
  const file = await call(ready.variants[0].url);
  assert.equal(file.status, 200, file.text);
  assert.equal(file.headers["content-type"], "image/webp");
  assert.match(file.headers["content-security-policy"], /sandbox/);
  ok(`imagem publicada: ${new URL(ready.variants[0].url).host}, ${file.headers["content-type"]}`);
  for (const path of ["/quadraai-media/", "/quadraai-uploads/x", "/"])
    assert.ok((await call(`https://media.${DOMAIN}${path}`)).status >= 403, path);
}

async function arena() {
  const login = await signIn("dono@arena-prova.com.br");
  const [cookie] = login.headers["set-cookie"];
  for (const part of ["__Host-quadraai_rt=", "Secure", "HttpOnly", "SameSite=strict", "Path=/"])
    assert.ok(cookie.toLowerCase().includes(part.toLowerCase()), part);
  ok(`cookie: ${cookie.replace(/=[^;]+/, "=...")}`);
  const pair = cookie.split(";")[0];
  const refresh = (origin) =>
    call(`${PANEL}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { Cookie: pair, Origin: origin },
    });
  assert.equal((await refresh(`https://arenaprova.${DOMAIN}`)).status, 403);
  const renewed = await refresh(PANEL);
  assert.equal(renewed.status, 200, renewed.text);
  ok("sessão renovada pelo painel e recusada a partir do endereço de uma arena");

  const token = renewed.json().access_token;
  const [{ id }] = (await api("GET", "/v1/me", token)).json().tenants;
  const base = `/v1/tenants/${id}`;
  if (mode === "first") {
    const settings = (await api("GET", `${base}/settings`, token)).json();
    const contact = { ...settings, city: "Campinas", state: "SP", whatsapp: "+5519999990000" };
    const saved = await api("PUT", `${base}/settings`, token, contact);
    assert.equal(saved.status, 200, saved.text);
    const published = await api("POST", `${base}/landing/publish`, token);
    assert.equal(published.status, 200, published.text);
    await upload(base, token);
  }
  const page = await call(`https://arenaprova.${DOMAIN}/`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Arena Prova/);
  assert.ok(page.headers["strict-transport-security"]);
  ok(`arenaprova.${DOMAIN} 200`);

  // O run.sh procura este valor nos logs: o link de uma reserva é um segredo do cliente.
  await call(`https://arenaprova.${DOMAIN}/reserva?c=segredo-da-prova-que-nao-vai-para-log`);
  const book = () => call(`https://arenaprova.${DOMAIN}/reservar`);
  const visits = await Promise.all(Array.from({ length: 40 }, book));
  const refused = visits.filter((visit) => visit.status === 429).length;
  assert.ok(refused > 0 && refused <= 20, String(refused));
  ok(`40 pedidos seguidos em /reservar: ${40 - refused} atendidos, ${refused} recusados com 429`);
}

await edge();
if (mode === "first") await createArena();
await arena();
console.log("Prova completa.");
