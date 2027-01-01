const days = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const order = [1, 2, 3, 4, 5, 6, 0];

/** [1, 2, 3, 4, 5] vira "Segunda a sexta". 0 é domingo, e a semana começa na segunda. */
export function daysLabel(weekdays: readonly number[]): string {
  if (weekdays.length === 7) return "Todos os dias";
  const picked = order.filter((day) => weekdays.includes(day));
  const first = order.indexOf(picked[0] ?? 1);
  const inRow = picked.every((day, index) => order[first + index] === day);
  const names = picked.map((day) => days[day] ?? "");
  const text =
    inRow && names.length > 2
      ? `${names[0]} a ${names.at(-1)}`
      : new Intl.ListFormat("pt-BR").format(names);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
/** Acima de 1440 o horário é da madrugada seguinte: 1500 vira "01:00". */
export const spanLabel = (start: number, end: number) => `${clock(start)} às ${clock(end)}`;

const whole = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  maximumFractionDigits: 0,
});
const exact = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
export const money = (cents: number) => (cents % 100 ? exact : whole).format(cents / 100);

export const list = (names: string[]) => new Intl.ListFormat("pt-BR").format(names);
