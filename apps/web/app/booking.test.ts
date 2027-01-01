import { afterEach, expect, test, vi } from "vitest";
import { askApi, sendReservation } from "./booking.server";
import { choiceUrl, choose } from "./choices";
import { dayLabel, dayOf, durationLabel, momentLabel, timeLabel } from "./when";

const SAO_PAULO = "America/Sao_Paulo";
const areia = { id: "c1", name: "Areia 1", modality_ids: ["m1"], durations: [60, 90] };
const coberta = { id: "c2", name: "Coberta", modality_ids: ["m1", "m2"], durations: [120, 60] };
const options = {
  timezone: SAO_PAULO,
  first_day: "2027-01-28",
  last_day: "2027-02-27",
  modalities: [
    { id: "m1", name: "Futevôlei" },
    { id: "m2", name: "Vôlei" },
  ],
  courts: [areia, coberta],
  contact: null,
};
const pick = (query = "") => choose(options, new URLSearchParams(query));

test("sem nada no endereço, já mostra o primeiro dia de qualquer quadra", () => {
  const choice = pick();
  expect(choice).toMatchObject({ day: "2027-01-28", court: null, duration: 60, earlier: null });
  expect(choice?.durations).toEqual([60, 90, 120]);
  expect(choice?.days).toHaveLength(14);
  expect(choice?.days[4]).toBe("2027-02-01");
  expect(choice?.later).toBe("2027-02-11");
});

test("o que não existe no endereço é ignorado", () => {
  for (const day of ["2027-02-30", "2026-01-01", "2027-02-28", "ontem", ""])
    expect(pick(`dia=${day}&duracao=45&quadra=x&modalidade=y`)).toMatchObject({
      day: "2027-01-28",
      duration: 60,
      court: null,
      modality: { id: "m1" },
    });
  // A quadra não tem a modalidade escolhida, e a que sobra é a única.
  expect(pick("modalidade=m2&quadra=c1")).toMatchObject({ court: { id: "c2" } });
  expect(choose({ ...options, modalities: [], courts: [] }, new URLSearchParams())).toBeNull();
});

test("as últimas semanas param no último dia, e o endereço guarda a escolha", () => {
  const choice = pick("dia=2027-02-26&quadra=c1&duracao=90");
  expect(choice?.days).toEqual(["2027-02-25", "2027-02-26", "2027-02-27"]);
  expect(choice).toMatchObject({ earlier: "2027-02-11", later: null, tomorrow: "2027-02-27" });
  if (!choice) return;
  expect(choiceUrl(choice, { dia: "2027-02-25" })).toBe(
    "/reservar?modalidade=m1&quadra=c1&duracao=90&dia=2027-02-25",
  );
  expect(choiceUrl(choice, { quadra: null })).not.toContain("quadra");
});

test("datas e horas no fuso da arena", () => {
  const late = "2027-01-03T02:30:00+00:00";
  expect(dayOf(late, SAO_PAULO)).toBe("2027-01-02");
  expect(timeLabel(late, SAO_PAULO)).toBe("23:30");
  expect(dayLabel("2027-01-02")).toBe("sábado, 2 de janeiro");
  expect(momentLabel(late, "America/Manaus")).toBe("sábado, 2 de janeiro, às 22:30");
  expect(timeLabel("2027-01-03T03:00:00Z", SAO_PAULO)).toBe("00:00");
  expect([60, 90, 45, 125].map(durationLabel)).toEqual(["1h", "1h30", "45 min", "2h05"]);
});

afterEach(() => vi.unstubAllGlobals());
const visit = new Request("http://interno:3000/reservar", {
  headers: { "X-Tenant-Host": "sol.localhost", "X-Real-IP": "198.51.100.7" },
});
function api(...replies: (() => Response)[]) {
  const spy = vi.fn(async (_url: string, _init: RequestInit) => {
    const reply = replies.shift();
    if (!reply) throw new TypeError("recusado");
    return reply();
  });
  vi.stubGlobal("fetch", spy);
  vi.spyOn(console, "error").mockImplementation(() => {});
  return spy;
}
const booking = {} as Parameters<typeof sendReservation>[1];

test("a API recebe a arena do endereço e o IP de quem visita", async () => {
  const fetch = api(() => Response.json({}));
  await askApi(visit, "/booking");
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    method: "GET",
    headers: { "X-Tenant-Host": "sol.localhost", "X-Real-IP": "198.51.100.7" },
  });
});

test("resposta perdida repete o mesmo envio uma vez, e recusa não repete", async () => {
  const lost = api(
    () => new Response("caiu", { status: 502 }),
    () => Response.json({ token: "abc" }, { status: 201 }),
  );
  await expect(sendReservation(visit, booking)).resolves.toEqual({
    ok: true,
    value: { token: "abc" },
  });
  expect(lost).toHaveBeenCalledTimes(2);
  const refused = api(() =>
    Response.json({ code: "slot_unavailable", detail: "Ocupado." }, { status: 409 }),
  );
  await expect(sendReservation(visit, booking)).resolves.toMatchObject({
    ok: false,
    code: "slot_unavailable",
    fields: {},
  });
  expect(refused).toHaveBeenCalledTimes(1);
  api();
  await expect(sendReservation(visit, booking)).resolves.toMatchObject({ status: 503 });
});
