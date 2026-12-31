import type { Schemas } from "@quadraai/types";

/** A página como a API entrega: textos, imagens e dados já resolvidos. */
export type LandingPage = Schemas["Page"];
export type Section = LandingPage["sections"][number];
export type SectionType = Section["type"];
export type SectionOf<T extends SectionType> = Extract<Section, { type: T }>;
export type LandingImage = Schemas["Image"];
export type LandingLink = Schemas["Link"];
