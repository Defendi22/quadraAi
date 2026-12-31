import type { LandingImage } from "@quadraai/landing";
import type { MetaDescriptor } from "react-router";
import type { Site } from "./site.server";

type Page = NonNullable<Site["page"]>;

const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

const largest = (image: LandingImage | null) => image?.sources.at(-1);

/** A foto de quem compartilha o link: a escolhida pela arena ou, na falta, a do topo. */
function socialImage(page: Page): LandingImage | null {
  if (page.seo.image) return page.seo.image;
  const hero = page.sections.find((section) => section.type === "hero");
  return hero?.type === "hero" ? hero.image : null;
}

/** Dados estruturados (schema.org). Campos vazios ficam de fora. */
export function businessData(page: Page, url: string) {
  const { business } = page;
  const address = business.street && {
    "@type": "PostalAddress",
    streetAddress: business.street,
    addressLocality: business.city ?? undefined,
    addressRegion: business.state ?? undefined,
    postalCode: business.postal_code ?? undefined,
    addressCountry: "BR",
  };
  const geo = business.latitude !== null &&
    business.longitude !== null && {
      "@type": "GeoCoordinates",
      latitude: business.latitude,
      longitude: business.longitude,
    };
  const hours = business.hours.flatMap((group) =>
    group.ranges.map((range) => ({
      "@type": "OpeningHoursSpecification",
      dayOfWeek: group.weekdays.map((day) => names[day]),
      opens: clock(range.open_minute),
      // Fechar antes de abrir quer dizer "na madrugada seguinte". O dia inteiro termina às 23:59.
      closes:
        range.open_minute === 0 && range.close_minute === 1440
          ? "23:59"
          : clock(range.close_minute),
    })),
  );
  return {
    "@context": "https://schema.org",
    "@type": "SportsActivityLocation",
    name: page.name,
    description: page.seo.description,
    url,
    image: largest(socialImage(page))?.url,
    logo: largest(page.theme.logo)?.url,
    telephone: business.phone ?? undefined,
    address: address || undefined,
    geo: geo || undefined,
    openingHoursSpecification: hours.length > 0 ? hours : undefined,
    sameAs: business.links.length > 0 ? business.links : undefined,
  };
}

const icons = (page: Site["page"]): MetaDescriptor[] =>
  (page?.theme.favicon?.sources ?? []).map(({ url: href, width }) => ({
    tagName: "link" as const,
    rel: width === 180 ? "apple-touch-icon" : "icon",
    sizes: `${width}x${width}`,
    href,
  }));

/** Telas de uma pessoa só, como a da reserva: fora dos buscadores. */
export const privateMeta = (site: Site, title: string): MetaDescriptor[] => [
  { title: `${title} | ${site.name}` },
  { name: "robots", content: "noindex" },
  ...icons(site.page),
];

/** A tela de escolher horário, que os buscadores mostram sem nenhuma escolha feita. */
export function bookingMeta(site: Site): MetaDescriptor[] {
  const url = `${site.canonical_url}/reservar`;
  const title = `Reservar quadra | ${site.name}`;
  const description = `Veja os horários livres da ${site.name} e reserve a sua quadra.`;
  return [
    { title },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:type", content: "website" },
    { property: "og:locale", content: "pt_BR" },
    { property: "og:site_name", content: site.name },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    ...icons(site.page),
  ];
}

/** Título, buscadores e prévia de link. */
export function siteMeta(site: Site): MetaDescriptor[] {
  const url = `${site.canonical_url}/`;
  const { page } = site;
  if (!page) return [{ title: site.name }, { name: "robots", content: "noindex" }];
  const { title, description } = page.seo;
  const image = socialImage(page);
  const picture = largest(image);
  return [
    { title },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:type", content: "website" },
    { property: "og:locale", content: "pt_BR" },
    { property: "og:site_name", content: page.name },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    ...(image && picture
      ? [
          { property: "og:image", content: picture.url },
          { property: "og:image:width", content: String(image.width) },
          { property: "og:image:height", content: String(image.height) },
          { property: "og:image:alt", content: image.alt },
        ]
      : []),
    { name: "twitter:card", content: image ? "summary_large_image" : "summary" },
    ...icons(page),
    { "script:ld+json": businessData(page, url) },
  ];
}
