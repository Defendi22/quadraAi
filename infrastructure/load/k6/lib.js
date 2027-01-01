import { check, fail } from "k6";
import { SharedArray } from "k6/data";
import exec from "k6/execution";
import http from "k6/http";
import { Counter, Trend } from "k6/metrics";

const target = new SharedArray("alvo", () => [JSON.parse(open("/state/target.json"))]);
export const arenas = new SharedArray(
  "arenas",
  () => JSON.parse(open("/state/target.json")).arenas,
);
const DOMAIN = target[0].domain;
const PANEL = `https://app.${DOMAIN}`;
const siteOf = (arena) => `https://${arena.slug}.${DOMAIN}`;

// Mesma regra do seed.py. O endereço é repetido à mão para ninguém apontar para o lugar errado.
const labels = DOMAIN.split(".");
const isTest =
  labels[labels.length - 1] === "test" ||
  labels.some((label) => ["homologacao", "staging", "carga"].includes(label));
if (__ENV.CARGA_ALVO !== DOMAIN || !isTest) {
  throw new Error(`Recusado: CARGA_ALVO precisa repetir o domínio de um ambiente de teste.`);
}
if (arenas.some((arena) => !arena.slug.startsWith("carga-"))) {
  throw new Error("Recusado: a lista tem uma arena que não é do teste.");
}

export const WARM = Number(__ENV.AQUECER ?? 30);
export const MEASURE = Number(__ENV.MEDIR ?? 90);
export const refused = new Counter("recusas");
export const failures = new Counter("falhas");
export const waited = new Trend("espera", true);

export const base = {
  insecureSkipTLSVerify: true,
  // Cada visita abre a própria conexão, com TLS, como um navegador.
  noVUConnectionReuse: true,
  userAgent: "quadraai-teste-de-carga",
  summaryTrendStats: ["count", "med", "p(95)", "p(99)", "max"],
  ...(__ENV.ALVO_ENDERECO && { hosts: { [`*.${DOMAIN}`]: __ENV.ALVO_ENDERECO } }),
  setupTimeout: "60s",
};

/** Só começa se o outro lado responder com uma arena criada pelo seed.py. */
export function setup() {
  const page = http.get(`${siteOf(arenas[0])}/`);
  if (page.status !== 200 || !page.body.includes("Arena Carga 1")) {
    fail(`Recusado: ${DOMAIN} não respondeu com a arena do teste (${page.status}).`);
  }
}

/** Um submetric por tipo de requisição, só com o que veio depois do aquecimento. */
export function thresholds(kinds) {
  const found = { "http_reqs{fase:medir}": ["count>=0"], dropped_iterations: ["count>=0"] };
  for (const kind of kinds) {
    found[`espera{tipo:${kind}}`] = ["max>=0"];
    for (const name of ["recusas", "falhas"]) found[`${name}{tipo:${kind}}`] = ["count>=0"];
  }
  for (const status of ["429", "503", "504", "500", "502", "0"]) {
    found[`http_reqs{fase:medir,status:${status}}`] = ["count>=0"];
  }
  return found;
}

/** Milissegundos desde o início. O Date.now() pode pular se alguém acertar o relógio da máquina. */
export const elapsed = () => exec.instance.currentTestRunDuration;
const phase = () => (elapsed() < WARM * 1000 ? "aquecer" : "medir");
export const pick = (list) => list[Math.floor(Math.random() * list.length)];
/** Uma em cada dez visitas é na arena grande, se ela não é o alvo do vizinho barulhento. */
export const anyArena = () =>
  Math.random() < (__ENV.VIZINHO ? 0 : 0.1)
    ? arenas[0]
    : arenas[1 + Math.floor(Math.random() * (arenas.length - 1))];

/** expected: respostas de erro que fazem parte do cenário, como o 409 de quem chegou depois. */
export function request(kind, method, url, body, { headers = {}, expected = [], ...rest } = {}) {
  const tags = { fase: phase(), tipo: kind, name: kind };
  const sentAt = elapsed();
  const response = http.request(method, url, body, { headers, tags, timeout: "35s", ...rest });
  const took = elapsed() - sentAt;
  if (tags.fase === "medir") {
    waited.add(took, { tipo: kind });
    const ok =
      (response.status >= 200 && response.status < 400) || expected.includes(response.status);
    if (response.status === 429 || response.status === 503) refused.add(1, { tipo: kind });
    else if (!ok) failures.add(1, { tipo: kind });
  }
  return response;
}

// Painel -----------------------------------------------------------------------------------

export function person(arena = anyArena(), token = pick(arena.tokens)) {
  const headers = { Authorization: `Bearer ${token}` };
  const root = `${PANEL}/api/v1/tenants/${arena.id}`;
  return {
    arena,
    get: (kind, path) => request(kind, "GET", root + path, null, { headers }),
    me: () => request("painel", "GET", `${PANEL}/api/v1/me`, null, { headers }),
    post: (kind, path, body, options) =>
      request(kind, "POST", root + path, JSON.stringify(body), {
        ...options,
        headers: { ...headers, ...options?.headers, "Content-Type": "application/json" },
      }),
  };
}

const DAY = 86_400_000;
// O dia no fuso das arenas do teste, que é UTC-3.
export const dayFromNow = (days) =>
  new Date(Date.now() - 3 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
export const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );

/** O que uma tela aberta pede sozinha a cada minuto. */
export function poll() {
  const who = person();
  const today = dayFromNow(0);
  who.get("painel", "/notifications/unread");
  who.get("painel", `/schedule?from=${today}&to=${today}`);
  if (Math.random() < 0.5) who.get("painel", `/occupancy?from=${today}&to=${dayFromNow(6)}`);
}

/** Uma ação de quem trabalha no balcão, com as consultas que a tela faz. */
export function work() {
  const who = person();
  const today = dayFromNow(0);
  const luck = Math.random();
  if (luck < 0.25) {
    who.me();
    who.get("painel", "/context");
    who.get("painel", "/notifications/unread");
    who.get("painel", `/schedule?from=${today}&to=${today}`);
    who.get("painel", `/occupancy?from=${today}&to=${dayFromNow(6)}`);
    who.get("painel", "/reservations?status=pending_approval&status=awaiting_payment&soonest=true");
  } else if (luck < 0.5) {
    const day = dayFromNow(Math.floor(Math.random() * 14));
    who.get("painel", "/courts");
    who.get("painel", "/modalities");
    who.get("painel", `/schedule?from=${day}&to=${day}`);
  } else if (luck < 0.6) {
    const court = pick(who.arena.courts).id;
    who.get("painel", `/schedule?from=${today}&to=${dayFromNow(6)}&court_id=${court}`);
  } else if (luck < 0.8) {
    const id = pick(who.arena.reservations);
    who.get("painel", `/reservations/${id}`);
    who.get("painel", `/reservations/${id}/messages`);
    who.get("painel", `/reservations/${id}/payments`);
  } else if (luck < 0.88) {
    who.get("busca", `/reservations?search=${pick(["marina", "souza", "lucas", "prado"])}`);
  } else if (luck < 0.95) {
    who.get("busca", `/customers?search=${pick(["gabriela", "nunes", "heitor", "ramos"])}`);
  } else {
    // Só o proprietário vê o caixa.
    const owner = person(who.arena, who.arena.tokens[0]);
    owner.get("financeiro", "/payments/pending/totals");
    owner.get("financeiro", "/payments/pending?due=receive");
  }
}

/** A equipe marca um jogo: horários livres, preço e reserva. */
export function counterBooking() {
  const who = person();
  const court = pick(who.arena.courts);
  const date = dayFromNow(3 + Math.floor(Math.random() * 26));
  const free = who.get(
    "painel",
    `/availability?date=${date}&modality_id=${court.modality_id}&court_id=${court.id}`,
  );
  const slots = free.status === 200 ? free.json("slots") : [];
  if (!slots.length) return;
  const slot = pick(slots);
  const body = {
    court_id: court.id,
    modality_id: court.modality_id,
    starts_at: slot.starts_at,
    duration_minutes: 60,
  };
  const quote = who.post("painel", "/reservations/quote", body);
  if (quote.status !== 200) return;
  who.post(
    "criar-balcao",
    "/reservations",
    {
      ...body,
      quoted_total_cents: quote.json("total_cents"),
      customer_id: pick(who.arena.customers),
    },
    { headers: { "Idempotency-Key": uuid() }, expected: [409] },
  );
}

// Página pública ---------------------------------------------------------------------------

/** Abre a página da arena, com os arquivos dela. Metade segue para ver horários. */
export function visit() {
  const arena = anyArena();
  const site = siteOf(arena);
  const page = request("pagina", "GET", `${site}/`);
  const files = [...new Set(page.body?.match(/\/assets\/[^"')\s]+/g) ?? [])];
  http.batch(
    files.map((path) => [
      "GET",
      site + path,
      null,
      { tags: { fase: phase(), tipo: "arquivo", name: "arquivo" } },
    ]),
  );
  if (Math.random() < 0.5) {
    for (let i = 0; i < 3; i++) lookForSlot(arena);
  }
}

const unescaped = (text) => text.replace(/&amp;/g, "&");

export function lookForSlot(arena, day = dayFromNow(1 + Math.floor(Math.random() * 29))) {
  const page = request("reservar", "GET", `${siteOf(arena)}/reservar?dia=${day}`);
  const links = page.body?.match(/\/reservar\/confirmar\?[^"]+/g) ?? [];
  return links.length ? unescaped(pick(links)) : null;
}

export const phone = () => `119${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

/** O resumo com o preço e o bilhete que a pessoa envia de volta. */
export function openForm(arena, link) {
  const page = request("confirmar", "GET", siteOf(arena) + link, null, { redirects: 0 });
  const field = (name) => page.body?.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1];
  return { valor: field("valor"), bilhete: field("bilhete") };
}

export function sendForm(arena, link, form, options) {
  return request(
    "criar-online",
    "POST",
    siteOf(arena) + link,
    {
      nome: "Pessoa da Carga",
      celular: phone(),
      email: `p${Math.floor(Math.random() * 1e9)}@example.com`,
      pagamento: "pix",
      aceito: "on",
      assunto: "",
      ...form,
    },
    // O navegador sempre manda o Origin, e o site recusa se ele não bater.
    { redirects: 0, headers: { Origin: siteOf(arena) }, ...options },
  );
}

export function booked(response) {
  return response.status === 303 && (response.headers.Location ?? "").startsWith("/reserva?c=");
}

export function openBooking(arena, location) {
  const page = request("reserva", "GET", siteOf(arena) + location);
  check(page, { "a reserva abre pelo link": (r) => r.status === 200 });
}

/** O run.sh junta este resumo com o log da API e o uso de CPU. */
export function handleSummary(data) {
  const summary = { warm: WARM, measure: MEASURE, metrics: data.metrics };
  return { [__ENV.RESUMO ?? "/state/summary.json"]: JSON.stringify(summary) };
}
