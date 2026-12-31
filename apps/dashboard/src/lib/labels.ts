import type { Schemas } from "@quadraai/types";

export const historyLabels: Record<string, string> = {
  "tenant.created": "Arena criada",
  "tenant.suspended": "Arena suspensa",
  "tenant.reactivated": "Arena reativada",
  "tenant.owner_invited": "Proprietário convidado",
};

/** Agrupa as permissões do catálogo (migração 0002) no vocabulário do painel. */
export const permissionAreas: [area: string, items: [key: string, label: string][]][] = [
  [
    "Agenda e reservas",
    [
      ["schedule.read", "Ver a agenda"],
      ["reservations.read", "Ver reservas"],
      ["reservations.write", "Criar, alterar e cancelar reservas"],
      ["reservations.approve", "Aprovar pedidos"],
      ["reservations.override_rules", "Reservar fora das regras"],
    ],
  ],
  [
    "Clientes",
    [
      ["customers.read", "Ver clientes"],
      ["customers.write", "Cadastrar e alterar clientes"],
      ["customers.export", "Exportar clientes"],
    ],
  ],
  [
    "Financeiro",
    [
      ["finance.read", "Ver o financeiro"],
      ["payments.record", "Registrar pagamentos"],
      ["payments.refund", "Registrar estornos"],
      ["reports.read", "Ver relatórios"],
    ],
  ],
  [
    "Arena e página pública",
    [
      ["courts.manage", "Gerenciar quadras e preços"],
      ["catalog.manage", "Gerenciar modalidades e serviços"],
      ["landing.manage", "Personalizar a página pública"],
      ["domains.manage", "Gerenciar domínios"],
    ],
  ],
  [
    "Administração",
    [
      ["settings.manage", "Alterar configurações"],
      ["modules.manage", "Ativar módulos"],
      ["staff.manage", "Gerenciar funcionários"],
      ["billing.manage", "Ver plano e assinatura"],
      ["audit.read", "Ver o histórico de alterações"],
    ],
  ],
];

export const timezones: [value: string, label: string][] = [
  ["America/Sao_Paulo", "Brasília (São Paulo, Rio, Sul, DF, GO, MG, ES)"],
  ["America/Bahia", "Bahia"],
  ["America/Fortaleza", "Ceará, Maranhão, Paraíba, Piauí, Rio Grande do Norte"],
  ["America/Recife", "Pernambuco"],
  ["America/Maceio", "Alagoas e Sergipe"],
  ["America/Belem", "Pará (leste) e Amapá"],
  ["America/Santarem", "Pará (oeste)"],
  ["America/Araguaina", "Tocantins"],
  ["America/Cuiaba", "Mato Grosso"],
  ["America/Campo_Grande", "Mato Grosso do Sul"],
  ["America/Manaus", "Amazonas"],
  ["America/Porto_Velho", "Rondônia"],
  ["America/Boa_Vista", "Roraima"],
  ["America/Rio_Branco", "Acre"],
  ["America/Noronha", "Fernando de Noronha"],
];
export const timezoneLabel = (value: string) =>
  timezones.find(([key]) => key === value)?.[1] ?? value;

export const courtStatusLabels: Record<Schemas["CourtOutput"]["status"], string> = {
  active: "Ativa",
  maintenance: "Em manutenção",
  inactive: "Desativada",
};

export const kindLabels: Record<Schemas["ServiceOutput"]["kind"], string> = {
  class: "Aula",
  rental: "Aluguel",
  event: "Evento",
  tournament: "Torneio",
  package: "Pacote",
  other: "Outro",
};

export const priceLabels: Record<Schemas["ServiceOutput"]["price_mode"], string> = {
  fixed: "Valor fixo",
  from: "A partir de",
  on_request: "Sob consulta",
  free: "Gratuito",
};

export const ctaLabels: Record<Schemas["ServiceOutput"]["cta_action"], string> = {
  whatsapp: "Abrir o WhatsApp",
  contact: "Ir para o contato",
};

export const methodLabels: Record<Schemas["PaymentMethodOutput"]["method"], string> = {
  pix: "PIX",
  cash: "Dinheiro",
  credit_card: "Cartão de crédito",
  debit_card: "Cartão de débito",
};

export const policyLabels: Record<Schemas["PaymentSettingsOutput"]["policy"], string> = {
  on_site: "Tudo no local",
  deposit: "Um sinal antes",
  full: "Tudo antes",
};

export const pixKeyLabels: Record<
  NonNullable<Schemas["PaymentSettingsOutput"]["pix_key_type"]>,
  string
> = {
  cnpj: "CNPJ",
  cpf: "CPF",
  email: "E-mail",
  phone: "Celular",
  random: "Chave aleatória",
};
