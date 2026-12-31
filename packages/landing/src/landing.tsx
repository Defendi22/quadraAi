import type { ReactNode } from "react";
import { CourtField, edge, Picture } from "./parts";
import { registry } from "./sections";
import { themeStyle } from "./theme";
import type { LandingPage, Section, SectionType } from "./types";

/** O que a pessoa mais procura, com nomes curtos. */
const menu: Partial<Record<SectionType, string>> = {
  courts: "Quadras",
  pricing: "Preços",
  services: "Serviços",
  location: "Endereço",
  contact: "Contato",
};
/** Seções que cabem na coluna de leitura, ao lado da foto do topo. */
const readable = new Set<SectionType>(["about", "modalities", "facilities"]);

function render(section: Section, booking: string | null, column = false): ReactNode {
  const options = registry[section.type];
  const Component = (options[section.variant] ?? options.default) as (props: {
    section: Section;
    booking: string | null;
    column: boolean;
  }) => ReactNode;
  return <Component key={section.id} section={section} booking={booking} column={column} />;
}

/** Junta o topo com as seções de leitura que vêm logo depois dele. */
function chapters(sections: Section[]): Section[][] {
  const found: Section[][] = [];
  for (const section of sections) {
    const last = found.at(-1);
    if (last?.[0]?.type === "hero" && readable.has(section.type)) last.push(section);
    else found.push([section]);
  }
  return found;
}

function Header({ page, titled }: { page: LandingPage; titled: boolean }) {
  const { logo } = page.theme;
  const links = page.sections.filter((section) => menu[section.type]);
  const hero = page.sections.find((section) => section.type === "hero");
  // Sem logotipo e com o nome logo abaixo, em letras grandes, repetir o nome não ajuda.
  const repeated = !logo && hero?.title === page.name && page.sections[0] === hero;
  const Name = titled ? "h1" : "p";
  return (
    <header className={`${edge} flex flex-wrap items-center gap-x-8 gap-y-2 pt-6`}>
      {!repeated && (
        <Name className="mr-auto font-semibold text-lead">
          {logo ? (
            <img
              src={logo.sources.at(-1)?.url}
              width={logo.width}
              height={logo.height}
              alt={page.name}
              className="h-14 w-auto max-w-48 object-contain object-left"
            />
          ) : (
            page.name
          )}
        </Name>
      )}
      {links.length > 0 && (
        <nav aria-label="Nesta página">
          <ul className="-mx-2 flex flex-wrap">
            {links.map((section) => (
              // No celular cabem quatro em uma linha.
              <li key={section.id} className={section.type === "services" ? "max-sm:hidden" : ""}>
                <a
                  href={`#${section.type}`}
                  className="flex min-h-11 items-center px-2 text-small underline-offset-4 hover:underline"
                >
                  {menu[section.type]}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}

/** A página pública de uma arena. Não usa JavaScript: serve ao SSR e à prévia do painel. */
export function Landing({ page }: { page: LandingPage }) {
  const [opening, ...others] = chapters(page.sections);
  const split = opening?.[0]?.type === "hero";
  const header = (
    <Header page={page} titled={!page.sections.some((section) => section.type === "hero")} />
  );
  return (
    <div
      className="landing flex min-h-svh flex-col gap-3 bg-white p-3 font-sans text-body text-ink"
      style={themeStyle(page.theme)}
    >
      {!split && header}
      <main className="flex flex-1 flex-col gap-3">
        {[opening ?? [], ...others].map((chapter, index) =>
          chapter[0]?.type === "hero" ? (
            <Opening
              key={chapter[0].id}
              chapter={chapter}
              booking={page.booking_url}
              header={index === 0 && header}
            />
          ) : (
            chapter.map((section) => render(section, page.booking_url))
          ),
        )}
      </main>
      <footer className={`${edge} flex flex-wrap items-center gap-x-8 py-4 text-small`}>
        <p className="mr-auto">{page.name}</p>
        {page.booking_url && (
          <a href={page.booking_url} className={footLink}>
            Reservar
          </a>
        )}
        <a href="/privacidade" className={footLink}>
          Privacidade
        </a>
      </footer>
    </div>
  );
}

const footLink = "inline-flex min-h-11 items-center underline-offset-4 hover:underline";

/** Metade da tela é a foto, que fica parada enquanto a outra metade rola. */
function Opening({
  chapter,
  booking,
  header,
}: {
  chapter: Section[];
  booking: string | null;
  header: ReactNode;
}) {
  const hero = chapter[0];
  const image = hero?.type === "hero" ? hero.image : null;
  const stage = "h-[46svh] w-full lg:sticky lg:top-3 lg:h-[calc(100svh-1.5rem)]";
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <div className="lg:order-2">
        {image ? (
          <Picture
            image={image}
            sizes="(min-width: 1024px) 50vw, 100vw"
            className={stage}
            priority
          />
        ) : (
          <CourtField className={stage} />
        )}
      </div>
      <div className="flex flex-col rounded-(--radius) bg-paper max-lg:relative max-lg:-mt-9 lg:min-h-[calc(100svh-1.5rem)]">
        {header}
        {chapter.map((section) => render(section, booking, true))}
      </div>
    </div>
  );
}
