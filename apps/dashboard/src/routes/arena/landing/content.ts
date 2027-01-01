import { z } from "zod";
import type { LandingSection, SectionType } from "@/api/landing";
import { sectionTypes } from "./info";

/** O formulário das seções. Cada tipo usa parte dos campos, e a API confere pelo tipo. */
const text = (max: number) => z.string().trim().max(max, `Use até ${max} caracteres.`);

const actions = ["", "book", "whatsapp", "section", "link"] as const;
const button = z
  .object({
    action: z.enum(actions),
    label: text(30),
    section: z.string(),
    url: text(300),
  })
  .superRefine((value, context) => {
    if (!value.action) return;
    if (!value.label) {
      context.addIssue({ code: "custom", path: ["label"], message: "Escreva o texto do botão." });
    }
    if (value.action === "link" && !/^https:\/\/\S+\.\S+$/.test(value.url)) {
      const message = "Use um endereço completo, começando com https://.";
      context.addIssue({ code: "custom", path: ["url"], message });
    }
  });

export const schema = z.object({
  title: text(90),
  text: text(240),
  subtitle: text(240),
  body: text(4000),
  note: text(240),
  show_map: z.boolean(),
  image_ids: z.array(z.string()),
  primary_button: button,
  secondary_button: button,
  testimonials: z.array(
    z.object({
      author: text(60).min(2, "Diga quem falou."),
      detail: text(60),
      text: text(500).min(5, "Escreva o depoimento."),
    }),
  ),
  questions: z.array(
    z.object({
      question: text(160).min(5, "Escreva a pergunta."),
      answer: text(1500).min(1, "Escreva a resposta."),
    }),
  ),
});
export type Values = z.infer<typeof schema>;
export type ButtonValues = Values["primary_button"];
type Field = keyof Values;

const data: Field[] = ["title", "text"];
export const fieldsOf: Record<SectionType, Field[]> = {
  hero: ["title", "subtitle", "image_ids", "primary_button", "secondary_button"],
  about: ["title", "body", "image_ids"],
  modalities: data,
  courts: data,
  pricing: [...data, "note"],
  facilities: data,
  services: data,
  gallery: [...data, "image_ids"],
  testimonials: ["title", "testimonials"],
  faq: ["title", "questions"],
  location: [...data, "show_map"],
  contact: data,
};
export const maxImages: Partial<Record<SectionType, number>> = { hero: 1, about: 6, gallery: 30 };

type Content = Record<string, unknown>;
const string = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) => (Array.isArray(value) ? value.map(string) : []);
const items = (value: unknown) => (Array.isArray(value) ? (value as Content[]) : []);

function readButton(value: unknown): ButtonValues {
  const saved = (value ?? {}) as Content;
  return {
    action: actions.find((action) => action === saved.action) ?? "",
    label: string(saved.label),
    section: string(saved.section) || "courts",
    url: string(saved.url),
  };
}

export function valuesOf({ type, content }: Pick<LandingSection, "type" | "content">): Values {
  return {
    title: string(content.title),
    text: string(content.text),
    subtitle: string(content.subtitle),
    body: string(content.body),
    note: string(content.note),
    show_map: content.show_map !== false,
    image_ids: content.image_id ? [string(content.image_id)] : strings(content.image_ids),
    primary_button: readButton(content.primary_button),
    secondary_button: readButton(content.secondary_button),
    testimonials: (type === "testimonials" ? items(content.items) : []).map((item) => ({
      author: string(item.author),
      detail: string(item.detail),
      text: string(item.text),
    })),
    questions: (type === "faq" ? items(content.items) : []).map((item) => ({
      question: string(item.question),
      answer: string(item.answer),
    })),
  };
}

function writeButton({ action, label, section, url }: ButtonValues): Content | undefined {
  if (!action) return undefined;
  const target = action === "section" ? { section } : action === "link" ? { url } : {};
  return { action, label, ...target };
}

/** Só o que a arena preencheu. O resto fica com o texto padrão, que pode melhorar com o tempo. */
export function contentOf(type: SectionType, values: Values): Content {
  const found: Content = {};
  for (const field of fieldsOf[type]) {
    const value = values[field];
    if (field === "image_ids") {
      if (type === "hero") found.image_id = values.image_ids[0];
      else found.image_ids = values.image_ids;
    } else if (field === "primary_button" || field === "secondary_button") {
      found[field] = writeButton(values[field]);
    } else if (field === "testimonials") {
      found.items = values.testimonials.map((item) => ({
        ...item,
        detail: item.detail || undefined,
      }));
    } else if (field === "questions") found.items = values.questions;
    else if (value !== "") found[field] = value;
  }
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined));
}

/** "content.items.0.question", da API, é o campo "questions.0.question" daqui. */
export function fieldOf(type: SectionType, name: string): string {
  const path = name.replace(/^content\./, "");
  if (path.startsWith("items")) {
    return path.replace(/^items/, type === "faq" ? "questions" : "testimonials");
  }
  // O tipo do botão aparece no caminho: "primary_button.link.url".
  return path.replace(/^(\w+_button)\.(book|whatsapp|section|link)\./, "$1.");
}

/** Um erro da lista ou do botão inteiro não tem campo próprio: aparece no pé do formulário. */
export const showsError = (field: string) =>
  /^(title|text|subtitle|body|note|image_ids)$/.test(field) ||
  /^(testimonials|questions)\.\d+\.\w+$/.test(field) ||
  /^\w+_button\.(label|url)$/.test(field);

export const targets = sectionTypes.filter((type) => type !== "hero");
