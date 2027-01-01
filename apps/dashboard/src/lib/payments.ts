import type { Due } from "@/api/payments";

type Access = { context: { modules: string[] }; can: (permission: string) => boolean };
const MODULE = "finance";

/** A conta de uma reserva é de quem recebe, de quem devolve e de quem acompanha. */
export const canSeePayments = ({ context, can }: Access) =>
  context.modules.includes(MODULE) &&
  ["finance.read", "payments.record", "payments.refund"].some(can);
/** O caixa e as pendências da arena toda. */
export const canSeeCash = ({ context, can }: Access) =>
  context.modules.includes(MODULE) && can("finance.read");

/** `one` rotula o valor de uma reserva, e `many` a lista delas. */
export const dueLabels: Record<Due, { one: string; many: string }> = {
  receive: { one: "Falta receber", many: "A receber" },
  deposit: { one: "Falta o sinal", many: "Sinal" },
  refund: { one: "Falta devolver", many: "A devolver" },
};
