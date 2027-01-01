import type { Recurring } from "@/api/recurring";
import type { Reservation, ReservationDetail, Status } from "@/api/reservations";
import { clock, weekdayNames } from "./week";

export const statusLabels: Record<Status, string> = {
  pending_approval: "Esperando resposta",
  awaiting_payment: "Esperando pagamento",
  confirmed: "Confirmada",
  completed: "Concluída",
  no_show: "Não apareceu",
  rejected: "Recusada",
  expired: "Expirada",
  cancelled: "Cancelada",
};

export const statusVariants: Record<Status, "positive" | "warning" | "negative" | "neutral"> = {
  pending_approval: "warning",
  awaiting_payment: "warning",
  confirmed: "positive",
  completed: "neutral",
  no_show: "negative",
  rejected: "neutral",
  expired: "neutral",
  cancelled: "neutral",
};

export const sourceLabels: Record<Reservation["source"], string> = {
  online: "Página pública",
  staff: "Equipe",
  recurring: "Horário fixo",
};

type Weekly = Pick<Recurring, "weekday" | "start_minute" | "duration_minutes">;
const between = ({ start_minute, duration_minutes }: Weekly) =>
  `${clock(start_minute)} às ${clock(start_minute + duration_minutes)}`;
/** "Terça, 19:00 às 20:00". */
export function weeklyText(item: Weekly): string {
  const day = weekdayNames[item.weekday] ?? "";
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${between(item)}`;
}
/** "Toda terça, das 19:00 às 20:00". */
export const everyWeek = (item: Weekly) =>
  `${item.weekday % 6 === 0 ? "Todo" : "Toda"} ${weekdayNames[item.weekday]}, das ${between(item)}`;

/** Datas que a rotina pulou e ninguém resolveu ainda com o cliente. */
export const skippedAlone = (item: Recurring) => item.skipped.filter((skip) => !skip.seen);

/** Uma linha do histórico, como a equipe contaria. */
export function historyText(item: ReservationDetail["history"][number]): string {
  if (item.previous_starts_at) return "Reagendada";
  if (item.from_status === null) {
    return item.to_status === "pending_approval" ? "Pedido recebido" : "Reserva criada";
  }
  if (item.from_status === "pending_approval" && item.to_status === "confirmed") return "Aprovada";
  return statusLabels[item.to_status];
}
