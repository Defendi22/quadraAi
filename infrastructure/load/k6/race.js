// Muita gente querendo o mesmo horário no mesmo instante, metade pela página e metade no balcão.
// PESSOAS em cada disputa e RODADAS. Uma só pode ganhar.
import { fail, sleep } from "k6";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import * as load from "./lib.js";

export { handleSummary } from "./lib.js";

const people = Number(__ENV.PESSOAS ?? 50);
const rounds = Number(__ENV.RODADAS ?? 10);
const GAP = 12;
const counters = {};
for (const name of ["rodadas", "ganhou-pagina", "ganhou-balcao", "chegou-depois", "inesperado"]) {
  counters[name] = new Counter(`conta_${name}`);
}

export const options = {
  ...load.base,
  // Uma conexão pronta por pessoa: o que se quer é o mesmo instante no servidor.
  noVUConnectionReuse: false,
  thresholds: load.thresholds(["confirmar", "criar-online", "criar-balcao"]),
  scenarios: {
    disputa: {
      executor: "per-vu-iterations",
      vus: people,
      iterations: rounds,
      maxDuration: `${GAP * (rounds + 3)}s`,
    },
  },
};

/** Um horário livre por rodada, em arenas diferentes. */
export function setup() {
  load.setup();
  const slots = [];
  for (let i = 0; slots.length < rounds; i++) {
    if (i > 5 * rounds) fail("Faltaram horários livres.");
    const arena = load.arenas[i % load.arenas.length];
    const court = load.pick(arena.courts);
    const day = load.dayFromNow(8 + Math.floor(Math.random() * 20));
    const query = `date=${day}&modality_id=${court.modality_id}&court_id=${court.id}&duration=60`;
    const free = load.person(arena).get("preparo", `/availability?${query}`).json("slots");
    if (!free?.length) continue;
    const { starts_at, total_cents } = load.pick(free);
    slots.push({ arena: i % load.arenas.length, court, day, starts_at, total_cents });
  }
  return { slots };
}

export default function (data) {
  const round = exec.vu.iterationInScenario;
  const slot = data.slots[round];
  const arena = load.arenas[slot.arena];
  const online = exec.vu.idInTest % 2 === 0;
  const body = {
    court_id: slot.court.id,
    modality_id: slot.court.modality_id,
    starts_at: slot.starts_at,
    duration_minutes: 60,
  };
  const link =
    `/reservar/confirmar?quadra=${body.court_id}&modalidade=${body.modality_id}` +
    `&duracao=60&inicio=${encodeURIComponent(body.starts_at)}`;
  // Os formulários são abertos aos poucos, mas o envio é de todos juntos.
  const go = (round + 1) * GAP * 1000;
  sleep(Math.random() * 3);
  const form = online ? load.openForm(arena, link) : null;
  sleep(Math.max(0, (go - load.elapsed()) / 1000));

  let outcome = "inesperado";
  if (online) {
    const sent = load.sendForm(arena, link, form);
    if (load.booked(sent)) outcome = "ganhou-pagina";
    else if (sent.status === 303 && sent.headers.Location.includes("aviso=ocupado")) {
      outcome = "chegou-depois";
    }
  } else {
    const sent = load.person(arena).post(
      "criar-balcao",
      "/reservations",
      {
        ...body,
        quoted_total_cents: slot.total_cents,
        customer_id: load.pick(arena.customers),
      },
      { headers: { "Idempotency-Key": load.uuid() }, expected: [409] },
    );
    if (sent.status === 201) outcome = "ganhou-balcao";
    else if (sent.status === 409) outcome = "chegou-depois";
  }
  counters[outcome].add(1);
  if (exec.vu.idInTest === 1) counters.rodadas.add(1);
}

/** O que ficou gravado: um jogo por horário disputado, nem mais, nem menos. */
export function teardown(data) {
  for (const slot of data.slots) {
    const arena = load.arenas[slot.arena];
    const found = load
      .person(arena)
      .get("conferir", `/schedule?from=${slot.day}&to=${slot.day}&court_id=${slot.court.id}`)
      .json("reservations")
      .filter((item) => Date.parse(item.starts_at) === Date.parse(slot.starts_at));
    if (found.length !== 1) fail(`${found.length} reservas para ${JSON.stringify(slot)}`);
  }
}
