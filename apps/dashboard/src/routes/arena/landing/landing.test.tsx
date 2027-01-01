import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Draft, LandingSection, SectionType } from "@/api/landing";
import { queryClient } from "@/api/queries";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const section = (type: SectionType, extra: Partial<LandingSection> = {}): LandingSection => ({
  id: type,
  type,
  variant: "default",
  variants: ["default"],
  enabled: true,
  position: 0,
  version: 1,
  content: {},
  default_title: `Título de ${type}`,
  ...extra,
});
const branding = {
  primary_color: "#1f6f4a",
  secondary_color: "#d9f26b",
  font_key: "archivo",
  template_key: "classic",
  logo_media_id: null,
  favicon_media_id: null,
  version: 4,
};
const page = {
  name: "Arena Alpha",
  booking_url: null,
  theme: {
    primary_color: "#1f6f4a",
    primary_text_color: "#ffffff",
    secondary_color: "#d9f26b",
    secondary_text_color: "#000000",
    font_key: "archivo",
    logo: null,
    favicon_url: null,
  },
  seo: { title: "Arena Alpha em Santos", description: "Beach tennis em Santos.", image: null },
  sections: [],
};
const preview = (extra: object = {}) => ({ page, hidden: [], color_warnings: [], ...extra });

const arena = (extra: Handlers, permissions = ["landing.manage"]): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () => json(200, context(alpha, "Gerente", permissions)),
  [`POST ${api}/landing/preview`]: () => json(200, preview()),
  ...extra,
});
const at = (path = "") => `/t/arenaalpha/pagina${path}`;

beforeEach(() => queryClient.clear());

test("seções: mostra o que falta, liga e desliga, e muda de lugar", async () => {
  let items = [section("hero"), section("courts"), section("faq", { enabled: false })];
  const sent: unknown[] = [];
  await open(
    at(),
    arena(
      {
        [`GET ${api}/landing/sections`]: () => json(200, { items }),
        [`POST ${api}/landing/preview`]: () =>
          json(200, preview({ hidden: [{ id: "courts", reason: "empty" }] })),
        [`PATCH ${api}/landing/sections/faq`]: (body) => {
          sent.push(body);
          items = items.map((item) =>
            item.id === "faq" ? { ...item, enabled: true, version: 2 } : item,
          );
          return json(200, items[2]);
        },
        [`PUT ${api}/landing/sections/order`]: (body) => {
          sent.push(body);
          const { ids } = body as { ids: string[] };
          items = ids.flatMap((id) => items.filter((item) => item.id === id));
          return json(200, items);
        },
      },
      ["landing.manage", "courts.manage"],
    ),
  );
  expect(await screen.findByText("Falta uma quadra ativa")).toBeTruthy();
  expect(screen.getByText("Desligada")).toBeTruthy();
  await userEvent.click(screen.getByRole("switch", { name: "Mostrar Perguntas frequentes" }));
  await waitFor(() => expect(screen.queryByText("Desligada")).toBeNull());
  expect(sent).toEqual([{ version: 1, enabled: true }]);

  await userEvent.click(screen.getByRole("button", { name: "Ordem de Quadras" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Mover para cima" }));
  await waitFor(() => expect(sent[1]).toEqual({ ids: ["courts", "hero", "faq"] }));

  // Os dados de uma seção ficam em outra tela, e o atalho só aparece para quem pode abrir.
  await userEvent.click(screen.getByRole("button", { name: "Quadras" }));
  const link = await screen.findByRole("link", { name: "Abrir quadras" });
  expect(link.getAttribute("href")).toBe("/t/arenaalpha/quadras");
  expect(screen.getByText(/Falta uma quadra ativa para a seção aparecer/)).toBeTruthy();
});

test("perguntas: a prévia acompanha, e o erro da API vai ao campo certo", async () => {
  const drafts: Draft[] = [];
  const saves: unknown[] = [];
  const faq = section("faq", { enabled: false, version: 7 });
  await open(
    at("/secao/perguntas"),
    arena({
      [`GET ${api}/landing/sections`]: () => json(200, { items: [faq] }),
      [`POST ${api}/landing/preview`]: (body) => {
        drafts.push(body as Draft);
        return json(200, preview());
      },
      [`PATCH ${api}/landing/sections/faq`]: (body) => {
        saves.push(body);
        if (saves.length > 1) {
          const { content } = body as { content: Record<string, unknown> };
          return json(200, { ...faq, content, version: 8 });
        }
        return json(422, {
          code: "validation_error",
          detail: "Confira os campos.",
          fields: { "content.items.0.answer": "Tire o endereço." },
        });
      },
    }),
  );
  expect(await screen.findByText(/Esta seção está desligada/)).toBeTruthy();
  expect(screen.getByLabelText("Título").getAttribute("placeholder")).toBe("Título de faq");
  await userEvent.click(screen.getByRole("button", { name: "Adicionar pergunta" }));
  await userEvent.type(screen.getByLabelText("Pergunta"), "Tem vestiário?");
  await userEvent.type(screen.getByLabelText("Resposta"), "Sim, dois.");
  const content = { items: [{ question: "Tem vestiário?", answer: "Sim, dois." }] };
  // Mesmo desligada, a seção aparece na prévia de quem a edita.
  await waitFor(() =>
    expect(drafts.at(-1)).toEqual({ section: { id: "faq", enabled: true, content } }),
  );

  await userEvent.click(screen.getByRole("button", { name: "Salvar seção" }));
  expect(await screen.findByText("Tire o endereço.")).toBeTruthy();
  expect(screen.getByLabelText("Resposta").getAttribute("aria-invalid")).toBe("true");
  await userEvent.type(screen.getByLabelText("Resposta"), " Com chuveiro.");
  await userEvent.click(screen.getByRole("button", { name: "Salvar seção" }));
  expect(await screen.findByText("Salvo")).toBeTruthy();
  expect(saves).toHaveLength(2);
  expect(saves[0]).toEqual({ version: 7, content });

  await userEvent.click(screen.getByRole("button", { name: "Pergunta 1: remover" }));
  expect(screen.queryByLabelText("Resposta")).toBeNull();
  expect(document.activeElement?.textContent).toBe("Adicionar pergunta");
});

test("topo: o texto do botão acompanha a ação, e um endereço ruim não sai da tela", async () => {
  await open(
    at("/secao/topo"),
    arena({ [`GET ${api}/landing/sections`]: () => json(200, { items: [section("hero")] }) }),
  );
  const group = await screen.findByRole("group", { name: "Segundo botão" });
  const inside = within(group);
  // Sem o módulo de reservas, o botão não levaria a lugar nenhum.
  expect(inside.queryByRole("option", { name: "Abrir a reserva" })).toBeNull();
  await userEvent.selectOptions(inside.getByLabelText("O que ele faz"), "whatsapp");
  const label = () => inside.getByLabelText<HTMLInputElement>("Texto do botão");
  expect(label().value).toBe("Chamar no WhatsApp");
  await userEvent.selectOptions(inside.getByLabelText("O que ele faz"), "link");
  expect(label().value).toBe("Saiba mais");
  await userEvent.clear(label());
  await userEvent.type(label(), "Nosso blog");
  await userEvent.selectOptions(inside.getByLabelText("O que ele faz"), "section");
  expect(label().value).toBe("Nosso blog");
  await userEvent.selectOptions(inside.getByLabelText("O que ele faz"), "link");
  await userEvent.type(inside.getByLabelText("Endereço"), "http://exemplo.com");
  await userEvent.click(screen.getByRole("button", { name: "Salvar seção" }));
  expect(await inside.findByText(/começando com https/)).toBeTruthy();
});

test("identidade: avisa da cor ruim e salva com a versão", async () => {
  let saved: unknown;
  await open(
    at("/identidade"),
    arena({
      [`GET ${api}/branding`]: () => json(200, branding),
      [`POST ${api}/landing/preview`]: (body) =>
        json(
          200,
          preview(
            (body as Draft).branding?.primary_color === "#eeeeee"
              ? { color_warnings: ["As duas cores são parecidas."] }
              : {},
          ),
        ),
      [`PUT ${api}/branding`]: (body) => {
        saved = body;
        return json(200, { ...(body as object), version: 5 });
      },
    }),
  );
  const color = await screen.findByLabelText("Cor principal");
  await userEvent.clear(color);
  await userEvent.type(color, "#eeeeee");
  expect(await screen.findByText("As duas cores são parecidas.")).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText("Letra"), "barlow");
  await userEvent.click(screen.getByRole("button", { name: "Salvar identidade" }));
  await waitFor(() =>
    expect(saved).toEqual({ ...branding, primary_color: "#eeeeee", font_key: "barlow" }),
  );
});

test("busca: em branco usa o texto automático, e apagar grava vazio", async () => {
  let saved: unknown;
  const seo = { seo_title: null, seo_description: null, seo_image_id: null, version: 2 };
  await open(
    at("/busca"),
    arena({
      [`GET ${api}/landing/seo`]: () => json(200, seo),
      [`PUT ${api}/landing/seo`]: (body) => {
        saved = body;
        return json(200, { ...(body as object), version: 3 });
      },
    }),
  );
  const title = await screen.findByLabelText("Título");
  await waitFor(() => expect(title.getAttribute("placeholder")).toBe("Arena Alpha em Santos"));
  await userEvent.type(title, "Quadras em Santos");
  expect(screen.getByText("17 de 70 caracteres.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Salvar busca" }));
  await waitFor(() => expect(saved).toEqual({ ...seo, seo_title: "Quadras em Santos" }));
});

test("quem não cuida da página não vê o menu nem abre a tela", async () => {
  await open(at(), arena({}, ["courts.manage"]));
  await screen.findByRole("navigation");
  expect(screen.queryByRole("link", { name: "Página pública" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Página pública" })).toBeNull();
});

test("publicar avisa o que falta, mostra a recusa e depois permite tirar do ar", async () => {
  let published: string | null = null;
  let refuse = true;
  await open(
    at(),
    arena({
      [`GET ${api}/context`]: () =>
        json(200, {
          ...context(alpha, "Gerente", ["landing.manage"]),
          published_at: published,
        }),
      [`GET ${api}/setup`]: () =>
        json(200, [
          { key: "contact", done: false },
          { key: "hours", done: true },
          { key: "branding", done: false },
          { key: "publish", done: false },
        ]),
      [`GET ${api}/landing/sections`]: () => json(200, { items: [section("hero")] }),
      [`POST ${api}/landing/publish`]: () => {
        if (refuse) return json(422, { code: "page_not_ready", detail: "Preencha a cidade." });
        published = "2027-01-04T12:00:00Z";
        return json(200, { published_at: published });
      },
      [`POST ${api}/landing/unpublish`]: () => {
        published = null;
        return json(200, { published_at: null });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Publicar página" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(await within(dialog).findByText(/Contato e cidade e Cores e logotipo/)).toBeTruthy();
  await userEvent.click(within(dialog).getByRole("button", { name: "Publicar" }));
  expect(await within(dialog).findByText("Preencha a cidade.")).toBeTruthy();
  refuse = false;
  await userEvent.click(within(dialog).getByRole("button", { name: "Publicar" }));

  expect(await screen.findByText(/Ela está no ar/)).toBeTruthy();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  const link = screen.getByRole("link", { name: "Abrir a página" });
  expect(link.getAttribute("href")).toBe("http://arenaalpha.localhost:8080");
  await userEvent.click(screen.getByRole("button", { name: "Tirar do ar" }));
  await userEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Tirar do ar" }),
  );
  expect(await screen.findByRole("button", { name: "Publicar página" })).toBeTruthy();
});

test("arena suspensa vê a situação da página, sem poder mudar", async () => {
  const suspended = { ...alpha, status: "suspended" };
  await open(
    at(),
    arena({
      "GET /api/v1/me": () => json(200, { ...person, tenants: [suspended] }),
      [`GET ${api}/context`]: () => json(200, context(suspended, "Gerente", ["landing.manage"])),
      [`GET ${api}/landing/sections`]: () => json(200, { items: [section("hero")] }),
    }),
  );
  expect(await screen.findByText(/ainda não está no ar/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Publicar página" })).toBeNull();
});
