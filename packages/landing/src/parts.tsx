import type { ReactNode } from "react";
import type { LandingImage, LandingLink } from "./types";

export function Picture({
  image,
  sizes,
  className = "",
  priority,
}: {
  image: LandingImage;
  sizes: string;
  className?: string;
  /** Foto do topo: é a primeira coisa que a pessoa vê, então não espera. */
  priority?: boolean;
}) {
  return (
    <img
      src={image.sources.at(-1)?.url}
      srcSet={image.sources.map((source) => `${source.url} ${source.width}w`).join(", ")}
      sizes={sizes}
      width={image.width}
      height={image.height}
      alt={image.alt}
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : undefined}
      className={`rounded-(--radius) bg-tint object-cover ${className}`}
    />
  );
}

/** A quadra vista de cima, nas cores da arena. Ocupa o lugar da foto enquanto ela não existe. */
export function CourtField({ className = "" }: { className?: string }) {
  return (
    <div className={`overflow-hidden rounded-(--radius) bg-primary text-on-primary ${className}`}>
      <svg
        aria-hidden="true"
        viewBox="0 0 400 520"
        preserveAspectRatio="xMidYMid slice"
        className="size-full"
      >
        <g fill="none" stroke="currentColor" strokeWidth="7">
          <path d="M60 -20V440H470" />
          <path d="M60 150H470M250 150V440" />
        </g>
        <circle cx="156" cy="318" r="17" fill="var(--secondary)" />
      </svg>
    </div>
  );
}

export function Action({
  link,
  tone = "primary",
}: {
  link: LandingLink;
  tone?: "primary" | "quiet" | "secondary";
}) {
  const tones = {
    primary: "bg-primary text-on-primary",
    secondary: "bg-secondary text-on-secondary",
    quiet: "bg-tint text-ink",
  };
  return (
    <a
      href={link.href}
      className={`inline-flex min-h-13 items-center justify-center rounded-(--radius) px-6 py-3 text-center font-semibold text-body leading-tight transition-transform duration-150 hover:-translate-y-0.5 active:translate-y-0 motion-reduce:transition-none ${tones[tone]}`}
    >
      {link.label}
    </a>
  );
}

/** Mesma margem de texto na página inteira, dentro ou fora de um campo de cor. */
export const edge = "px-(--edge)";
const rhythm = "py-[clamp(4rem,8vw,7.5rem)]";

export function Heading({ children, text }: { children: ReactNode; text?: string | null }) {
  return (
    <div className="flex flex-col gap-4">
      <h2 className="font-semibold text-title">{children}</h2>
      {text && <p className="max-w-[46ch] text-body">{text}</p>}
    </div>
  );
}

/** Uma seção. Com `column`, é um trecho da coluna de leitura ao lado da foto do topo. */
export function Band({
  id,
  title,
  text,
  column,
  field = "",
  layout = "beside",
  children,
}: {
  id: string;
  title: string;
  text?: string | null;
  column?: boolean;
  /** Classes de cor, quando a seção é um campo cheio. */
  field?: string;
  /** Título ao lado do conteúdo ou acima dele. */
  layout?: "beside" | "above";
  children: ReactNode;
}) {
  if (column) {
    return (
      <section id={id} className={`${edge} flex flex-col gap-8 py-[clamp(3rem,5vw,5rem)]`}>
        <Heading text={text}>{title}</Heading>
        {children}
      </section>
    );
  }
  return (
    <section
      id={id}
      className={`scroll-mt-3 rounded-(--radius) ${edge} ${rhythm} ${field} ${
        layout === "beside"
          ? "grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
          : "flex flex-col gap-10 lg:gap-14"
      }`}
    >
      <Heading text={text}>{title}</Heading>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
