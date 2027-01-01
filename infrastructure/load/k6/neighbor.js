// O vizinho barulhento: pede a arena grande um pouco acima do que o Nginx permite a um endereço.
// Roda junto com o mix.js, em outro contêiner, com um endereço por atacante (VIZINHO_IPS).
import * as load from "./lib.js";

export { handleSummary, setup } from "./lib.js";

const addresses = Number(__ENV.VIZINHO_IPS ?? 1);
const arena = load.arenas[0];
const site = `https://${arena.slug}.${__ENV.CARGA_ALVO}`;
const api = `${site}/api/public`;

const flood = (execName, perSecond) => ({
  exec: execName,
  executor: "constant-arrival-rate",
  rate: perSecond * addresses,
  duration: `${load.WARM + load.MEASURE}s`,
  // Os endereços se revezam entre os usuários virtuais, então o número é múltiplo deles.
  preAllocatedVUs: 20 * addresses,
  maxVUs: 60 * addresses,
});

export const options = {
  ...load.base,
  noVUConnectionReuse: false,
  thresholds: load.thresholds(["reservar", "horarios", "opcoes"]),
  // Limites: 3 por segundo somando /reservar e horários livres, e 30 no resto.
  scenarios: {
    pagina: flood("page", 2),
    horarios: flood("slots", 2),
    opcoes: flood("choices", 33),
  },
};

const day = () => load.dayFromNow(1 + Math.floor(Math.random() * 29));
export const page = () => load.request("reservar", "GET", `${site}/reservar?dia=${day()}`);
export const choices = () => load.request("opcoes", "GET", `${api}/booking`);
export function slots() {
  const { modality_id } = load.pick(arena.courts);
  const query = `date=${day()}&modality_id=${modality_id}&duration=60`;
  load.request("horarios", "GET", `${api}/availability?${query}`);
}
