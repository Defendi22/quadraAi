import type { Reservation, ReservationDetail, Status } from "@/api/reservations";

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

/** Uma linha do histórico, como a equipe contaria. */
export function historyText(item: ReservationDetail["history"][number]): string {
  if (item.previous_starts_at) return "Reagendada";
  if (item.from_status === null) {
    return item.to_status === "pending_approval" ? "Pedido recebido" : "Reserva criada";
  }
  if (item.from_status === "pending_approval" && item.to_status === "confirmed") return "Aprovada";
  return statusLabels[item.to_status];
}
