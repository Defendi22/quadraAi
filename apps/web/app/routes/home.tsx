import { Landing } from "@quadraai/landing";
import { data } from "react-router";
import { siteMeta } from "../head";
import { Message } from "../message";
import { loadSite } from "../site.server";
import type { Route } from "./+types/home";

export async function loader({ request }: Route.LoaderArgs) {
  const site = await loadSite(request);
  const headers: Record<string, string> = { "Cache-Control": "no-cache" };
  if (!site.page) headers["X-Robots-Tag"] = "noindex";
  return data(site, { headers });
}

export const headers = ({ loaderHeaders, errorHeaders }: Route.HeadersArgs) =>
  errorHeaders ?? loaderHeaders;

export const meta = ({ loaderData }: Route.MetaArgs) => (loaderData ? siteMeta(loaderData) : []);

export default function Home({ loaderData: site }: Route.ComponentProps) {
  if (site.page) return <Landing page={site.page} />;
  return (
    <Message title={site.name}>
      Em breve, você vai ver as quadras e os horários da arena nesta página.
    </Message>
  );
}
