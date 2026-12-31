/** Só aceita caminhos do próprio painel: "//site" e "/\site" levariam para fora. */
export function safeReturnPath(value: string | null): string {
  return value && /^\/(?![/\\])/.test(value) ? value : "/";
}
