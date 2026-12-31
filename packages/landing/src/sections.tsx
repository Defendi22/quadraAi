import { daysLabel, list, money, spanLabel } from "./format";
import { Markdown } from "./markdown";
import { Action, Band, CourtField, edge, Picture } from "./parts";
import type { SectionOf, SectionType } from "./types";

type Props<T extends SectionType> = {
  section: SectionOf<T>;
  column?: boolean;
  /** Para onde vai quem quer reservar, quando a arena recebe reservas pela página. */
  booking?: string | null;
};
const half = "(min-width: 1024px) 46vw, 94vw";

function Hero({ section }: Props<"hero">) {
  // Um título comprido desce um tamanho, para caber em duas linhas.
  const size = section.title.length > 26 ? "text-title" : "text-display";
  return (
    <section
      id="hero"
      className={`${edge} flex flex-1 flex-col justify-center gap-6 py-12 lg:min-h-[70svh]`}
    >
      <h1 className={`font-semibold ${size}`}>{section.title}</h1>
      {section.subtitle && <p className="max-w-[32ch] text-lead">{section.subtitle}</p>}
      {section.buttons.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-3 max-sm:flex-col">
          {section.buttons.map((link, index) => (
            <Action key={link.label} link={link} tone={index === 0 ? "primary" : "quiet"} />
          ))}
        </div>
      )}
    </section>
  );
}

function About({ section, column }: Props<"about">) {
  const [first, ...rest] = section.images;
  return (
    <Band id="about" title={section.title} column={column}>
      <div className="flex flex-col gap-8">
        {section.body && (
          <div className="prose max-w-[62ch] text-body">
            <Markdown text={section.body} />
          </div>
        )}
        {first && (
          <div className="grid grid-cols-2 gap-3">
            <Picture image={first} sizes={half} className="col-span-2 aspect-3/2 w-full" />
            {rest.map((image, index) => (
              <Picture
                key={image.sources[0]?.url}
                image={image}
                sizes="(min-width: 1024px) 23vw, 46vw"
                className={`aspect-4/3 w-full ${
                  rest.length % 2 === 1 && index === rest.length - 1 ? "col-span-2" : ""
                }`}
              />
            ))}
          </div>
        )}
      </div>
    </Band>
  );
}

function Modalities({ section, column }: Props<"modalities">) {
  return (
    <Band id="modalities" title={section.title} text={section.text} column={column}>
      <ul className="flex flex-col gap-7">
        {section.items.map((item) => (
          <li key={item.name} className="flex items-start gap-5">
            {item.image && (
              <Picture image={item.image} sizes="112px" className="aspect-square w-28 shrink-0" />
            )}
            <div className="flex min-w-0 flex-col gap-1">
              <h3 className="font-semibold text-lead">{item.name}</h3>
              {item.description && <p className="max-w-[46ch] text-body">{item.description}</p>}
            </div>
          </li>
        ))}
      </ul>
    </Band>
  );
}

type Court = SectionOf<"courts">["items"][number];

function CourtFacts({ court }: { court: Court }) {
  const facts = [
    court.is_covered && "Coberta",
    court.has_lighting && "Com iluminação",
    court.capacity && `Até ${court.capacity} pessoas`,
    ...court.features,
  ].filter((fact) => typeof fact === "string");
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-semibold text-lead">{court.name}</h3>
      {court.modalities.length > 0 && <p className="text-body">{list(court.modalities)}</p>}
      {court.description && <p className="max-w-[46ch] text-body">{court.description}</p>}
      {facts.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-small">
          {facts.map((fact) => (
            <li key={fact} className="rounded-(--radius) bg-tint px-3 py-1.5">
              {fact}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Logo depois de ver a quadra ou o preço é quando a pessoa quer saber se tem horário. */
function BookingLink({ href, tone }: { href?: string | null | undefined; tone?: "secondary" }) {
  if (!href) return null;
  return (
    <p className="mt-10">
      <Action link={{ label: "Ver horários livres", href }} {...(tone && { tone })} />
    </p>
  );
}

function Courts({ section, booking }: Props<"courts">) {
  // Sem nenhuma foto, uma lista de nomes grandes diz mais que uma fila de desenhos iguais.
  const illustrated = section.items.some((court) => court.images.length > 0);
  if (!illustrated) {
    return (
      <Band id="courts" title={section.title} text={section.text} layout="above">
        <ul className="grid gap-x-12 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
          {section.items.map((court) => (
            <li key={court.name}>
              <CourtFacts court={court} />
            </li>
          ))}
        </ul>
        <BookingLink href={booking} />
      </Band>
    );
  }
  return (
    <Band id="courts" title={section.title} text={section.text} layout="above">
      <ul className="flex flex-col gap-10 lg:gap-3">
        {section.items.map((court) => {
          const [first, ...rest] = court.images;
          return (
            <li key={court.name} className="grid gap-x-12 gap-y-5 lg:grid-cols-[7fr_5fr]">
              {first ? (
                <div className={rest.length > 0 ? "grid grid-cols-[3fr_1fr] gap-3" : ""}>
                  <Picture image={first} sizes={half} className="aspect-3/2 h-full w-full" />
                  {rest.length > 0 && (
                    <div className="flex flex-col gap-3">
                      {rest.slice(0, 2).map((image) => (
                        <Picture
                          key={image.sources[0]?.url}
                          image={image}
                          sizes="(min-width: 1024px) 12vw, 23vw"
                          className="min-h-0 w-full flex-1 basis-0"
                        />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <CourtField className="aspect-3/2" />
              )}
              <div className="lg:self-center">
                <CourtFacts court={court} />
              </div>
            </li>
          );
        })}
      </ul>
      <BookingLink href={booking} />
    </Band>
  );
}

function Pricing({ section, booking }: Props<"pricing">) {
  const single = section.tables.length === 1;
  return (
    <Band id="pricing" title={section.title} text={section.text} field="bg-primary text-on-primary">
      <div className="flex flex-col gap-14">
        {section.tables.map((table) => (
          <div key={`${table.courts}|${table.modalities}`} className="flex flex-col gap-6">
            <h3 className="font-semibold text-lead">
              {list(table.courts)}
              {table.modalities.length > 0 && (
                <span className="block font-normal text-body">{list(table.modalities)}</span>
              )}
            </h3>
            <div className={`grid gap-x-12 gap-y-7 ${single ? "" : "sm:grid-cols-2"}`}>
              {table.groups.map((group) => (
                <dl
                  key={group.weekdays.join()}
                  className="grid grid-cols-[1fr_auto] content-start gap-y-1.5"
                >
                  <dt className="col-span-2 font-semibold text-body">
                    {daysLabel(group.weekdays)}
                  </dt>
                  {group.bands.map((band) => (
                    <dd key={band.start_minute} className="col-span-2 grid grid-cols-subgrid">
                      <span className="text-body">
                        {spanLabel(band.start_minute, band.end_minute)}
                      </span>
                      <span className="text-right font-semibold text-lead tabular-nums">
                        {money(band.price_cents)}
                      </span>
                    </dd>
                  ))}
                </dl>
              ))}
            </div>
          </div>
        ))}
        {section.note && <p className="max-w-[46ch] text-body">{section.note}</p>}
      </div>
      <BookingLink href={booking} tone="secondary" />
    </Band>
  );
}

function Facilities({ section, column }: Props<"facilities">) {
  return (
    <Band id="facilities" title={section.title} text={section.text} column={column}>
      <ul className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {section.items.map((item) => (
          <li key={item.name} className="flex flex-col gap-1">
            <h3 className="font-semibold text-lead">{item.name}</h3>
            {item.description && <p className="text-body">{item.description}</p>}
          </li>
        ))}
      </ul>
    </Band>
  );
}

type Service = SectionOf<"services">["items"][number];
function price({ price_mode: mode, price_cents: cents }: Service) {
  if (mode === "free") return "Gratuito";
  if (mode === "on_request" || cents === null) return "Sob consulta";
  return mode === "from" ? `A partir de ${money(cents)}` : money(cents);
}

function Services({ section }: Props<"services">) {
  return (
    <Band id="services" title={section.title} text={section.text} layout="above" field="bg-tint">
      <ul className="flex flex-col gap-12">
        {section.items.map((item) => (
          <li
            key={item.name}
            className={`grid gap-x-10 gap-y-5 ${
              item.image
                ? "sm:grid-cols-[13rem_1fr] lg:grid-cols-[16rem_1fr_auto]"
                : "lg:grid-cols-[1fr_auto]"
            }`}
          >
            {item.image && (
              <Picture
                image={item.image}
                sizes="(min-width: 640px) 256px, 90vw"
                className="aspect-4/3 w-full"
              />
            )}
            <div className="flex flex-col gap-2">
              <h3 className="font-semibold text-lead">{item.name}</h3>
              {item.description && <p className="max-w-[54ch] text-body">{item.description}</p>}
              {item.availability && <p className="text-body text-muted">{item.availability}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 lg:flex-col lg:items-end">
              <span className="font-semibold text-lead tabular-nums">{price(item)}</span>
              {item.button && <Action link={item.button} />}
            </div>
          </li>
        ))}
      </ul>
    </Band>
  );
}

function Gallery({ section }: Props<"gallery">) {
  return (
    <section
      id="gallery"
      className="flex flex-col gap-10 overflow-hidden py-[clamp(4rem,8vw,7.5rem)]"
    >
      <div className={`${edge} flex flex-col gap-4`}>
        <h2 className="font-semibold text-title">{section.title}</h2>
        {section.text && <p className="max-w-[46ch] text-body">{section.text}</p>}
      </div>
      {/* Uma faixa de fotos na mesma altura, que se arrasta com o dedo ou com as setas. */}
      {/* biome-ignore-start lint/a11y/noNoninteractiveTabindex: sem o foco, o teclado não rola a faixa. */}
      <section
        aria-label={`${section.title}: role para o lado`}
        tabIndex={0}
        className="flex snap-x gap-3 overflow-x-auto scroll-px-(--edge) px-(--edge) pb-3"
      >
        {section.images.map((image) => (
          <Picture
            key={image.sources[0]?.url}
            image={image}
            sizes="(min-width: 1024px) 50vw, 85vw"
            className="h-[clamp(15rem,38vw,30rem)] w-auto max-w-[85vw] shrink-0 snap-start"
          />
        ))}
      </section>
      {/* biome-ignore-end lint/a11y/noNoninteractiveTabindex: fim da faixa. */}
    </section>
  );
}

function Testimonials({ section }: Props<"testimonials">) {
  const [first, ...rest] = section.items;
  if (!first) return null;
  const signature = (item: typeof first) => (
    <figcaption className="text-body">
      <span className="font-semibold">{item.author}</span>
      {item.detail && <span className="block text-muted">{item.detail}</span>}
    </figcaption>
  );
  return (
    <Band id="testimonials" title={section.title} field="bg-paper">
      <div className="flex flex-col gap-14">
        <figure className="flex flex-col gap-6">
          <blockquote
            className={
              first.text.length > 180
                ? "max-w-[56ch] text-lead"
                : "max-w-[30ch] text-title leading-[1.15]"
            }
          >
            {first.text}
          </blockquote>
          {signature(first)}
        </figure>
        {rest.length > 0 && (
          <ul className="gap-x-12 sm:columns-2">
            {rest.map((item) => (
              <li key={`${item.author}${item.text}`} className="mb-10 break-inside-avoid">
                <figure className="flex flex-col gap-3">
                  <blockquote className="text-body">{item.text}</blockquote>
                  {signature(item)}
                </figure>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Band>
  );
}

function Faq({ section }: Props<"faq">) {
  return (
    <Band id="faq" title={section.title}>
      <ul className={section.items.length > 3 ? "gap-x-12 md:columns-2" : ""}>
        {section.items.map((item) => (
          <li key={item.question} className="mb-8 break-inside-avoid">
            <h3 className="mb-1.5 font-semibold text-body">{item.question}</h3>
            <div className="prose text-body">
              <Markdown text={item.answer} />
            </div>
          </li>
        ))}
      </ul>
    </Band>
  );
}

function Location({ section }: Props<"location">) {
  const [street, ...area] = section.address;
  return (
    <section
      id="location"
      className={`scroll-mt-3 ${edge} grid gap-x-12 gap-y-12 py-[clamp(4rem,8vw,7.5rem)] lg:grid-cols-2`}
    >
      <div className="flex flex-col items-start gap-6">
        <h2 className="font-semibold text-title">{section.title}</h2>
        {section.text && <p className="max-w-[46ch] text-body">{section.text}</p>}
        {street && (
          <address className="text-lead not-italic">
            <span className="block font-semibold">{street}</span>
            {area.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </address>
        )}
        {section.map_url && <Action link={{ label: "Ver no mapa", href: section.map_url }} />}
      </div>
      {section.hours.length > 0 && (
        <dl className="grid content-start gap-y-5 self-start rounded-(--radius) bg-tint p-[clamp(1.25rem,3vw,2.5rem)]">
          {section.hours.map((group) => (
            <div
              key={group.weekdays.join()}
              className="flex flex-wrap items-baseline justify-between gap-x-8"
            >
              <dt className="font-semibold text-body">{daysLabel(group.weekdays)}</dt>
              <dd className="text-lead tabular-nums">
                {group.ranges.length === 0
                  ? "Fechado"
                  : group.ranges.map((range) => (
                      <span key={range.open_minute} className="block text-right max-sm:text-left">
                        {spanLabel(range.open_minute, range.close_minute)}
                      </span>
                    ))}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

const channelNames = { whatsapp: "WhatsApp", phone: "Telefone", email: "E-mail" };

function Contact({ section }: Props<"contact">) {
  const direct = section.channels.filter((channel) => channel.kind !== "social");
  const social = section.channels.filter((channel) => channel.kind === "social");
  return (
    <Band
      id="contact"
      title={section.title}
      text={section.text}
      field="bg-secondary text-on-secondary"
    >
      <div className="flex flex-col gap-8">
        {direct.map((channel) => (
          <a
            key={channel.href}
            href={channel.href}
            className="group flex w-fit max-w-full flex-col gap-1"
          >
            <span className="text-body">
              {channel.kind !== "social" && channelNames[channel.kind]}
            </span>
            <span
              className={`font-semibold underline decoration-2 decoration-transparent underline-offset-8 transition-colors group-hover:decoration-current ${
                channel.kind === "email" ? "text-lead" : "text-title"
              }`}
            >
              {channel.label}
            </span>
          </a>
        ))}
        {social.length > 0 && (
          <ul className="flex flex-wrap gap-x-8 gap-y-3">
            {social.map((channel) => (
              <li key={channel.href}>
                <a
                  href={channel.href}
                  rel="noopener"
                  className="inline-flex min-h-11 items-center text-lead underline underline-offset-4"
                >
                  {channel.label}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Band>
  );
}

/** Um componente por tipo e variante. Uma variante nova entra aqui, nunca uma cópia por arena. */
export const registry: {
  [T in SectionType]: { default: (props: Props<T>) => React.ReactNode } & Record<
    string,
    ((props: Props<T>) => React.ReactNode) | undefined
  >;
} = {
  hero: { default: Hero },
  about: { default: About },
  modalities: { default: Modalities },
  courts: { default: Courts },
  pricing: { default: Pricing },
  facilities: { default: Facilities },
  services: { default: Services },
  gallery: { default: Gallery },
  testimonials: { default: Testimonials },
  faq: { default: Faq },
  location: { default: Location },
  contact: { default: Contact },
};
