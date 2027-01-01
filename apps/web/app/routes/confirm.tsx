import { money } from "@quadraai/landing";
import type { Schemas } from "@quadraai/types";
import type { ReactNode } from "react";
import { data, isRouteErrorResponse, redirect } from "react-router";
import { askApi, must, sendReservation } from "../booking.server";
import { button, Facts, Frame, Notice, quiet } from "../frame";
import { privateMeta } from "../head";
import { Message, SiteError } from "../message";
import { loadSite, type Site } from "../site.server";
import { capitalized, dayLabel, dayOf, durationLabel, momentLabel, timeLabel } from "../when";
import type { Route } from "./+types/confirm";

type Quote = Schemas["PublicQuoteOutput"];
type Booking = Schemas["PublicReservationInput"];

/** O horário escolhido, que viaja no endereço. A API confere cada valor. */
function slotOf(request: Request) {
  const query = new URL(request.url).searchParams;
  return {
    court_id: query.get("quadra") ?? "",
    modality_id: query.get("modalidade") ?? "",
    starts_at: query.get("inicio") ?? "",
    duration_minutes: Number(query.get("duracao")),
  };
}

/** De volta à escolha, no mesmo dia. */
function backUrl(request: Request, notice = false) {
  const slot = slotOf(request);
  const query = new URLSearchParams({
    modalidade: slot.modality_id,
    duracao: String(slot.duration_minutes),
    dia: slot.starts_at.slice(0, 10),
    ...(notice && { aviso: "ocupado" }),
  });
  return `/reservar?${query}`;
}

export async function loader({ request }: Route.LoaderArgs) {
  const site = await loadSite(request);
  const found = await askApi<Quote>(request, "/reservations/quote", slotOf(request));
  if (!found.ok && found.status < 500) {
    if (found.status === 429) {
      return data({ site, quote: null, back: backUrl(request) }, { status: 429 });
    }
    // Ocupado, fora das regras ou endereço adulterado: a saída é escolher outro.
    throw redirect(backUrl(request, true));
  }
  return data(
    { site, quote: must(found), back: backUrl(request) },
    { headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } },
  );
}

export async function action({ request }: Route.ActionArgs) {
  const site = await loadSite(request);
  const form = await request.formData();
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const values = {
    name: text("nome"),
    phone: text("celular"),
    email: text("email"),
    method: text("pagamento"),
  };
  if (!form.has("aceito")) {
    const errors = { policy: "Marque para continuar." };
    return data({ notice: "", errors, values }, { status: 422 });
  }
  const booking: Booking = {
    ...slotOf(request),
    quoted_total_cents: Number(text("valor")),
    payment_method: values.method as Booking["payment_method"],
    customer: { name: values.name, phone: values.phone, email: values.email || null },
    policy_accepted: true,
    ticket: text("bilhete"),
    subject: text("assunto"),
  };
  const sent = await sendReservation(request, booking);
  if (sent.ok) throw redirect(`/reserva?c=${encodeURIComponent(sent.value.token)}`, 303);
  if (sent.status >= 500) {
    // A reserva pode ter sido feita. Quem tentar de novo com o mesmo bilhete recebe a mesma.
    throw data(
      { site, fields: Object.fromEntries([...form].map(([key, value]) => [key, String(value)])) },
      { status: 503 },
    );
  }
  if (sent.code === "slot_unavailable" || sent.code === "booking_closed") {
    throw redirect(backUrl(request, true), 303);
  }
  const errors = {
    name: sent.fields["customer.name"],
    phone: sent.fields["customer.phone"],
    email: sent.fields["customer.email"],
    method: sent.fields.payment_method,
  };
  const known = Object.values(errors).some(Boolean);
  return data({ notice: known ? "" : sent.detail, errors, values }, { status: sent.status });
}

export const headers = ({ loaderHeaders, errorHeaders }: Route.HeadersArgs) =>
  errorHeaders ?? loaderHeaders;

export const meta = ({ loaderData }: Route.MetaArgs) =>
  loaderData ? privateMeta(loaderData.site, "Confirmar reserva") : [];

export const methodNames: Record<Schemas["PaymentOption"]["method"], string> = {
  pix: "PIX",
  cash: "Dinheiro",
  credit_card: "Cartão de crédito",
  debit_card: "Cartão de débito",
};

export default function Confirm({ loaderData, actionData }: Route.ComponentProps) {
  const { site, quote, back } = loaderData;
  if (!quote) {
    return (
      <Message
        title="Muitas tentativas"
        theme={site.page?.theme}
        action={{ label: "Ver horários", href: back }}
      >
        Aguarde alguns minutos e tente de novo.
      </Message>
    );
  }
  return (
    <Frame
      site={site}
      title={capitalized(dayLabel(dayOf(quote.starts_at, quote.timezone)))}
      about={<Summary quote={quote} back={back} />}
    >
      <Details quote={quote} attempt={actionData} />
    </Frame>
  );
}

function Summary({ quote, back }: { quote: Quote; back: string }) {
  const { timezone } = quote;
  const minutes = (Date.parse(quote.ends_at) - Date.parse(quote.starts_at)) / 60_000;
  const lines = quote.price_lines.length > 1 ? quote.price_lines : [];
  return (
    <>
      <p className="text-title tabular-nums">
        {timeLabel(quote.starts_at, timezone)} às {timeLabel(quote.ends_at, timezone)}
      </p>
      <Facts
        items={[
          ["Quadra", quote.court_name],
          ["Modalidade", quote.modality_name],
          ...lines.map((line): [string, ReactNode] => [
            `${line.name}, ${durationLabel(line.minutes)}`,
            `${money(line.price_cents)} por hora`,
          ]),
          [lines.length > 0 ? "Total" : durationLabel(minutes), money(quote.total_cents)],
          ...(quote.deposit_cents > 0
            ? [["Sinal para garantir", money(quote.deposit_cents)] as [string, ReactNode]]
            : []),
        ]}
      />
      <a href={back} className={`${quiet} self-start`}>
        Trocar horário
      </a>
    </>
  );
}

type Attempt = Route.ComponentProps["actionData"];
const field =
  "min-h-13 w-full rounded-(--radius) bg-white px-4 text-body text-ink ring-1 ring-muted ring-inset aria-invalid:ring-2 aria-invalid:ring-[#b3261e]";

function Details({ quote, attempt }: { quote: Quote; attempt: Attempt }) {
  const { contact, answer_until: answer, cancel_until: limit, timezone } = quote;
  const errors: Partial<
    Record<"name" | "phone" | "email" | "method" | "policy", string | undefined>
  > = attempt?.errors ?? {};
  const values = attempt?.values;
  const methods = quote.payment_methods;
  const chosen = methods.some((item) => item.method === values?.method)
    ? values?.method
    : methods.length === 1
      ? methods[0]?.method
      : undefined;
  return (
    <form method="post" className="flex flex-col gap-8">
      <h2 className="font-semibold text-title">Seus dados</h2>
      {attempt?.notice && <Notice>{attempt.notice}</Notice>}
      <div className="grid gap-6 sm:grid-cols-2">
        <Field name="nome" label="Nome" error={errors.name}>
          <input
            className={field}
            id="nome"
            name="nome"
            defaultValue={values?.name}
            autoComplete="name"
            required
            minLength={2}
            maxLength={120}
            {...described("nome", errors.name)}
          />
        </Field>
        <Field name="celular" label="Celular com DDD" error={errors.phone}>
          <input
            className={field}
            id="celular"
            name="celular"
            type="tel"
            defaultValue={values?.phone}
            autoComplete="tel-national"
            required
            maxLength={30}
            {...described("celular", errors.phone)}
          />
        </Field>
        {quote.sends_email && (
          <Field
            name="email"
            label="E-mail (opcional)"
            hint={
              answer
                ? "A resposta da arena chega por ele."
                : "A confirmação e as mudanças chegam por ele."
            }
            error={errors.email}
          >
            <input
              className={field}
              id="email"
              name="email"
              type="email"
              defaultValue={values?.email}
              autoComplete="email"
              maxLength={254}
              {...described("email", errors.email, true)}
            />
          </Field>
        )}
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-3 font-semibold text-lead">Como você vai pagar</legend>
        {methods.map((item) => (
          <label
            key={item.method}
            className="flex min-h-13 cursor-pointer items-start gap-4 rounded-(--radius) bg-tint px-4 py-3"
          >
            <input
              type="radio"
              name="pagamento"
              value={item.method}
              defaultChecked={item.method === chosen}
              required
              className="mt-1 size-5 shrink-0 accent-(--ink)"
            />
            <span>
              <span className="font-semibold">{methodNames[item.method]}</span>
              {item.instructions && <span className="block text-small">{item.instructions}</span>}
            </span>
          </label>
        ))}
        {errors.method && <Problem id="pagamento-erro">{errors.method}</Problem>}
      </fieldset>
      <div className="flex max-w-[60ch] flex-col gap-4">
        <h2 className="font-semibold text-lead">Antes de confirmar</h2>
        {answer && (
          <p>
            A arena confere cada pedido e responde até {momentLabel(answer, timezone)}. O horário
            fica guardado para você até lá.
          </p>
        )}
        <p>
          {limit
            ? `Dá para cancelar pela página até ${momentLabel(limit, timezone)}. Depois disso, só falando com a arena.`
            : "Este horário já está perto demais para cancelar pela página. Se precisar, fale com a arena."}
        </p>
        <label className="flex min-h-11 cursor-pointer items-start gap-4 py-2">
          <input
            type="checkbox"
            name="aceito"
            required
            className="mt-1 size-5 shrink-0 accent-(--ink)"
            {...described("aceito", errors.policy)}
          />
          <span>Concordo com o prazo de cancelamento e com o uso dos meus dados na reserva.</span>
        </label>
        {errors.policy && <Problem id="aceito-erro">{errors.policy}</Problem>}
        <a href="/privacidade" className={`${quiet} self-start`}>
          Ver como seus dados são usados
        </a>
      </div>
      {/* Ninguém vê este campo. Só um programa que preenche tudo escreve nele. */}
      <div aria-hidden="true" className="sr-only">
        <label htmlFor="assunto">Assunto</label>
        <input id="assunto" name="assunto" tabIndex={-1} autoComplete="off" />
      </div>
      <input type="hidden" name="valor" value={quote.total_cents} />
      <input type="hidden" name="bilhete" value={quote.ticket} />
      <div className="flex flex-col items-start gap-3">
        <button type="submit" className={`${button} max-sm:w-full`}>
          {answer ? "Enviar pedido" : "Confirmar reserva"}
        </button>
        {contact && (
          <a href={contact.href} className={quiet}>
            {contact.label}
          </a>
        )}
      </div>
    </form>
  );
}

const described = (name: string, error?: string, hint?: boolean) => ({
  ...(error && { "aria-invalid": true }),
  ...((error || hint) && {
    "aria-describedby": [hint && `${name}-ajuda`, error && `${name}-erro`]
      .filter(Boolean)
      .join(" "),
  }),
});

function Field({
  name,
  label,
  hint,
  error,
  children,
}: {
  name: string;
  label: string;
  hint?: string;
  error: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={name} className="font-semibold">
        {label}
      </label>
      {children}
      {hint && (
        <p id={`${name}-ajuda`} className="text-small">
          {hint}
        </p>
      )}
      {error && <Problem id={`${name}-erro`}>{error}</Problem>}
    </div>
  );
}

const Problem = ({ id, children }: { id: string; children: ReactNode }) => (
  <p id={id} className="font-semibold text-[#8c1d18] text-small">
    {children}
  </p>
);

/** A resposta se perdeu. O formulário vai de novo igual, com o mesmo bilhete. */
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const lost = isRouteErrorResponse(error) && error.data?.fields ? error.data : null;
  if (!lost) return <SiteError error={error} />;
  const { site, fields } = lost as { site: Site; fields: Record<string, string> };
  return (
    <Frame site={site} title="A confirmação não chegou">
      <title>{`Confirmar reserva | ${site.name}`}</title>
      <meta name="robots" content="noindex" />
      <form method="post" className="flex flex-col items-start gap-6">
        <p className="max-w-[46ch] text-lead">
          Não sabemos se a sua reserva foi feita. Tente de novo: se ela já existir, você vai para
          ela, sem reservar duas vezes.
        </p>
        {Object.entries(fields).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <button type="submit" className={button}>
          Tentar de novo
        </button>
      </form>
    </Frame>
  );
}
