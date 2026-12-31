import { money } from "@quadraai/landing";
import type { Schemas } from "@quadraai/types";
import { type ReactNode, useId } from "react";
import { data } from "react-router";
import { askApi, must } from "../booking.server";
import { type Choice, choiceUrl, choose } from "../choices";
import { button, Facts, Frame, Notice, quiet } from "../frame";
import { bookingMeta } from "../head";
import { Message } from "../message";
import { loadSite } from "../site.server";
import {
  capitalized,
  dayLabel,
  dayOf,
  durationLabel,
  monthLabel,
  timeLabel,
  weekdayLabel,
} from "../when";
import type { Route } from "./+types/book";

type Slot = Schemas["PublicAvailabilityOutput"]["slots"][number];

export async function loader({ request }: Route.LoaderArgs) {
  const site = await loadSite(request);
  const query = new URL(request.url).searchParams;
  const found = await askApi<Schemas["BookingOptionsOutput"]>(request, "/booking");
  const headers = { "Cache-Control": "no-store" };
  if (!found.ok && found.code === "booking_closed") {
    return data(
      { site, open: null },
      { status: 404, headers: { ...headers, "X-Robots-Tag": "noindex" } },
    );
  }
  const options = must(found);
  const choice = choose(options, query);
  let slots: Slot[] = [];
  if (choice) {
    const wanted = new URLSearchParams({
      date: choice.day,
      modality_id: choice.modality.id,
      duration: String(choice.duration),
    });
    if (choice.court) wanted.set("court_id", choice.court.id);
    slots = must(
      await askApi<Schemas["PublicAvailabilityOutput"]>(request, `/availability?${wanted}`),
    ).slots;
  }
  const taken = query.get("aviso") === "ocupado";
  return data({ site, open: { options, choice, slots, taken } }, { headers });
}

export const headers = ({ loaderHeaders, errorHeaders }: Route.HeadersArgs) =>
  errorHeaders ?? loaderHeaders;

export const meta = ({ loaderData }: Route.MetaArgs) =>
  loaderData ? bookingMeta(loaderData.site) : [];

export default function Book({ loaderData: { site, open } }: Route.ComponentProps) {
  if (!open) {
    return (
      <Message
        title="Reservas fechadas"
        theme={site.page?.theme}
        action={{ label: "Ir para o início", href: "/" }}
      >
        {site.name} não está recebendo reservas pela página. Fale direto com a arena.
      </Message>
    );
  }
  const { options, choice, slots, taken } = open;
  const { contact, timezone } = options;
  return (
    <Frame
      site={site}
      title="Escolha seu horário"
      about={
        choice && (
          // No celular, as escolhas marcadas já estão logo abaixo.
          <div className="max-lg:hidden">
            <Facts
              items={[
                ["Modalidade", choice.modality.name],
                ["Quadra", choice.court?.name ?? "Qualquer uma"],
                ["Duração", durationLabel(choice.duration)],
                ["Dia", capitalized(dayLabel(choice.day))],
              ]}
            />
          </div>
        )
      }
    >
      {taken && <Notice>Esse horário não está mais livre. Escolha outro.</Notice>}
      {choice ? (
        <>
          <Choices choice={choice} modalities={options.modalities} />
          <Free choice={choice} slots={slots} timezone={timezone} />
        </>
      ) : (
        <p className="text-lead">Nenhuma quadra está aberta para reserva agora.</p>
      )}
      {contact && (
        <p>
          Não achou o que queria?{" "}
          <a href={contact.href} className={quiet}>
            {contact.label}
          </a>
        </p>
      )}
    </Frame>
  );
}

function Choices({
  choice,
  modalities,
}: {
  choice: Choice;
  modalities: Schemas["BookingModality"][];
}) {
  return (
    <div className="flex flex-col gap-8">
      {modalities.length > 1 && (
        <Group title="Modalidade">
          {modalities.map(({ id, name }) => (
            <Option
              key={id}
              href={choiceUrl(choice, { modalidade: id, quadra: null })}
              chosen={id === choice.modality.id}
            >
              {name}
            </Option>
          ))}
        </Group>
      )}
      {choice.courts.length > 1 && (
        <Group title="Quadra">
          <Option href={choiceUrl(choice, { quadra: null })} chosen={!choice.court}>
            Qualquer uma
          </Option>
          {choice.courts.map(({ id, name }) => (
            <Option
              key={id}
              href={choiceUrl(choice, { quadra: id })}
              chosen={id === choice.court?.id}
            >
              {name}
            </Option>
          ))}
        </Group>
      )}
      {choice.durations.length > 1 && (
        <Group title="Duração">
          {choice.durations.map((minutes) => (
            <Option
              key={minutes}
              href={`${choiceUrl(choice, { duracao: minutes })}#dia`}
              chosen={minutes === choice.duration}
            >
              {durationLabel(minutes)}
            </Option>
          ))}
        </Group>
      )}
      <Days choice={choice} />
    </div>
  );
}

const tone = (chosen: boolean) =>
  chosen ? "bg-primary font-semibold text-on-primary" : "bg-tint hover:bg-ink hover:text-paper";

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <nav aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="font-semibold text-lead">
        {title}
      </h2>
      <ul className="flex flex-wrap gap-2">{children}</ul>
    </nav>
  );
}

function Option({
  href,
  chosen,
  children,
}: {
  href: string;
  chosen: boolean;
  children: ReactNode;
}) {
  return (
    <li>
      <a
        href={href}
        rel="nofollow"
        aria-current={chosen || undefined}
        className={`inline-flex min-h-12 items-center rounded-(--radius) px-4 py-2 ${tone(chosen)}`}
      >
        {children}
      </a>
    </li>
  );
}

/** Duas semanas inteiras à vista, sem rolar para o lado. */
function Days({ choice }: { choice: Choice }) {
  const id = useId();
  return (
    <nav aria-labelledby={id} id="dia" className="flex scroll-mt-6 flex-col gap-3">
      <h2 id={id} className="font-semibold text-lead">
        Dia
      </h2>
      <ul className="grid grid-cols-7 gap-1 sm:gap-2">
        {choice.days.map((day) => (
          <li key={day}>
            <a
              href={`${choiceUrl(choice, { dia: day })}#dia`}
              rel="nofollow"
              aria-current={day === choice.day ? "date" : undefined}
              className={`flex flex-col items-center rounded-(--radius) py-2 text-small leading-tight ${tone(day === choice.day)}`}
            >
              <span>{weekdayLabel(day)}</span>{" "}
              <span className="font-semibold text-lead tabular-nums">{Number(day.slice(8))}</span>{" "}
              <span>{monthLabel(day)}</span>
            </a>
          </li>
        ))}
      </ul>
      {(choice.earlier || choice.later) && (
        <div className="flex flex-wrap justify-between gap-x-6">
          {choice.earlier && (
            <a
              href={`${choiceUrl(choice, { dia: choice.earlier })}#dia`}
              rel="nofollow"
              className={quiet}
            >
              Dias anteriores
            </a>
          )}
          {choice.later && (
            <a
              href={`${choiceUrl(choice, { dia: choice.later })}#dia`}
              rel="nofollow"
              className={`${quiet} ml-auto`}
            >
              Próximos dias
            </a>
          )}
        </div>
      )}
    </nav>
  );
}

function Free({ choice, slots, timezone }: { choice: Choice; slots: Slot[]; timezone: string }) {
  const courts = choice.courts
    .map((court) => ({ ...court, slots: slots.filter((slot) => slot.court_id === court.id) }))
    .filter((court) => court.slots.length > 0);
  return (
    <section aria-labelledby="horarios" className="flex flex-col gap-6">
      <h2 id="horarios" className="font-semibold text-title">
        {courts.length > 0 ? "Horários livres" : "Nenhum horário livre"}
      </h2>
      {courts.length === 0 && (
        <div className="flex flex-col items-start gap-5">
          <p className="max-w-[46ch]">
            {capitalized(dayLabel(choice.day))} não tem mais horário para {choice.modality.name} com
            essa duração.
          </p>
          {choice.tomorrow && (
            <a
              href={`${choiceUrl(choice, { dia: choice.tomorrow })}#dia`}
              rel="nofollow"
              className={button}
            >
              Ver {dayLabel(choice.tomorrow)}
            </a>
          )}
        </div>
      )}
      {courts.map((court) => {
        const first = court.slots[0]?.total_cents;
        // Um preço só fica no título. Preços que mudam com a hora ficam em cada horário.
        const same = court.slots.every((slot) => slot.total_cents === first);
        return (
          <section key={court.id} aria-label={court.name} className="flex flex-col gap-3">
            <h3 className="flex flex-wrap items-baseline justify-between gap-x-6 text-lead">
              <span className="font-semibold">{court.name}</span>
              {same && first !== undefined && <span className="tabular-nums">{money(first)}</span>}
            </h3>
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-6">
              {court.slots.map((slot) => {
                const day = dayOf(slot.starts_at, timezone);
                const query = new URLSearchParams({
                  quadra: court.id,
                  modalidade: choice.modality.id,
                  duracao: String(choice.duration),
                  inicio: slot.starts_at,
                });
                return (
                  <li key={slot.starts_at}>
                    <a
                      href={`/reservar/confirmar?${query}`}
                      rel="nofollow"
                      className="flex min-h-14 flex-col items-center justify-center rounded-(--radius) bg-tint px-1 py-2 hover:bg-primary hover:text-on-primary"
                    >
                      <span className="font-semibold text-lead tabular-nums">
                        {timeLabel(slot.starts_at, timezone)}
                      </span>
                      {/* Quem fecha de madrugada tem horários que já são do dia seguinte. */}
                      {day !== choice.day && (
                        <span className="text-small">já {weekdayLabel(day)}</span>
                      )}
                      {!same && (
                        <span className="text-small tabular-nums">{money(slot.total_cents)}</span>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
