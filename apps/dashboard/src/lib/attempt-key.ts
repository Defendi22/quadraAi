/**
 * Identifica uma tentativa de gravar, para a API não repetir a mesma ação.
 * `crypto.randomUUID` só existe em HTTPS e em localhost, e o servidor de testes usa HTTP.
 */
export function newAttemptKey(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
