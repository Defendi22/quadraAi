import type { Schemas } from "@quadraai/types";
import { data } from "react-router";
import { tenantHost } from "./site.server";

export type Failure = {
  ok: false;
  status: number;
  code: string;
  detail: string;
  fields: Record<string, string>;
};
export type Answer<T> = { ok: true; value: T } | Failure;

/** Chama a API pela arena do endereço aberto, com o IP de quem visita, que ela usa nos limites. */
export async function askApi<T>(
  request: Request,
  path: string,
  body?: unknown,
): Promise<Answer<T>> {
  const api = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8000";
  const headers: Record<string, string> = { "X-Tenant-Host": tenantHost(request) };
  const ip = request.headers.get("X-Real-IP");
  if (ip) headers["X-Real-IP"] = ip;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const response = await fetch(`${api}/api/public${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      signal: AbortSignal.timeout(12_000),
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const found = await response.json();
    if (response.ok) return { ok: true, value: found as T };
    const { code = "", detail = "", fields = {} } = found as Partial<Failure>;
    return { ok: false, status: response.status, code, detail, fields };
  } catch (error) {
    console.error("API indisponível", error);
    return { ok: false, status: 503, code: "unavailable", detail: "", fields: {} };
  }
}

/** Para o que não tem o que explicar a quem visita. */
export function must<T>(answer: Answer<T>): T {
  if (answer.ok) return answer.value;
  throw data(null, { status: answer.status === 404 ? 404 : 503 });
}

/**
 * Envia a reserva. Se a resposta se perder no caminho, repete uma vez: o bilhete garante que o
 * segundo envio devolve a mesma reserva em vez de criar outra.
 */
export async function sendReservation(request: Request, body: Schemas["PublicReservationInput"]) {
  const send = () => askApi<Schemas["CreatedReservationOutput"]>(request, "/reservations", body);
  const first = await send();
  return first.ok || first.status < 500 ? first : send();
}
