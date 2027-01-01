/** Só aceita caminhos do próprio painel. "//site", "/\\site" e "/<tab>/site" levariam para fora. */
export function safeReturnPath(value: string | null): string {
  if (!value?.startsWith("/")) return "/";
  // O navegador descarta tabulação e quebra de linha antes de ler o endereço.
  const origin = "http://painel.invalid";
  return URL.canParse(value, origin) && new URL(value, origin).origin === origin ? value : "/";
}
