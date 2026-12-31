import { expect, test } from "vitest";
import { businessData, siteMeta } from "./head";
import type { Site } from "./site.server";

type Page = NonNullable<Site["page"]>;
const photo = {
  alt: "Quadra à noite",
  width: 1600,
  height: 900,
  sources: [
    { url: "https://m/480.webp", width: 480 },
    { url: "https://m/1600.webp", width: 1600 },
  ],
};
const empty: Page["business"] = {
  street: null,
  city: null,
  state: null,
  postal_code: null,
  latitude: null,
  longitude: null,
  phone: null,
  hours: [],
  links: [],
};
const page: Page = {
  name: "Arena Sol",
  booking_url: null,
  theme: {
    primary_color: "#1f6f4a",
    primary_text_color: "#ffffff",
    secondary_color: "#d9f26b",
    secondary_text_color: "#000000",
    font_key: "archivo",
    logo: null,
    favicon: null,
  },
  seo: { title: "Arena Sol: Padel em Campinas", description: "Venha jogar.", image: null },
  business: empty,
  sections: [
    {
      id: "1",
      type: "hero",
      variant: "default",
      title: "Arena Sol",
      subtitle: null,
      image: photo,
      buttons: [],
    },
  ],
};
const site: Site = {
  name: "Arena Sol",
  slug: "arenasol",
  is_published: true,
  canonical_url: "https://www.arenasol.com.br",
  is_canonical_host: true,
  page,
};

test("a página no ar tem título, endereço principal e prévia de link", () => {
  const meta = siteMeta(site);
  expect(meta).toContainEqual({ title: "Arena Sol: Padel em Campinas" });
  expect(meta).toContainEqual({
    tagName: "link",
    rel: "canonical",
    href: "https://www.arenasol.com.br/",
  });
  // Sem imagem de busca, vale a foto do topo, na maior largura.
  expect(meta).toContainEqual({ property: "og:image", content: "https://m/1600.webp" });
  expect(JSON.stringify(meta)).not.toContain("noindex");
});

test("antes da publicação, só o nome e o noindex", () => {
  expect(siteMeta({ ...site, page: null, is_published: false })).toEqual([
    { title: "Arena Sol" },
    { name: "robots", content: "noindex" },
  ]);
});

test("dados estruturados usam só o que existe", () => {
  const bare = JSON.parse(JSON.stringify(businessData(page, "https://a/")));
  expect(Object.keys(bare).sort()).toEqual(
    ["@context", "@type", "description", "image", "name", "url"].sort(),
  );
  const full = businessData(
    {
      ...page,
      business: {
        ...empty,
        street: "Rua das Quadras, 100",
        city: "Campinas",
        latitude: 0,
        longitude: -47.1,
        hours: [
          { weekdays: [6], ranges: [{ open_minute: 840, close_minute: 1500 }] },
          { weekdays: [0], ranges: [{ open_minute: 0, close_minute: 1440 }] },
          { weekdays: [1], ranges: [] },
        ],
      },
    },
    "https://a/",
  );
  expect(full.address).toMatchObject({ addressLocality: "Campinas", addressCountry: "BR" });
  // Zero é uma coordenada válida.
  expect(full.geo).toMatchObject({ latitude: 0, longitude: -47.1 });
  expect(full.openingHoursSpecification).toEqual([
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Saturday"],
      opens: "14:00",
      closes: "01:00",
    },
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Sunday"],
      opens: "00:00",
      closes: "23:59",
    },
  ]);
});
