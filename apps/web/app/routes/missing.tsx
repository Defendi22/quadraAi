import { data } from "react-router";
import { Message } from "../message";
import { loadSite } from "../site.server";
import type { Route } from "./+types/missing";

/** Caminho que não existe. Endereço secundário ainda leva ao principal, e só depois vem o 404. */
export async function loader({ request }: Route.LoaderArgs) {
  return data(await loadSite(request), { status: 404 });
}

export const meta = () => [
  { title: "Página não encontrada" },
  { name: "robots", content: "noindex" },
];

export default function Missing({ loaderData: site }: Route.ComponentProps) {
  return (
    <Message
      title="Página não encontrada"
      theme={site.page?.theme}
      action={{ label: "Ir para o início", href: "/" }}
    >
      Este endereço não existe no site de {site.name}.
    </Message>
  );
}
