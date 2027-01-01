import { describe, expect, it } from "vitest";
import type { SectionType } from "@/api/landing";
import { contentOf, fieldOf, schema, showsError, valuesOf } from "./content";

const roundTrip = (type: SectionType, content: Record<string, unknown>) =>
  contentOf(type, schema.parse(valuesOf({ type, content })));

describe("conteúdo das seções", () => {
  it.each<[SectionType, Record<string, unknown>]>([
    [
      "hero",
      {
        title: "Jogue hoje",
        subtitle: "Areia coberta",
        image_id: "m1",
        primary_button: { action: "section", label: "Ver preços", section: "pricing" },
        secondary_button: { action: "link", label: "Blog", url: "https://example.com" },
      },
    ],
    ["about", { title: "Quem somos", body: "Desde 2010.", image_ids: ["m1", "m2"] }],
    ["pricing", { title: "Preços", text: "Por hora", note: "Mensalistas pagam menos" }],
    ["gallery", { text: "O dia a dia", image_ids: ["m1"] }],
    ["testimonials", { items: [{ author: "Bia", detail: "Joga às quintas", text: "Muito bom" }] }],
    ["faq", { items: [{ question: "Tem estacionamento?", answer: "Sim, grátis." }] }],
    ["location", { title: "Como chegar", show_map: false }],
  ])("abre e salva %s sem perder nada", (type, content) => {
    expect(roundTrip(type, content)).toEqual(content);
  });

  it("não grava o que ficou em branco", () => {
    expect(roundTrip("hero", {})).toEqual({});
    expect(roundTrip("courts", { title: "" })).toEqual({});
  });

  it("não leva para um tipo os campos de outro", () => {
    const values = valuesOf({ type: "contact", content: { title: "Fale conosco" } });
    values.note = "sobra";
    expect(contentOf("contact", values)).toEqual({ title: "Fale conosco" });
  });

  it("cobra o texto do botão e um endereço seguro", () => {
    const values = valuesOf({ type: "hero", content: {} });
    values.primary_button = { action: "link", label: "", section: "courts", url: "http://a.com" };
    const paths = schema.safeParse(values).error?.issues.map((issue) => issue.path.join("."));
    expect(paths).toEqual(["primary_button.label", "primary_button.url"]);
  });

  it("leva o erro da API ao campo da tela", () => {
    expect(fieldOf("faq", "content.items.0.answer")).toBe("questions.0.answer");
    expect(fieldOf("testimonials", "content.items.2.text")).toBe("testimonials.2.text");
    expect(fieldOf("hero", "content.primary_button.link.url")).toBe("primary_button.url");
    expect(showsError("primary_button.url")).toBe(true);
    // Sem campo próprio, a mensagem aparece no pé do formulário.
    expect(showsError(fieldOf("faq", "content.items"))).toBe(false);
  });
});
