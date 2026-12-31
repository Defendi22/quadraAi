/** Datas e horas como se dizem no Brasil. Um dia é "2027-01-02", sem hora nem fuso. */

const DAY = 86_400_000;
const at = (day: string) => new Date(`${day}T00:00:00Z`);

export const addDays = (day: string, count: number) =>
  new Date(at(day).getTime() + count * DAY).toISOString().slice(0, 10);
export const daysBetween = (first: string, last: string) =>
  Math.round((at(last).getTime() - at(first).getTime()) / DAY);

const format = (options: Intl.DateTimeFormatOptions, timeZone = "UTC") =>
  new Intl.DateTimeFormat("pt-BR", { ...options, timeZone });

/** "sábado, 2 de janeiro" */
export const dayLabel = (day: string) =>
  format({ weekday: "long", day: "numeric", month: "long" }).format(at(day));
/** "sáb" */
export const weekdayLabel = (day: string) =>
  format({ weekday: "short" }).format(at(day)).replace(".", "");
/** "jan" */
export const monthLabel = (day: string) =>
  format({ month: "short" }).format(at(day)).replace(".", "");

/** O dia de um instante no fuso da arena. */
export const dayOf = (moment: string, timeZone: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date(moment));
export const timeLabel = (moment: string, timeZone: string) =>
  format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, timeZone).format(
    new Date(moment),
  );
/** "sábado, 2 de janeiro, às 08:00" */
export const momentLabel = (moment: string, timeZone: string) =>
  `${dayLabel(dayOf(moment, timeZone))}, às ${timeLabel(moment, timeZone)}`;

/** 60 vira "1h", 90 vira "1h30" e 45 vira "45 min". */
export function durationLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest ? `${hours}h${String(rest).padStart(2, "0")}` : `${hours}h`;
}

export const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
