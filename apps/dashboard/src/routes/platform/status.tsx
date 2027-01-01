import { Badge } from "@quadraai/ui/components/badge";
import type { Contract } from "@/api/console";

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
