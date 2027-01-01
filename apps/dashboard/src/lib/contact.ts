/** Telefones são guardados como "+5511987654321" e mostrados como se escreve no Brasil. */
export function phoneText(value: string | null): string {
  const match = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(value ?? "");
  return match ? `(${match[1]}) ${match[2]}-${match[3]}` : (value ?? "");
}

/** Fixo não tem WhatsApp, então a conversa é por ligação. */
export function contactLink(phone: string): { href: string; label: string } {
  return /^\+55\d{2}[2-5]\d{7}$/.test(phone)
    ? { href: `tel:${phone}`, label: "Ligar" }
    : { href: `https://wa.me/${phone.slice(1)}`, label: "Chamar no WhatsApp" };
}

const socialBases = {
  instagram: "https://instagram.com/",
  facebook: "https://facebook.com/",
  tiktok: "https://tiktok.com/@",
  youtube: "https://youtube.com/@",
  x: "https://x.com/",
};
export type Social = keyof typeof socialBases;

/** Aceita "@arena" ou o endereço. Quem confere se o endereço é da rede certa é a API. */
export function socialUrl(network: Social, text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value.replace(/^http:/i, "https:");
  if (value.includes("/")) return `https://${value}`;
  return socialBases[network] + value.replace(/^@/, "");
}

/** Lê "-23.5505, -46.6333", como o Google Maps copia. */
export function parsePosition(text: string): { latitude: string; longitude: string } | null {
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!match || Math.abs(Number(match[1])) > 90 || Math.abs(Number(match[2])) > 180) return null;
  // A API guarda seis casas, o que dá cerca de dez centímetros.
  return { latitude: Number(match[1]).toFixed(6), longitude: Number(match[2]).toFixed(6) };
}

export const states =
  "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" ");
