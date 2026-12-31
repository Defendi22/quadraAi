import { Badge } from "@quadraai/ui/components/badge";
import type { Contract, Domain } from "@/api/console";

export function ArenaStatus({ status, hasOwner }: { status: string; hasOwner: boolean }) {
  if (status === "suspended") return <Badge variant="negative">Suspensa</Badge>;
  if (status === "cancelled") return <Badge variant="neutral">Cancelada</Badge>;
  if (!hasOwner) return <Badge variant="warning">Sem proprietário</Badge>;
  return <Badge variant="positive">Ativa</Badge>;
}

const situations = {
  current: ["Em dia", "positive"],
  overdue: ["Em atraso", "negative"],
  trialing: ["Em teste", "neutral"],
  trial_ended: ["Teste encerrado", "warning"],
} as const;

export function ContractSituation({ situation }: { situation: Contract["situation"] }) {
  const [label, variant] = situations[situation];
  return <Badge variant={variant}>{label}</Badge>;
}

const domainStatuses: Record<string, [string, "positive" | "warning" | "negative" | "neutral"]> = {
  active: ["No ar", "positive"],
  degraded: ["Com falha", "warning"],
  failed: ["Falhou", "negative"],
  pending_verification: ["Aguardando verificação", "warning"],
  verified: ["Verificado", "neutral"],
  provisioning: ["Em preparo", "neutral"],
  disabled: ["Desativado", "neutral"],
};

export function DomainStatus({ status }: { status: Domain["status"] }) {
  const [label, variant] = domainStatuses[status] ?? [status, "neutral"];
  return <Badge variant={variant}>{label}</Badge>;
}
