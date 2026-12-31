/** Erro da API já pronto para mostrar: `detail` vem em português do servidor. */
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string,
    readonly fields: Record<string, string> = {},
    readonly requestId?: string,
  ) {
    super(code);
  }
}

export const offline = () =>
  new Problem(0, "network", "Não conseguimos falar com o servidor. Verifique sua conexão.");

export function toProblem(status: number, body: unknown): Problem {
  const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return new Problem(
    status,
    typeof data.code === "string" ? data.code : "unexpected",
    typeof data.detail === "string"
      ? data.detail
      : "Algo deu errado do nosso lado. Tente de novo em instantes.",
    (data.fields as Record<string, string>) ?? {},
    typeof data.request_id === "string" ? data.request_id : undefined,
  );
}

export function asProblem(error: unknown): Problem {
  return error instanceof Problem ? error : toProblem(500, null);
}
