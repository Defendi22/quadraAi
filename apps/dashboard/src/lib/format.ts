const dateFormat = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "short",
  year: "numeric",
});
const dateTimeFormat = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** "31 de dez. de 2026" vira "31 dez 2026", que cabe melhor nas listas. */
const clean = (text: string) => text.replaceAll(".", "").replaceAll(" de ", " ");
export const formatDate = (iso: string) => clean(dateFormat.format(new Date(iso)));
export const formatDateTime = (iso: string) => clean(dateTimeFormat.format(new Date(iso)));

/** Um dia do calendário, como "2027-01-10". Não muda com o fuso de quem lê. */
export const formatDay = (day: string) => formatDate(`${day}T12:00:00`);

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** "Arena São José" vira "arena-sao-jose". Segue a mesma regra que a API valida. */
const listFormat = new Intl.ListFormat("pt-BR");
/** Quadras, Preços e Contato. */
export const list = (items: string[]) => listFormat.format(items);

export const toSlug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");

/** O painel fica em app.<base> e as arenas em <endereço>.<base>. */
export const arenaHost = (slug: string, host = location.host) =>
  `${slug}.${host.replace(/^app\./, "")}`;
