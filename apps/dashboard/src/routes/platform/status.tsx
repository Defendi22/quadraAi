import { Badge } from "@quadraai/ui/components/badge";

export function ArenaStatus({ status, hasOwner }: { status: string; hasOwner: boolean }) {
  if (status === "suspended") return <Badge variant="negative">Suspensa</Badge>;
  if (status === "cancelled") return <Badge variant="neutral">Cancelada</Badge>;
  if (!hasOwner) return <Badge variant="warning">Sem proprietário</Badge>;
  return <Badge variant="positive">Ativa</Badge>;
}
