import { useSyncExternalStore } from "react";
import { offline, toProblem } from "./problem";

/**
 * O token de acesso vive só na memória da aba. Quem mantém a sessão é o cookie
 * HttpOnly, que o JavaScript não lê (PLAN.md, seção 8).
 */
export type SessionStatus = "starting" | "offline" | "out" | "in";
type Tokens = { access_token: string; expires_in: number };

let token: string | null = null;
let expiresAt = 0;
let status: SessionStatus = "starting";
let renewal: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
// Sair ou entrar em uma aba vale para todas: evita misturar dados de duas pessoas.
const channel = "BroadcastChannel" in globalThis ? new BroadcastChannel("quadraai-session") : null;
channel?.addEventListener("message", () => location.assign("/"));

function setStatus(next: SessionStatus) {
  status = next;
  for (const listener of listeners) listener();
}

function store(tokens: Tokens) {
  token = tokens.access_token;
  expiresAt = Date.now() + tokens.expires_in * 1000;
  setStatus("in");
}

export function openSession(tokens: Tokens) {
  store(tokens);
  channel?.postMessage("changed");
}

function forget() {
  token = null;
  setStatus("out");
}

async function requestRenewal(): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch("/api/v1/auth/refresh", { method: "POST" });
  } catch {
    throw offline();
  }
  if (response.ok) {
    store((await response.json()) as Tokens);
    return true;
  }
  if (response.status === 401) {
    forget();
    return false;
  }
  // Falha passageira do servidor não encerra a sessão.
  throw toProblem(response.status, await response.json().catch(() => null));
}

/**
 * Renova uma vez só, mesmo com vários pedidos ao mesmo tempo. O bloqueio serializa as
 * abas: cada renovação troca o cookie, e reutilizar um cookie antigo encerra a sessão.
 */
export function renewSession(): Promise<boolean> {
  renewal ??= (
    navigator.locks ? navigator.locks.request("quadraai-refresh", requestRenewal) : requestRenewal()
  ).finally(() => {
    renewal = null;
  });
  return renewal;
}

export async function startSession() {
  setStatus("starting");
  try {
    await renewSession();
  } catch {
    setStatus("offline");
  }
}

export async function accessToken(): Promise<string | null> {
  // Renova 30 s antes do fim para não enviar um token prestes a vencer.
  if (token && Date.now() > expiresAt - 30_000) await renewSession();
  return token;
}

export async function signOut() {
  try {
    const response = await fetch("/api/v1/auth/logout", { method: "POST" });
    if (!response.ok) throw toProblem(response.status, null);
  } catch (error) {
    throw error instanceof TypeError ? offline() : error;
  }
  forget();
  channel?.postMessage("changed");
}

export function useSessionStatus(): SessionStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
  );
}
