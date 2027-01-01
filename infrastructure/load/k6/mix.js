// O movimento de um dia normal, multiplicado por FATOR. A conta está em docs/testes-de-carga.md.
import { sleep } from "k6";
import * as load from "./lib.js";

export { counterBooking, handleSummary, poll, setup, visit, work } from "./lib.js";

const arrivals = (execName, perSecond, seconds, duration) => ({
  exec: execName,
  executor: "constant-arrival-rate",
  rate: Math.max(1, Math.round(perSecond * 100)),
  timeUnit: "100s",
  duration: `${duration}s`,
  preAllocatedVUs: Math.ceil(perSecond * seconds) + 5,
  maxVUs: Math.ceil(perSecond * 35) + 50,
  gracefulStop: "35s",
});

// Chegadas em ritmo fixo: se o sistema fica lento, as pessoas continuam chegando.
function movement(factor, duration) {
  // O esperado no pico é 0,17 por segundo a cada 100 arenas. Menos de 1 não daria amostra.
  const bookings = Math.max(1, 0.17 * factor) / 2;
  return {
    telas: arrivals("poll", 3.3 * factor, 2, duration),
    balcao: arrivals("work", 1.7 * factor, 3, duration),
    reservas_balcao: arrivals("counterBooking", bookings, 3, duration),
    visitas: arrivals("visit", 1.7 * factor, 3, duration),
    reservas_online: arrivals("onlineBooking", bookings, 8, duration),
  };
}

// SOBRECARGA=10: um excesso que termina 10 segundos antes da medida, para ver a recuperação.
const excess = __ENV.SOBRECARGA ? movement(Number(__ENV.SOBRECARGA), load.WARM - 10) : {};

export const options = {
  ...load.base,
  thresholds: load.thresholds([
    "painel",
    "busca",
    "financeiro",
    "criar-balcao",
    "pagina",
    "reservar",
    "confirmar",
    "criar-online",
    "reserva",
  ]),
  scenarios: {
    ...movement(Number(__ENV.FATOR ?? 1), load.WARM + load.MEASURE),
    ...Object.fromEntries(Object.entries(excess).map(([name, item]) => [`excesso_${name}`, item])),
  },
};

export function onlineBooking() {
  const arena = load.anyArena();
  const link = load.lookForSlot(arena, load.dayFromNow(3 + Math.floor(Math.random() * 26)));
  if (!link) return;
  const form = load.openForm(arena, link);
  if (!form.bilhete) return;
  // A API recusa quem preenche em menos de dois segundos.
  sleep(3);
  const sent = load.sendForm(arena, link, form, { expected: [409] });
  if (load.booked(sent)) load.openBooking(arena, sent.headers.Location);
}
