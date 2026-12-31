/** Datas e horas de relógio da arena. Datas são "AAAA-MM-DD", e 0 é domingo, como na API. */
const DAY = 1440;

export const weekdayNames = [
  "domingo",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
] as const;
/** A semana de trabalho começa na segunda. */
export const weekOrder = [1, 2, 3, 4, 5, 6, 0] as const;
export const shortDay = (weekday: number) => (weekdayNames[weekday] ?? "").slice(0, 3);

const utc = (date: string) => new Date(`${date}T00:00:00Z`);
export const addDays = (date: string, days: number) =>
  new Date(utc(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
export const weekdayOf = (date: string) => utc(date).getUTCDay();
export const mondayOf = (date: string) => addDays(date, -((weekdayOf(date) + 6) % 7));
/** "2026-12-31" vira "31/12". */
export const dayMonth = (date: string) => `${date.slice(8)}/${date.slice(5, 7)}`;
const longFormat = new Intl.DateTimeFormat("pt-BR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
/** "2027-01-20" vira "Quarta-feira, 20 de janeiro". */
export function longDay(date: string): string {
  const text = longFormat.format(utc(date));
  return text.charAt(0).toUpperCase() + text.slice(1);
}
export const isDate = (text: string | null): text is string =>
  !!text && /^20\d\d-\d\d-\d\d$/.test(text) && !Number.isNaN(utc(text).getTime());

export const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export function parseClock(text: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(text);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
/** Fim menor ou igual ao início é do dia seguinte: 18:00 às 00:00 termina no minuto 1440. */
export const endAfter = (start: number, end: number) => (end <= start ? end + DAY : end);

/** Como a hora aparece no campo. A API guarda minutos, com o dia seguinte acima de 1440. */
export type TimeRange = { open: string; close: string };
export const rangeText = (range: { open_minute: number; close_minute: number }): TimeRange => ({
  open: clock(range.open_minute),
  close: clock(range.close_minute),
});
export function rangeMinutes({ open, close }: TimeRange) {
  const start = parseClock(open) ?? 0;
  return { open_minute: start, close_minute: endAfter(start, parseClock(close) ?? 0) };
}

/** 90 vira "1h30" e 2880 vira "2 dias". */
export function duration(minutes: number): string {
  if (minutes >= DAY && minutes % DAY === 0) {
    return minutes === DAY ? "1 dia" : `${minutes / DAY} dias`;
  }
  const rest = minutes % 60;
  if (minutes < 60) return `${rest} min`;
  return `${Math.floor(minutes / 60)}h${rest ? String(rest).padStart(2, "0") : ""}`;
}

/** [1, 2, 3, 4, 5] vira "Seg a sex". */
export function daysLabel(days: readonly number[]): string {
  if (days.length === 7) return "Todos os dias";
  const picked = weekOrder.filter((day) => days.includes(day));
  const first = weekOrder.indexOf(picked[0] ?? 1);
  const inRow = picked.every((day, index) => weekOrder[first + index] === day);
  const names = picked.map(shortDay);
  const text =
    inRow && names.length > 2
      ? `${names[0]} a ${names.at(-1)}`
      : new Intl.ListFormat("pt-BR").format(names);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function parts(moment: Date, timezone: string) {
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    dateStyle: "short",
    timeStyle: "medium",
  });
  const [date = "", time = ""] = format.format(moment).split(" ");
  return { date, time };
}
export const todayIn = (timezone: string, now = new Date()) => parts(now, timezone).date;
export const clockIn = (timezone: string, iso: string) =>
  parts(new Date(iso), timezone).time.slice(0, 5);

export const dateIn = (timezone: string, iso: string) => todayIn(timezone, new Date(iso));

/** O instante em que o relógio da arena marca esta data e hora, esteja onde estiver o navegador. */
export function instantIn(timezone: string, date: string, minute: number): string {
  const wanted = utc(date).getTime() + minute * 60_000;
  const shown = (time: number) => {
    const local = parts(new Date(time), timezone);
    return Date.parse(`${local.date}T${local.time}Z`);
  };
  // A segunda passagem acerta as horas vizinhas de uma troca de horário de verão.
  let time = wanted - (shown(wanted) - wanted);
  time += wanted - shown(time);
  return new Date(time).toISOString();
}
