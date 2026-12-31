import { data } from "react-router";
import { loadSite } from "../site.server";
import type { Route } from "./+types/sitemap";

/** As páginas indexáveis deste endereço. Sem publicação, não há nenhuma. */
export async function loader({ request }: Route.LoaderArgs) {
  const site = await loadSite(request);
  if (!site.page) throw data(null, { status: 404 });
  const paths = site.page.booking_url ? ["/", site.page.booking_url] : ["/"];
  const urls = paths.map(
    (path) => `<url><loc>${new URL(path, site.canonical_url).href}</loc></url>`,
  );
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>\n`,
    { headers: { "Content-Type": "application/xml; charset=utf-8" } },
  );
}
