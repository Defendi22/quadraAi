import { data } from "react-router";
import { loadSite } from "../site.server";
import type { Route } from "./+types/home";

export async function loader({ request }: Route.LoaderArgs) {
  const site = await loadSite(request);
  const headers: Record<string, string> = { "Cache-Control": "no-cache" };
  if (!site.is_published) headers["X-Robots-Tag"] = "noindex";
  return data(site, { headers });
}

export const headers = ({ loaderHeaders, errorHeaders }: Route.HeadersArgs) =>
  errorHeaders ?? loaderHeaders;

export const meta = ({ loaderData }: Route.MetaArgs) =>
  loaderData
    ? [
        { title: loaderData.name },
        { tagName: "link", rel: "canonical", href: `${loaderData.canonical_url}/` },
        ...(loaderData.is_published ? [] : [{ name: "robots", content: "noindex" }]),
      ]
    : [];

/** O nome ocupa a tela inteira e cabe em duas linhas em qualquer largura. */
function nameSize(name: string) {
  if (name.length <= 14) return "text-[clamp(2.75rem,13vw,12rem)]";
  if (name.length <= 28) return "text-[clamp(2.25rem,9.5vw,9rem)]";
  return "text-[clamp(1.5rem,5vw,5rem)]";
}

export default function Home({ loaderData: site }: Route.ComponentProps) {
  return (
    <main className="flex min-h-dvh flex-col justify-end bg-foreground px-6 py-10 text-background sm:px-12 sm:py-14">
      <h1
        className={`text-balance break-words font-semibold leading-[0.95] tracking-[-0.035em] ${nameSize(site.name)}`}
      >
        {site.name}
      </h1>
      <p className="mt-8 max-w-prose text-base sm:text-xl">
        Em breve, você vai ver as quadras e os horários da arena nesta página.
      </p>
    </main>
  );
}
