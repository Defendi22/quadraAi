import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { daysLabel, money, spanLabel } from "./format";
import { Landing } from "./landing";
import { Markdown } from "./markdown";
import type { LandingPage, Section } from "./types";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

test("markdown restrito: parágrafos, listas, negrito, itálico e links", () => {
  expect(html("Oi **você** e *eu*\nna linha\n\n- um\n- dois\n\n1. a")).toBe(
    "<p>Oi <strong>você</strong> e <em>eu</em><br/>na linha</p><ul><li>um</li><li>dois</li></ul><ol><li>a</li></ol>",
  );
  expect(html("Veja o [mapa](https://site.com/a) aqui")).toBe(
    '<p>Veja o <a href="https://site.com/a" rel="noopener">mapa</a> aqui</p>',
  );
});

test("nada que a arena escreve vira HTML ou link perigoso", () => {
  expect(html("<img src=x onerror=alert(1)>")).toBe("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
  expect(html("[clique](javascript:alert(1))")).not.toContain("<a");
  expect(html("![foto](https://site.com/a.png)")).not.toContain("<img");
  expect(html("2 * 3 * 4 e nome_do_arquivo_aqui")).toBe("<p>2 * 3 * 4 e nome_do_arquivo_aqui</p>");
});

test("dias, horas e valores como se leem no Brasil", () => {
  expect(daysLabel([0, 1, 2, 3, 4, 5, 6])).toBe("Todos os dias");
  expect(daysLabel([1, 2, 3, 4, 5])).toBe("Segunda a sexta");
  expect(daysLabel([6, 0])).toBe("Sábado e domingo");
  expect(daysLabel([1, 3])).toBe("Segunda e quarta");
  expect(spanLabel(1080, 1440)).toBe("18:00 às 00:00");
  expect(spanLabel(840, 1500)).toBe("14:00 às 01:00");
  const plain = (cents: number) => money(cents).replace(/\s/g, " ");
  expect([plain(9000), plain(9250)]).toEqual(["R$ 90", "R$ 92,50"]);
});

const image = { alt: "Quadra central", width: 960, height: 640, sources: [] };
const hero: Section = {
  id: "1",
  type: "hero",
  variant: "default",
  title: "Arena Sol",
  subtitle: null,
  image: null,
  buttons: [{ label: "Ver quadras", href: "#courts" }],
};
const about: Section = {
  id: "2",
  type: "about",
  variant: "default",
  title: "Sobre a arena",
  body: "Oi",
  images: [],
};
const faq: Section = {
  id: "3",
  type: "faq",
  variant: "default",
  title: "Dúvidas",
  items: [{ question: "Tem vestiário?", answer: "Sim." }],
};
const page = (sections: Section[], logo: LandingPage["theme"]["logo"] = null): LandingPage => ({
  name: "Arena Sol",
  booking_url: null,
  theme: {
    primary_color: "#1f6f4a",
    primary_text_color: "#ffffff",
    secondary_color: "#d9f26b",
    secondary_text_color: "#000000",
    font_key: "source-serif",
    logo,
    favicon: null,
  },
  seo: { title: "", description: "", image: null },
  business: {
    street: null,
    city: null,
    state: null,
    postal_code: null,
    latitude: null,
    longitude: null,
    phone: null,
    hours: [],
    links: [],
  },
  sections,
});
const draw = (sections: Section[], logo?: LandingPage["theme"]["logo"]) =>
  renderToStaticMarkup(<Landing page={page(sections, logo)} />);

test("as seções saem na ordem da arena, com um só título principal", () => {
  const found = draw([hero, faq, about]);
  expect(found.match(/<h1/g)).toHaveLength(1);
  const order = ['id="hero"', 'id="faq"', 'id="about"'].map((id) => found.indexOf(id));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order).not.toContain(-1);
  expect(found).toContain("--primary:#1f6f4a");
  // Sem o topo, o título principal é o nome da arena.
  expect(draw([faq])).toMatch(/<h1[^>]*>Arena Sol<\/h1>/);
  expect(draw([])).toMatch(/<h1[^>]*>Arena Sol<\/h1>/);
});

test("o logotipo traz o nome da arena para quem não vê a imagem", () => {
  expect(draw([hero], image)).toContain('alt="Arena Sol"');
});

test("uma variante desconhecida usa o desenho padrão", () => {
  expect(draw([{ ...faq, variant: "antiga" }])).toContain("Tem vestiário?");
});

test("os caminhos para reservar só aparecem quando a arena recebe reservas", () => {
  const pricing: Section = {
    id: "4",
    type: "pricing",
    variant: "default",
    title: "Preços",
    text: null,
    note: null,
    tables: [],
  };
  expect(draw([hero, pricing])).not.toContain("/reservar");
  const open = renderToStaticMarkup(
    <Landing page={{ ...page([hero, pricing]), booking_url: "/reservar" }} />,
  );
  expect(open.match(/href="\/reservar"/g)).toHaveLength(2);
  expect(open).toContain("Ver horários livres");
});
