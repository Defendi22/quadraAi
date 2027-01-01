import type { SectionType } from "@/api/landing";

type Info = {
  /** No endereço da tela. */
  slug: string;
  label: string;
  about: string;
  /** Por que a seção ligada ainda não aparece. */
  missing: string;
  /** Tela onde ficam os dados que a seção mostra. */
  source?: { to: string; label: string; permission: string };
};

const settings = {
  to: "/configuracoes",
  label: "Abrir dados da arena",
  permission: "settings.manage",
};

export const sectionInfo: Record<SectionType, Info> = {
  hero: {
    slug: "topo",
    label: "Topo",
    about: "A primeira coisa que o cliente vê: nome, foto e botões.",
    missing: "Falta conteúdo",
  },
  about: {
    slug: "sobre",
    label: "Sobre",
    about: "A história da arena, com até seis fotos.",
    missing: "Falta escrever o texto",
  },
  modalities: {
    slug: "modalidades",
    label: "Modalidades",
    about: "Mostra as modalidades ativas, com foto e descrição.",
    missing: "Falta cadastrar uma modalidade",
    source: { to: "/modalidades", label: "Abrir modalidades", permission: "catalog.manage" },
  },
  courts: {
    slug: "quadras",
    label: "Quadras",
    about: "Mostra as quadras ativas, com fotos e detalhes.",
    missing: "Falta uma quadra ativa",
    source: { to: "/quadras", label: "Abrir quadras", permission: "courts.manage" },
  },
  pricing: {
    slug: "precos",
    label: "Preços",
    about: "Mostra o preço por hora de cada quadra, como na tela de preços.",
    missing: "Falta definir os preços",
    source: { to: "/precos", label: "Abrir preços", permission: "courts.manage" },
  },
  facilities: {
    slug: "estrutura",
    label: "Estrutura",
    about: "Mostra os itens da estrutura marcados para a página pública.",
    missing: "Falta escolher o que mostrar",
    source: { to: "/estrutura", label: "Abrir estrutura", permission: "catalog.manage" },
  },
  services: {
    slug: "servicos",
    label: "Serviços",
    about: "Mostra os serviços ativos, com preço e botão de contato.",
    missing: "Falta um serviço ativo",
    source: { to: "/servicos", label: "Abrir serviços", permission: "catalog.manage" },
  },
  gallery: {
    slug: "fotos",
    label: "Fotos",
    about: "Uma faixa com até 30 fotos.",
    missing: "Falta adicionar fotos",
  },
  testimonials: {
    slug: "depoimentos",
    label: "Depoimentos",
    about: "O que dizem os clientes. Publique só frases reais, com autorização de quem falou.",
    missing: "Falta adicionar um depoimento",
  },
  faq: {
    slug: "perguntas",
    label: "Perguntas frequentes",
    about: "Respostas para o que mais perguntam à sua equipe.",
    missing: "Falta adicionar uma pergunta",
  },
  location: {
    slug: "endereco",
    label: "Endereço e horários",
    about: "Mostra o endereço e o horário de funcionamento.",
    missing: "Falta o endereço ou o horário",
    source: settings,
  },
  contact: {
    slug: "contato",
    label: "Contato",
    about: "Mostra WhatsApp, telefone, e-mail e redes sociais.",
    missing: "Falta um telefone, e-mail ou rede social",
    source: settings,
  },
};

export const sectionTypes = Object.keys(sectionInfo) as SectionType[];
export const typeOf = (slug: string | undefined) =>
  sectionTypes.find((type) => sectionInfo[type].slug === slug);
