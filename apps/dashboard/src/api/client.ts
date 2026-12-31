import type { paths, Schemas } from "@quadraai/types";
import createClient from "openapi-fetch";
import { offline, Problem, toProblem } from "./problem";
import { accessToken, renewSession } from "./session";

export type { Schemas };

async function send(request: Request): Promise<Response> {
  try {
    return await fetch(request);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw offline();
  }
}

async function authorizedFetch(request: Request): Promise<Response> {
  // Entrar, convites e senha não usam token, e um 401 ali é a resposta em si.
  if (new URL(request.url).pathname.startsWith("/api/v1/auth/")) return send(request);

  const attempt = async () => {
    const copy = request.clone();
    const token = await accessToken();
    if (token) copy.headers.set("Authorization", `Bearer ${token}`);
    return send(copy);
  };
  const response = await attempt();
  if (response.status !== 401) return response;
  return (await renewSession()) ? attempt() : response;
}

export const api = createClient<paths>({ baseUrl: location.origin, fetch: authorizedFetch });

/** Devolve os dados ou lança um `Problem`. */
export async function call<T>(
  pending: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await pending;
  if (!response.ok) throw toProblem(response.status, error);
  return data as T;
}

export { Problem };
