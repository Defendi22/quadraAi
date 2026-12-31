import { loadSite } from "../site.server";
import type { Route } from "./+types/robots";

// Mesmo sem publicar, o buscador precisa abrir a página para ler o "noindex".
export async function loader({ request }: Route.LoaderArgs) {
  const site = await loadSite(request);
  const map = site.page ? `\nSitemap: ${site.canonical_url}/sitemap.xml\n` : "";
  // Cada dia e cada horário tem o próprio endereço. O buscador só precisa da tela inicial.
  return new Response(
    `User-agent: *\nAllow: /\nDisallow: /reservar?\nDisallow: /reservar/\n${map}`,
    {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    },
  );
}
