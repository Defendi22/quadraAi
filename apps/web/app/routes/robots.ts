import { loadSite } from "../site.server";
import type { Route } from "./+types/robots";

// Mesmo sem publicar, o buscador precisa abrir a página para ler o "noindex".
export async function loader({ request }: Route.LoaderArgs) {
  await loadSite(request);
  return new Response("User-agent: *\nAllow: /\n", {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
