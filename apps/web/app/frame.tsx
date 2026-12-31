import { CourtField, themeStyle } from "@quadraai/landing";
import type { ReactNode } from "react";
import { neutral } from "./message";
import type { Site } from "./site.server";

/**
 * As telas da reserva: de um lado o painel na cor da arena, com o que já está decidido; do outro,
 * o que falta fazer. No celular, o painel vem primeiro.
 */
export function Frame({
  site,
  title,
  about,
  children,
}: {
  site: Site;
  title: string;
  about?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="landing grid min-h-svh gap-3 bg-white p-3 font-sans text-body text-ink max-lg:grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
      style={themeStyle(site.page?.theme ?? neutral)}
    >
      <header className="flex flex-col gap-6 rounded-(--radius) bg-primary px-(--edge) pt-5 pb-8 text-on-primary lg:sticky lg:top-3 lg:h-[calc(100svh-1.5rem)] lg:pt-6 lg:pb-[clamp(2rem,4vw,3.5rem)]">
        <a
          href="/"
          className="inline-flex min-h-11 items-center self-start font-semibold underline-offset-4 hover:underline"
        >
          {site.name}
        </a>
        <CourtField className="-mr-(--edge) min-h-0 flex-1 max-lg:hidden" />
        <h1 className="font-semibold text-title">{title}</h1>
        {about}
      </header>
      <div className="flex min-w-0 flex-col rounded-(--radius) bg-paper px-(--edge)">
        <main className="flex flex-1 flex-col gap-10 py-[clamp(2rem,4vw,3.5rem)]">{children}</main>
        <footer className="flex flex-wrap gap-x-6 py-4 text-small">
          <a href="/" className={quiet}>
            Voltar para a página
          </a>
          <a href="/privacidade" className={quiet}>
            Privacidade
          </a>
        </footer>
      </div>
    </div>
  );
}

export const quiet = "inline-flex min-h-11 items-center underline underline-offset-4";
export const button =
  "inline-flex min-h-13 cursor-pointer items-center justify-center rounded-(--radius) bg-primary px-6 py-3 text-center font-semibold text-body text-on-primary leading-tight transition-transform duration-150 hover:-translate-y-0.5 active:translate-y-0 motion-reduce:transition-none";

/** Um aviso que precisa ser lido antes do resto. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-(--radius) bg-secondary px-5 py-4 font-semibold text-body text-on-secondary"
    >
      {children}
    </p>
  );
}

/** Pares de nome e valor. */
export function Facts({ items }: { items: [name: string, value: ReactNode][] }) {
  return (
    <dl className="flex flex-col gap-2">
      {items.map(([name, value]) => (
        <div key={name} className="flex flex-wrap items-baseline justify-between gap-x-6">
          <dt>{name}</dt>
          <dd className="font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
