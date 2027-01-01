import type { Schemas } from "@quadraai/types";
import { addDays, daysBetween } from "./when";

type Options = Schemas["BookingOptionsOutput"];
export const WINDOW = 14;

/** O que está escolhido, a partir do endereço. O que faltar ou não existir vira o primeiro da lista. */
export function choose(options: Options, query: URLSearchParams) {
  const modality =
    options.modalities.find((item) => item.id === query.get("modalidade")) ?? options.modalities[0];
  if (!modality) return null;
  const courts = options.courts.filter((court) => court.modality_ids.includes(modality.id));
  const only = courts.length === 1 ? courts[0] : undefined;
  const court = only ?? courts.find((item) => item.id === query.get("quadra")) ?? null;
  const durations = [...new Set((court ? [court] : courts).flatMap((item) => item.durations))].sort(
    (a, b) => a - b,
  );
  const wanted = Number(query.get("duracao"));
  const duration = durations.includes(wanted) ? wanted : durations[0];
  if (duration === undefined) return null;

  const { first_day: first, last_day: last } = options;
  const asked = query.get("dia") ?? "";
  // Textos no formato AAAA-MM-DD ficam em ordem de data.
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked >= first && asked <= last;
  const day = valid && addDays(asked, 0) === asked ? asked : first;
  const start = addDays(first, Math.floor(daysBetween(first, day) / WINDOW) * WINDOW);
  const days = Array.from({ length: WINDOW }, (_, index) => addDays(start, index)).filter(
    (item) => item <= last,
  );
  const after = addDays(start, WINDOW);
  return {
    modality,
    courts,
    court,
    durations,
    duration,
    day,
    days,
    earlier: start > first ? addDays(start, -WINDOW) : null,
    later: after <= last ? after : null,
    tomorrow: day < last ? addDays(day, 1) : null,
  };
}
export type Choice = NonNullable<ReturnType<typeof choose>>;

/** O endereço da escolha atual com alguma coisa trocada. */
export function choiceUrl(
  choice: Choice,
  change: Partial<Record<"modalidade" | "quadra" | "duracao" | "dia", string | number | null>>,
): string {
  const query = new URLSearchParams();
  const values = {
    modalidade: choice.modality.id,
    quadra: choice.courts.length > 1 ? (choice.court?.id ?? null) : null,
    duracao: choice.duration,
    dia: choice.day,
    ...change,
  };
  for (const [key, value] of Object.entries(values)) if (value) query.set(key, String(value));
  return `/reservar?${query}`;
}
