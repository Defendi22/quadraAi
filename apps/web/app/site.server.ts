import type { Schemas } from "@quadraai/types";
import { data, redirect } from "react-router";

export type Site = Schemas["PublicSiteOutput"];

/** O Nginx sempre sobrescreve X-Tenant-Host. Sem ele (desenvolvimento), vale o host da URL. */
export function tenantHost(request: Request): string {
  return request.headers.get("X-Tenant-Host") ?? new URL(request.url).hostname;
}

/**
 * Descobre de qual arena é o endereço aberto. Lança 404 para endereço desconhecido,
 * 503 para arena suspensa ou API fora do ar e 301 para o endereço principal.
 */
export async function loadSite(request: Request): Promise<Site> {
  const api = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8000";
  let response: Response;
  try {
    response = await fetch(`${api}/api/public/site`, {
      headers: { "X-Tenant-Host": tenantHost(request) },
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    console.error("API indisponível", error);
    throw unavailable();
  }
  if (response.status === 404) throw data(null, { status: 404 });
  if (!response.ok) throw unavailable();

  const site = (await response.json()) as Site;
  if (!site.is_canonical_host) {
    // Troca as partes da URL em vez de juntar textos: "//outro.site" não muda o destino.
    const { pathname, search } = new URL(request.url);
    const target = new URL(site.canonical_url);
    target.pathname = pathname;
    target.search = search;
    throw redirect(target.href, 301);
  }
  return site;
}

const unavailable = () => data(null, { status: 503, headers: { "Retry-After": "3600" } });
