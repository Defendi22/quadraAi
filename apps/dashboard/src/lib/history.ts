import type { Schemas } from "@quadraai/types";
import { ruleBlocks } from "./booking-rules";
import { formatDateTime } from "./format";
import {
  courtStatusLabels,
  ctaLabels,
  kindLabels,
  methodLabels,
  permissionAreas,
  pixKeyLabels,
  policyLabels,
  priceLabels,
  timezoneLabel,
} from "./labels";
import { formatMoney } from "./money";
import { optionNames } from "./notices";
import { clock, daysLabel, isDate, weekdayNames, weekOrder } from "./week";

type Entry = Schemas["AuditLogOutput"];
type Names = Record<string, string>;
export type Change = { label: string; before?: string; after?: string };
export type Sentence = { actor: string; verb: string; subject: string; changes: Change[] };

/** O que aconteceu, para completar "Fulana ...". O nome do item vem depois. */
const verbs: Record<string, string> = {
  "court.created": "criou a quadra",
  "court.updated": "alterou a quadra",
  "court.archived": "arquivou a quadra",
  "court.reordered": "mudou a ordem das quadras",
  "modality.created": "acrescentou a modalidade",
  "modality.updated": "alterou a modalidade",
  "modality.reordered": "mudou a ordem das modalidades",
  "facility.created": "acrescentou à estrutura",
  "facility.updated": "alterou na estrutura",
  "facility.deleted": "tirou da estrutura",
  "facility.reordered": "mudou a ordem da estrutura",
  "service.created": "criou o serviço",
  "service.updated": "alterou o serviço",
  "service.archived": "arquivou o serviço",
  "service.reordered": "mudou a ordem dos serviços",
  "media.updated": "alterou a descrição de uma foto",
  "media.deleted": "apagou uma foto",
  "pricing_rule.created": "criou a regra de preço",
  "pricing_rule.updated": "alterou a regra de preço",
  "pricing_rule.deleted": "apagou a regra de preço",
  "special_date.created": "marcou a data especial",
  "special_date.deleted": "apagou a data especial",
  "blocked_period.created": "bloqueou",
  "blocked_period.removed": "liberou",
  "settings.updated": "alterou os dados da arena",
  "seo.updated": "alterou os textos de busca",
  "branding.updated": "alterou a identidade visual",
  "page.published": "publicou a página pública",
  "page.unpublished": "tirou a página pública do ar",
  "section.updated": "alterou uma seção da página pública",
  "sections.reordered": "mudou a ordem da página pública",
  "payment_methods.updated": "alterou as formas de pagamento",
  "payment_settings.updated": "alterou quando o cliente paga",
  "notification.updated": "mudou o e-mail",
  "module.enabled": "ligou o módulo",
  "module.disabled": "desligou o módulo",
  "domain.added": "cadastrou o domínio",
  "domain.retried": "voltou a verificar o domínio",
  "domain.primary_changed": "definiu como endereço principal",
  "domain.removed": "removeu o domínio",
  "domain.verified": "confirmou que é da arena o domínio",
  "domain.provisioning": "começou a preparar o certificado de",
  "domain.active": "colocou no ar o domínio",
  "domain.degraded": "notou que parou de apontar para cá o domínio",
  "domain.failed": "parou de verificar o domínio",
  "domain.disabled": "tirou do ar o domínio",
  "role.created": "criou a função",
  "role.updated": "alterou a função",
  "role.deleted": "apagou a função",
  "staff.invited": "convidou uma pessoa para a função",
  "staff.invitation_revoked": "cancelou um convite",
  "staff.joined": "entrou na equipe",
  "staff.updated": "alterou o acesso de",
  "tenant.created": "criou a arena",
  "tenant.suspended": "suspendeu a arena",
  "tenant.reactivated": "reativou a arena",
  "tenant.owner_invited": "convidou o proprietário",
  "tenant.plan_changed": "mudou o plano da arena",
  "tenant.subscription_changed": "mudou o contrato da arena",
  "tenant.domain_disabled": "tirou um endereço da arena do ar",
  "tenant.domain_activated": "devolveu um endereço da arena",
  "tenant.feature_set": "criou uma exceção no plano",
  "tenant.feature_removed": "retirou uma exceção do plano",
};

/** Horário e regras valem para a arena toda ou para uma quadra, e a frase muda. */
const scoped: Record<string, [arena: string, court: string]> = {
  "hours.updated": ["mudou o horário da arena", "mudou o horário da quadra"],
  "hours.inherited": ["", "tirou o horário próprio da quadra"],
  "booking_rules.updated": ["mudou as regras de reserva", "mudou as regras de reserva da quadra"],
  "booking_rules.inherited": ["", "tirou as regras próprias da quadra"],
};

/** Sem o nome, o cliente foi anonimizado ou quem lê não pode ver clientes. */
const recurringVerbs: Record<string, [named: string, unnamed: string]> = {
  "recurring.created": ["criou um horário fixo para", "criou um horário fixo"],
  "recurring.ended": ["encerrou o horário fixo de", "encerrou um horário fixo"],
};
const paymentVerbs: Record<string, [named: string, unnamed: string]> = {
  "payment.recorded": ["registrou um pagamento de", "registrou um pagamento"],
  "payment.refunded": ["registrou uma devolução para", "registrou uma devolução"],
  "payment.voided": ["cancelou um lançamento de", "cancelou um lançamento"],
  "payment.closed": ["tirou das pendências a reserva de", "tirou uma reserva das pendências"],
  "payment.reopened": [
    "voltou às pendências com a reserva de",
    "voltou às pendências com uma reserva",
  ],
};
const customerVerbs: Record<string, [named: string, unnamed: string]> = {
  "customer.created": ["cadastrou o cliente", "cadastrou um cliente"],
  "customer.updated": ["alterou o cliente", "alterou um cliente"],
  "customer.blocked": ["bloqueou o cliente", "bloqueou um cliente"],
  "customer.unblocked": ["desbloqueou o cliente", "desbloqueou um cliente"],
  "customer.exported": ["baixou os dados do cliente", "baixou os dados de um cliente"],
  "customer.anonymized": ["", "apagou os dados de um cliente"],
};

const labels: Record<string, string> = {
  name: "Nome",
  description: "Descrição",
  base_price_cents: "Preço base",
  price_cents: "Preço",
  capacity: "Capacidade",
  features: "Características",
  has_lighting: "Iluminação",
  is_covered: "Coberta",
  media_ids: "Fotos",
  media_id: "Foto",
  modality_ids: "Modalidades",
  modality_id: "Modalidade",
  court_id: "Quadra",
  status: "Situação",
  is_active: "Em uso",
  show_on_landing: "Na página pública",
  kind: "Tipo",
  price_mode: "Cobrança",
  availability: "Disponibilidade",
  cta_action: "Botão",
  weekdays: "Dias",
  start_minute: "Começa",
  end_minute: "Termina",
  valid_from: "Vale a partir de",
  valid_until: "Vale até",
  priority: "Prioridade",
  is_closed: "Neste dia",
  starts_on: "Primeiro jogo",
  ends_on: "Último dia",
  starts_at: "Começo",
  ends_at: "Fim",
  reason: "Motivo",
  access: "Acesso",
  timezone: "Fuso horário",
  legal_name: "Razão social",
  document: "CNPJ ou CPF",
  phone: "Telefone",
  whatsapp: "WhatsApp",
  email: "E-mail",
  address_line: "Rua e número",
  district: "Bairro",
  city: "Cidade",
  state: "Estado",
  postal_code: "CEP",
  latitude: "Latitude",
  longitude: "Longitude",
  social_links: "Redes sociais",
  policy: "Pagamento",
  deposit_type: "Tipo do sinal",
  deposit_value: "Valor do sinal",
  pix_key: "Chave PIX",
  pix_key_type: "Tipo da chave",
  pix_holder_name: "Nome de quem recebe",
  order: "Ordem",
  role_id: "Função",
  notes: "Observações",
  enabled: "É enviado",
  hours_before: "Horas de antecedência",
  note: "Recado",
  staff_only: "Com o que só a equipe vê",
  marketing_consent_at: "Aceite de novidades",
  alt_text: "Descrição da foto",
  primary_color: "Cor principal",
  secondary_color: "Cor secundária",
  logo_media_id: "Logotipo",
  favicon_media_id: "Ícone da aba",
  font_key: "Fonte",
  template_key: "Modelo da página",
  seo_image_id: "Imagem de compartilhamento",
  seo_title: "Título na busca",
  seo_description: "Descrição na busca",
  ...methodLabels,
};
const choices: Record<string, Record<string, string>> = {
  status: courtStatusLabels,
  access: { active: "Liberado", disabled: "Retirado" },
  kind: kindLabels,
  price_mode: priceLabels,
  cta_action: ctaLabels,
  policy: policyLabels,
  pix_key_type: pixKeyLabels,
  deposit_type: { percent: "Parte do total", fixed: "Valor fixo" },
};
const rules = new Map<string, { label: string; text: (value: number) => string }>(
  ruleBlocks.flatMap((block) => block.rules.map((rule) => [rule.key, rule] as const)),
);
const permissions = new Map(permissionAreas.flatMap(([, items]) => items));
const list = new Intl.ListFormat("pt-BR");

const fullDate = (date: string) => date.split("-").reverse().join("/");

/** O valor como a pessoa o vê na tela, ou nada quando ele só faria sentido na própria tela. */
function valueText(key: string, value: unknown, names: Names): string | undefined {
  if (value === null || value === "") return "vazio";
  const rule = rules.get(key);
  if (rule) return rule.text(Number(value));
  if (key === "is_closed") return value ? "fechado" : "aberto em outro horário";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") {
    if (key.endsWith("_cents")) return formatMoney(value);
    if (key.endsWith("_minute")) return clock(value);
    return String(value);
  }
  if (typeof value === "string") {
    const known = choices[key]?.[value] ?? names[value];
    if (known) return known;
    if (key.endsWith("_id")) return undefined;
    if (key === "timezone") return timezoneLabel(value);
    if (key === "starts_at" || key === "ends_at") return formatDateTime(value);
    if (value.length > 80) return undefined;
    return isDate(value) ? fullDate(value) : value;
  }
  if (!Array.isArray(value)) return undefined;
  if (key === "weekdays") return daysLabel(value as number[]);
  if (key === "modality_ids") {
    const found = value.map((id) => names[String(id)]);
    if (found.some((name) => !name)) return undefined;
    return found.length === 0 ? "nenhuma" : list.format(found as string[]);
  }
  return undefined;
}

/** Os horários de um dia chegam prontos, como ["08:00-12:00", "14:00-22:00"]. */
const hoursText = (value: unknown) =>
  Array.isArray(value) && value.length > 0
    ? list.format(value.map((range) => String(range).replace("-", " às ")))
    : "fechado";

const weekPosition = (name: string) => weekOrder.findIndex((day) => weekdayNames[day] === name);

function permissionChanges(before: string[], after: string[]): Change[] {
  const text = (keys: string[]) => list.format(keys.map((key) => permissions.get(key) ?? key));
  const gained = after.filter((key) => !before.includes(key));
  const lost = before.filter((key) => !after.includes(key));
  return [
    ...(gained.length > 0 ? [{ label: "Passou a poder", after: text(gained) }] : []),
    ...(lost.length > 0 ? [{ label: "Deixou de poder", after: text(lost) }] : []),
  ];
}

/** O dinheiro não muda de um valor para outro: cada registro diz quanto, como e de qual reserva. */
function paymentFacts(data: Entry["changes"]): Change[] {
  const { amount_cents: cents, method, kind, due, code } = data;
  const amount = due
    ? due === "refund"
      ? "Ficou sem devolver"
      : "Ficou sem receber"
    : kind === "refund"
      ? "Devolução de"
      : "Valor";
  return [
    ...(typeof cents === "number" ? [{ label: amount, after: formatMoney(cents) }] : []),
    ...(typeof method === "string"
      ? [{ label: "Forma", after: methodLabels[method as keyof typeof methodLabels] ?? method }]
      : []),
    ...(typeof code === "string" ? [{ label: "Reserva", after: code }] : []),
  ];
}

function changesOf(entry: Entry, names: Names): Change[] {
  // Do cliente só se registra qual dado mudou, para nada sobreviver à anonimização.
  if (entry.entity_type === "customer") {
    const fields = (entry.changes.fields ?? []) as string[];
    return fields.flatMap((field) => (labels[field] ? [{ label: labels[field] }] : []));
  }
  if (entry.entity_type === "payment") return paymentFacts(entry.changes);
  const hidden = new Set(["module", "enabled", "role"]);
  if (entry.entity_type === "notification") hidden.delete("enabled");
  if (entry.entity_type === "domain") hidden.add("status");
  if (entry.entity_type === "blocked_period") hidden.add("court_id");
  // Em quem nasce ou é apagado, o nome e a data já estão na frase.
  if (!entry.action.endsWith(".updated")) hidden.add("name").add("date");
  const pairs = Object.entries(entry.changes);
  // O banco não guarda a ordem das chaves.
  const isWeek = entry.entity_type === "operating_hours";
  if (isWeek) pairs.sort(([a], [b]) => weekPosition(a) - weekPosition(b));
  return pairs.flatMap(([field, pair]): Change[] => {
    const key = entry.entity_type === "staff" && field === "status" ? "access" : field;
    if (hidden.has(key) || !Array.isArray(pair) || pair.length !== 2) return [];
    const [before, after] = pair as [unknown, unknown];
    if (key === "permissions") {
      return permissionChanges((before ?? []) as string[], (after ?? []) as string[]);
    }
    if (isWeek) {
      const label = key.charAt(0).toUpperCase() + key.slice(1);
      return [{ label, before: hoursText(before), after: hoursText(after) }];
    }
    const label = rules.get(key)?.label ?? labels[key];
    if (!label) return [];
    if (key in methodLabels && Array.isArray(before) && Array.isArray(after)) {
      if (before[0] === after[0]) return [{ label: `${label}: orientação` }];
      return [{ label, after: after[0] ? "Aceita" : "Não aceita" }];
    }
    if (key === "deposit_value") {
      // Sem saber o tipo gravado na época, o número poderia ser lido errado.
      return [{ label }];
    }
    // Quem segue a arena não tem valor próprio.
    const inherits = entry.entity_type === "booking_rules" && entry.entity_id !== null;
    const text = (value: unknown) =>
      inherits && value === null ? "igual à arena" : valueText(key, value, names);
    const [from, to] = [text(before), text(after)];
    if (from === undefined || to === undefined || from === to) return [{ label }];
    if (before === null && /\.(created|ended)$/.test(entry.action)) return [{ label, after: to }];
    if (after === null && /\.(deleted|removed)$/.test(entry.action))
      return [{ label, after: from }];
    return [{ label, before: from, after: to }];
  });
}

/** Transforma um registro do histórico em frase. */
export function describe(entry: Entry, names: Names): Sentence {
  const { changes: data, action, entity_id: id } = entry;
  const last = (key: string) => {
    const pair = data[key];
    return Array.isArray(pair) ? String(pair[1] ?? pair[0] ?? "") : "";
  };
  const actor =
    entry.actor_kind === "platform"
      ? "QuadraAI"
      : entry.actor_kind === "system"
        ? "O sistema"
        : entry.actor_kind === "customer"
          ? "Alguém na página pública"
          : (names[entry.actor_user_id ?? ""] ?? "Alguém da equipe");
  const variants = scoped[action];
  const payment = entry.entity_type === "payment";
  const customer = names[payment ? String(data.customer_id) : last("customer_id")];
  const verb =
    variants?.[id ? 1 : 0] ??
    customerVerbs[action]?.[names[id ?? ""] ? 0 : 1] ??
    (recurringVerbs[action] ?? paymentVerbs[action])?.[customer ? 0 : 1] ??
    verbs[action];
  let subject = names[id ?? ""] ?? last("name");
  if (entry.entity_type === "domain") subject = last("hostname");
  if (payment || entry.entity_type === "recurring_reservation") subject = customer ?? "";
  if (entry.actor_kind === "platform" || action === "staff.joined") subject = "";
  if (entry.entity_type === "module") subject = names[String(data.module)] ?? String(data.module);
  if (entry.entity_type === "blocked_period") subject = names[last("court_id")] ?? "uma quadra";
  if (entry.entity_type === "special_date") subject = fullDate(last("date"));
  if (entry.entity_type === "notification") subject = optionNames[String(data.key)] ?? "";
  if (action === "staff.invited") subject = String(data.role ?? "");
  return { actor, verb: verb || "fez uma alteração", subject, changes: changesOf(entry, names) };
}
