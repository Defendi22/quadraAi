const exact = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const whole = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  maximumFractionDigits: 0,
});
const amount = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2 });

export const formatMoney = (cents: number) => exact.format(cents / 100);
/** Sem os centavos quando eles são zero. Para rótulos curtos, nunca para colunas. */
export const shortMoney = (cents: number) =>
  cents % 100 === 0 ? whole.format(cents / 100) : formatMoney(cents);
/** O valor como se digita: "120,00". */
export const moneyText = (cents: number) => amount.format(cents / 100);

/** Lê o que a pessoa digitou, sem conta com fração. Devolve nulo se não for um valor. */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/R\$|\s/g, "");
  const match =
    /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(clean) ?? /^(\d+)\.(\d{1,2})$/.exec(clean);
  if (!match?.[1]) return null;
  return Number(match[1].replaceAll(".", "")) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}
