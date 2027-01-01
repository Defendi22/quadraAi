import type { Schemas } from "@quadraai/types";
import { data, redirect } from "react-router";

export type Site = Schemas["PublicSiteOutput"];

/**
 * O último site de cada endereço. A API é consultada a cada visita e só monta a página de novo
 * quando algo mudou, então uma alteração salva aparece no acesso seguinte.
 */
const copies = new Map<string, { etag: string; site: Site }>();
const MAX_COPIES = 500;

/** O Nginx sempre sobrescreve X-Tenant-Host. Sem ele (desenvolvimento), vale o host da URL. */
export function tenantHost(request: Request): string {
  return (request.headers.get("X-Tenant-Host") ?? new URL(request.url).hostname).toLowerCase();
}

function keep(host: string, etag: string | null, site: Site) {
  copies.delete(host);
  if (!etag) return;
  copies.set(host, { etag, site });
  const oldest = copies.keys().next().value;
  if (copies.size > MAX_COPIES && oldest !== undefined) copies.delete(oldest);
}

async function readSite(host: string): Promise<Site> {
  const api = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8000";
  const copy = copies.get(host);
  let response: Response | undefined;
  try {
    response = await fetch(`${api}/api/public/site`, {
      headers: { "X-Tenant-Host": host, ...(copy && { "If-None-Match": copy.etag }) },
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    console.error("API indisponível", error);
  }
  if (response?.status === 304 && copy) return copy.site;
  if (response?.ok) {
    const site = (await response.json()) as Site;
    keep(host, response.headers.get("ETag"), site);
    return site;
  }
  // Com a API fora do ar, a última versão boa ainda ajuda quem procura a arena.
  if (copy && (!response || response.status >= 500)) return copy.site;
  copies.delete(host);
  if (response?.status === 404) throw data(null, { status: 404 });
  throw data(null, { status: 503, headers: { "Retry-After": "3600" } });
}

/**
 * Descobre de qual arena é o endereço aberto. Lança 404 para endereço desconhecido,
 * 503 para arena suspensa ou API fora do ar e 301 para o endereço principal.
 */
export async function loadSite(request: Request): Promise<Site> {
  const site = await readSite(tenantHost(request));
  if (!site.is_canonical_host) {
    // Troca as partes da URL em vez de juntar textos: "//outro.site" não muda o destino.
    const { pathname, search } = new URL(request.url);
    const target = new URL(site.canonical_url);
    target.pathname = pathname;
    target.search = search;
    // Sem isso, o navegador guardaria o destino para sempre, mesmo depois de a arena trocá-lo.
    throw redirect(target.href, { status: 301, headers: { "Cache-Control": "no-cache" } });
  }
  return site;
}
