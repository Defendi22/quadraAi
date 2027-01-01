// Entradas no painel ao mesmo tempo. Cada senha custa 64 MB de memória e várias dezenas de ms.
// Roda junto com o mix.js. PESSOAS entram juntas a cada 15 segundos, com senha errada.
import { sleep } from "k6";
import exec from "k6/execution";
import * as load from "./lib.js";

export { handleSummary, setup } from "./lib.js";

const people = Number(__ENV.PESSOAS ?? 20);
const rounds = Math.floor((load.WARM + load.MEASURE) / 15);

export const options = {
  ...load.base,
  noVUConnectionReuse: false,
  thresholds: load.thresholds(["entrar"]),
  scenarios: {
    entradas: {
      executor: "per-vu-iterations",
      vus: people,
      iterations: rounds,
      maxDuration: `${load.WARM + load.MEASURE + 30}s`,
    },
  },
};

export default function () {
  const round = exec.vu.iterationInScenario;
  const arena = load.arenas[(round * people + exec.vu.idInTest) % load.arenas.length];
  sleep(Math.max(0, (round * 15_000 - load.elapsed()) / 1000));
  load.request(
    "entrar",
    "POST",
    `https://app.${__ENV.CARGA_ALVO}/api/v1/auth/login`,
    JSON.stringify({
      email: `equipe0@${arena.slug}.example.com`,
      password: "senha-errada-do-teste",
    }),
    { headers: { "Content-Type": "application/json" }, expected: [401] },
  );
}
