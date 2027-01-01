import { data } from "react-router";
import { Frame, quiet } from "../frame";
import { privateMeta } from "../head";
import { loadSite } from "../site.server";
import type { Route } from "./+types/privacy";

export async function loader({ request }: Route.LoaderArgs) {
  const headers = { "Cache-Control": "no-cache", "X-Robots-Tag": "noindex" };
  return data(await loadSite(request), { headers });
}

export const headers = ({ loaderHeaders, errorHeaders }: Route.HeadersArgs) =>
  errorHeaders ?? loaderHeaders;

export const meta = ({ loaderData }: Route.MetaArgs) =>
  loaderData ? privateMeta(loaderData, "Privacidade") : [];

/**
 * Só o que o sistema de fato faz hoje. O texto espera revisão jurídica (PLAN.md, Q8), e quem mudar
 * o que é coletado precisa mudar aqui também.
 */
export default function Privacy({ loaderData: site }: Route.ComponentProps) {
  const contact = site.page?.sections.find((section) => section.type === "contact");
  const channel = contact?.type === "contact" ? contact.channels[0] : undefined;
  const parts: [title: string, text: string][] = [
    [
      "O que guardamos",
      "Quando você reserva, guardamos o nome, o celular e, se você informar, o e-mail que digitou, além dos dados da reserva: quadra, horário, valor, forma de pagamento e o que a arena recebeu ou devolveu. Não pedimos documento nem número de cartão.",
    ],
    [
      "Para que serve",
      `Para guardar o seu horário e para a equipe da ${site.name} falar com você sobre ele. Quem informa um e-mail recebe a confirmação, as mudanças e um lembrete do jogo, e mais nada. Reservar não autoriza a arena a enviar propaganda.`,
    ],
    [
      "Quem vê",
      `A equipe da ${site.name}. O QuadraAI, sistema que a arena usa, guarda os dados em nome dela.`,
    ],
    [
      "O link da reserva",
      "Quem tiver o link vê o horário e quanto já foi pago, e consegue cancelar a reserva. O seu nome, o seu celular e o seu e-mail não aparecem ali.",
    ],
    [
      "Esta página",
      "Não usa cookies nem ferramentas que acompanham você em outros sites. Por segurança, os registros de acesso guardam o endereço de internet (IP) de quem visita.",
    ],
    [
      "Ver, corrigir ou apagar",
      `Peça à ${site.name} para ver, corrigir ou apagar os seus dados. A arena pode manter o que a lei exigir.`,
    ],
  ];
  return (
    <Frame site={site} title="Como seus dados são usados">
      {parts.map(([title, text]) => (
        <section key={title} className="flex flex-col gap-2">
          <h2 className="font-semibold text-lead">{title}</h2>
          <p className="max-w-[62ch]">{text}</p>
        </section>
      ))}
      {channel && (
        <a href={channel.href} rel="noopener" className={`${quiet} self-start`}>
          Falar com a arena: {channel.label}
        </a>
      )}
    </Frame>
  );
}
