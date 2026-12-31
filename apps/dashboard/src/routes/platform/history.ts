import type { ArenaDetail, PlanModule } from "@/api/console";
import { formatDay } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { contractStatuses } from "./contract-status";
import { limitLabels } from "./limit-field";

type Item = Pick<ArenaDetail["history"][number], "action" | "changes">;

const titles: Record<string, string> = {
  "tenant.created": "Arena criada",
  "tenant.suspended": "Arena suspensa",
  "tenant.reactivated": "Arena reativada",
  "tenant.owner_invited": "Proprietário convidado",
  "tenant.plan_changed": "Plano trocado",
  "tenant.subscription_changed": "Contrato alterado",
  "tenant.feature_set": "Exceção criada",
  "tenant.feature_removed": "Exceção retirada",
  "tenant.domain_disabled": "Endereço desativado",
  "tenant.domain_activated": "Endereço reativado",
};

const day = (value: unknown) => (value ? formatDay(String(value)) : "sem data");
const fields: Record<string, [label: string, show: (value: unknown) => string]> = {
  plan: ["Plano", String],
  status: ["Situação", (value) => contractStatuses[String(value)] ?? String(value)],
  contracted_price_cents: [
    "Preço",
    (value) => (typeof value === "number" ? formatMoney(value) : "sem preço"),
  ],
  current_period_end: ["Vencimento", day],
  trial_ends_on: ["Fim do teste", day],
};

/** O que aconteceu e o que mudou, em português. */
export function describe({ action, changes }: Item, modules: PlanModule[] = []) {
  const subject = (key: unknown) =>
    limitLabels[String(key)] ?? modules.find((item) => item.key === key)?.name ?? String(key ?? "");
  const details: string[] = [];
  if (action === "tenant.plan_changed" || action === "tenant.subscription_changed") {
    for (const [name, pair] of Object.entries(changes)) {
      const [label, show] = fields[name] ?? [];
      if (label && show && Array.isArray(pair)) {
        details.push(`${label}: de ${show(pair[0])} para ${show(pair[1])}`);
      }
    }
  } else if (action === "tenant.feature_set") {
    const { module_key, effect, limit_key, limit_value } = changes;
    details.push(
      module_key
        ? `${subject(module_key)}: ${effect === "grant" ? "liberado" : "bloqueado"}`
        : // O registro não guarda valores vazios: limite sem número é sem limite.
          `${subject(limit_key)}: ${limit_value ?? "sem limite"}`,
    );
  } else if (action === "tenant.feature_removed") details.push(subject(changes.removed));
  else if (changes.hostname) details.push(String(changes.hostname));
  return { title: titles[action] ?? action, details };
}
