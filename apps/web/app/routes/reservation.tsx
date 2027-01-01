import { money } from "@quadraai/landing";
import type { Schemas } from "@quadraai/types";
import { data, redirect } from "react-router";
import { askApi, must } from "../booking.server";
import { button, Facts, Frame, Notice, quiet } from "../frame";
import { privateMeta } from "../head";
import { Message } from "../message";
import { loadSite, type Site } from "../site.server";
import { capitalized, dayLabel, dayOf, momentLabel, timeLabel } from "../when";
import type { Route } from "./+types/reservation";
import { methodNames } from "./confirm";

type Reservation = Schemas["PublicReservationOutput"];

const headersOf = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
const tokenOf = (request: Request) => new URL(request.url).searchParams.get("c") ?? "";
const linkOf = (token: string) => `/reserva?c=${encodeURIComponent(token)}`;

export async function loader({ request }: Route.LoaderArgs) {
  const site = await loadSite(request);
  const token = tokenOf(request);
  const found = await askApi<Reservation>(request, "/reservations/lookup", { token });
  if (!found.ok && found.status < 500) {
    return data({ site, found: null, link: "" }, { status: 404, headers: headersOf });
  }
  const link = `${site.canonical_url}${linkOf(token)}`;
  return data({ site, found: must(found), link }, { headers: headersOf });
}

export async function action({ request }: Route.ActionArgs) {
  await loadSite(request);
  const token = tokenOf(request);
  const sent = await askApi<Reservation>(request, "/reservations/cancel", { token });
  if (sent.ok) throw redirect(linkOf(token), 303);
  const notice = sent.detail || "Não deu para cancelar agora. Tente de novo.";
  return data({ notice }, { status: sent.status });
}

export const headers = ({ loaderHeaders, errorHeaders }: Route.HeadersArgs) =>
  errorHeaders ?? loaderHeaders;

export const meta = ({ loaderData }: Route.MetaArgs) =>
  loaderData ? privateMeta(loaderData.site, "Sua reserva") : [];

const over = { title: "Horário encerrado", text: "Este horário já passou." };
function situation({ status, answer_until, timezone, cancelled_by }: Reservation) {
  switch (status) {
    case "confirmed":
      return { title: "Reserva confirmada", text: "" };
    case "pending_approval":
      return {
        title: "Pedido enviado",
        text: answer_until
          ? `A arena responde até ${momentLabel(answer_until, timezone)}. O horário está guardado para você até lá. Abra este link de novo para ver a resposta.`
          : "Abra este link de novo para ver a resposta da arena.",
      };
    case "awaiting_payment":
      return { title: "Falta o pagamento", text: "O horário está guardado até o pagamento." };
    case "rejected":
      return { title: "Pedido recusado", text: "A arena não pôde atender este horário." };
    case "expired":
      return {
        title: "Pedido vencido",
        text: "A arena não respondeu a tempo, e o horário foi liberado.",
      };
    case "cancelled":
      return {
        title: "Reserva cancelada",
        text: cancelled_by === "customer" ? "" : "A arena cancelou esta reserva.",
      };
    default:
      return over;
  }
}

export default function View({ loaderData, actionData }: Route.ComponentProps) {
  const { site, found, link } = loaderData;
  if (!found) {
    return (
      <Message
        title="Reserva não encontrada"
        theme={site.page?.theme}
        action={{ label: "Ir para o início", href: "/" }}
      >
        Confira se o link foi copiado inteiro ou fale com a arena.
      </Message>
    );
  }
  const { timezone, contact } = found;
  const { title, text } = situation(found);
  const day = dayLabel(dayOf(found.starts_at, timezone));
  const time = timeLabel(found.starts_at, timezone);
  const active = found.status === "confirmed" || found.status === "pending_approval";
  const message = `Reserva ${found.code} na ${site.name}: ${day}, às ${time}. ${link}`;
  return (
    <Frame
      site={site}
      title={title}
      about={
        <>
          {text && <p className="max-w-[46ch] text-lead">{text}</p>}
          <Facts
            items={[
              ["Dia", capitalized(day)],
              ["Horário", `${time} às ${timeLabel(found.ends_at, timezone)}`],
              ["Quadra", found.court_name],
              ["Modalidade", found.modality_name],
              ["Valor", money(found.total_cents)],
              ["Código", found.code],
            ]}
          />
        </>
      }
    >
      {actionData?.notice && <Notice>{actionData.notice}</Notice>}
      {active && (
        <>
          <Payment found={found} />
          <section className="flex flex-col items-start gap-4">
            <h2 className="font-semibold text-title">Guarde este link</h2>
            <p className="max-w-[46ch]">
              É por ele que você volta a esta reserva. Quem tiver o link também consegue ver e
              cancelar.
            </p>
            <a
              href={`https://wa.me/?text=${encodeURIComponent(message)}`}
              rel="noopener"
              className={button}
            >
              Enviar pelo WhatsApp
            </a>
            <p className="select-all rounded-(--radius) bg-tint px-4 py-3 text-small">{link}</p>
          </section>
          <Place site={site} />
        </>
      )}
      {!active && (
        <a href="/reservar" className={`${button} self-start`}>
          Reservar outro horário
        </a>
      )}
      {active && <Cancel found={found} />}
      {contact && (
        <a href={contact.href} className={`${quiet} self-start`}>
          {contact.label}
        </a>
      )}
    </Frame>
  );
}

const pixNames: Record<Schemas["PixOutput"]["key_type"], string> = {
  cpf: "CPF",
  cnpj: "CNPJ",
  email: "e-mail",
  phone: "celular",
  random: "aleatória",
};

function Payment({ found }: { found: Reservation }) {
  const { payment_method: method, pix, deposit_cents: deposit, paid_cents: paid } = found;
  if (!method && !pix && paid <= 0) return null;
  const left = found.total_cents - paid;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-semibold text-title">Pagamento</h2>
      {paid > 0 && (
        <p>
          {left > 0
            ? `A arena já recebeu ${money(paid)}. Faltam ${money(left)}.`
            : "Esta reserva está paga."}
        </p>
      )}
      {method && left > 0 && (
        <p className="max-w-[60ch]">
          Forma escolhida: <span className="font-semibold">{methodNames[method.method]}</span>.
          {method.instructions && <span className="block">{method.instructions}</span>}
        </p>
      )}
      {deposit > paid && (
        <p>
          {pix
            ? `Pague o sinal de ${money(deposit - paid)} para garantir o horário.`
            : `Esta reserva tem sinal de ${money(deposit)}.`}
        </p>
      )}
      {pix && (
        <div className="flex flex-col gap-2 rounded-(--radius) bg-tint px-5 py-4">
          <p>Chave PIX ({pixNames[pix.key_type]})</p>
          <p className="select-all font-semibold text-lead">{pix.key}</p>
          <p>Em nome de {pix.holder_name}. Confira antes de pagar.</p>
        </div>
      )}
    </section>
  );
}

/** Onde é, se a arena mostra o endereço na página. */
function Place({ site }: { site: Site }) {
  const place = site.page?.sections.find((section) => section.type === "location");
  if (place?.type !== "location" || place.address.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-semibold text-title">Onde fica</h2>
      <address className="not-italic">
        {place.address.map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </address>
      {place.map_url && (
        <a href={place.map_url} rel="noopener" className={`${quiet} self-start`}>
          Ver no mapa
        </a>
      )}
    </section>
  );
}

function Cancel({ found }: { found: Reservation }) {
  const until = momentLabel(found.cancel_until, found.timezone);
  if (!found.can_cancel) {
    return (
      <p className="max-w-[46ch]">
        O prazo para cancelar pela página terminou em {until}. Se precisar, fale com a arena.
      </p>
    );
  }
  const pending = found.status === "pending_approval";
  return (
    <details className="group">
      <summary className="inline-flex min-h-11 cursor-pointer items-center underline underline-offset-4">
        {pending ? "Desistir do pedido" : "Cancelar a reserva"}
      </summary>
      <form method="post" className="flex flex-col items-start gap-4 pt-3">
        <p className="max-w-[46ch]">
          O horário volta a ficar livre para outras pessoas, e não dá para desfazer.
          {!pending && ` O prazo para cancelar pela página é ${until}.`}
        </p>
        <button type="submit" className={button}>
          {pending ? "Sim, desistir" : "Sim, cancelar"}
        </button>
      </form>
    </details>
  );
}
