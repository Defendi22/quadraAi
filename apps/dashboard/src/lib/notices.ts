import type { Messages, Notice, NoticeEvent, NoticeOption } from "@/api/notices";
import { clockIn, dateIn, dayMonth, shortDay, todayIn, weekdayOf } from "./week";

/** O que a lista do sino conta. O que a própria equipe fez não vira aviso. */
export function noticeText({ event, customer_name: name }: Notice): string {
  switch (event) {
    case "requested":
      return `${name} pediu um horário`;
    case "confirmed":
      return `${name} reservou pela página`;
    case "cancelled":
      return `${name} cancelou a reserva`;
    case "expired":
      return `O pedido de ${name} venceu sem resposta`;
    case "recurring_skipped":
      return `O horário fixo de ${name} ficou com data sem jogo`;
    default:
      return `A reserva de ${name} mudou`;
  }
}

/** "Areia 1, qua 20/01 às 18:00", no fuso da arena. */
export function noticePlace({ court_name, starts_at }: Notice, timezone: string): string {
  if (!starts_at) return court_name;
  const date = dateIn(timezone, starts_at);
  return `${court_name}, ${shortDay(weekdayOf(date))} ${dayMonth(date)} às ${clockIn(timezone, starts_at)}`;
}

/** "hoje às 14:05" ou "30/12 às 09:10". */
export function momentText(timezone: string, iso: string): string {
  const date = dateIn(timezone, iso);
  const day = date === todayIn(timezone) ? "hoje" : dayMonth(date);
  return `${day} às ${clockIn(timezone, iso)}`;
}

const emailNames: Record<NoticeEvent, string> = {
  requested: "Pedido recebido",
  confirmed: "Confirmação",
  rejected: "Pedido recusado",
  expired: "Pedido vencido",
  cancelled: "Cancelamento",
  rescheduled: "Novo horário",
  reminder: "Lembrete",
  recurring_started: "Horário fixo marcado",
  recurring_ended: "Horário fixo encerrado",
  recurring_skipped: "Data sem jogo",
};

export function emailText(
  { event, status, sent_at }: Messages["items"][number],
  timezone: string,
): { name: string; result: string } {
  const results = {
    sent: sent_at ? `enviado ${momentText(timezone, sent_at)}` : "enviado",
    queued: "saindo agora",
    retrying: "ainda não saiu. Vamos tentar de novo",
    refused: "recusado. Confira o endereço",
    failed: "não saiu",
    skipped: "não enviado",
  };
  return { name: emailNames[event], result: results[status] };
}

/** O que dizer à equipe antes de uma mudança que o cliente precisa saber. */
export function tellCustomer(messages: Messages | undefined, event: NoticeEvent): string {
  // Sem a resposta da API, a tela não sabe. Pedir para avisar nunca deixa o cliente sem saber.
  if (!messages) return "Confira se o cliente ficou sabendo.";
  if (messages.refused) return "Avise o cliente: o último e-mail para ele foi recusado.";
  return messages.sends.includes(event)
    ? "O cliente recebe um e-mail."
    : "Avise o cliente: ele não recebe e-mail.";
}

type Group = { title: string; text: string; items: [NoticeOption["key"], string, string][] };
export const optionGroups: Group[] = [
  {
    title: "Para o cliente",
    text: "Saem com o nome e a cor da arena, para quem informou um e-mail.",
    items: [
      ["customer_confirmed", "Reserva confirmada", "Com o link para ver e cancelar."],
      ["customer_reminder", "Lembrete do jogo", "Antes de cada jogo confirmado."],
      ["customer_rescheduled", "Novo horário", "Quando a equipe muda o dia, a hora ou a quadra."],
      ["customer_cancelled", "Reserva cancelada", "Pela equipe ou pelo próprio cliente."],
      ["customer_requested", "Pedido recebido", "Quando a reserva espera a sua aprovação."],
      ["customer_declined", "Pedido não atendido", "Quando a equipe recusa ou o prazo vence."],
      ["customer_recurring", "Horário fixo", "Quando começa e quando é encerrado."],
    ],
  },
  {
    title: "Para a equipe",
    text: "Chegam no e-mail da arena. No sino do painel, todos aparecem de qualquer forma.",
    items: [
      ["staff_requested", "Novo pedido", "Com o prazo para responder."],
      ["staff_booked", "Nova reserva pela página", "Um e-mail a cada reserva feita."],
      ["staff_cancelled", "Cliente cancelou", "O horário volta a ficar livre."],
      ["staff_skipped", "Horário fixo sem jogo", "Quando uma data não pôde ser marcada."],
    ],
  },
];
export const optionNames = Object.fromEntries(
  optionGroups.flatMap(({ items }) => items.map(([key, name]) => [key, name])),
);

export const hoursText = (hours: number) =>
  hours % 24 === 0
    ? `${hours / 24} ${hours === 24 ? "dia" : "dias"} antes`
    : `${hours} ${hours === 1 ? "hora" : "horas"} antes`;
