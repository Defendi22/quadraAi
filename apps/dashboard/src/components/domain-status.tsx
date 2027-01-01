import { Badge } from "@quadraai/ui/components/badge";

const statuses: Record<string, [string, "positive" | "warning" | "negative" | "neutral"]> = {
  active: ["No ar", "positive"],
  degraded: ["Com falha", "warning"],
  failed: ["Falhou", "negative"],
  pending_verification: ["Aguardando DNS", "warning"],
  verified: ["Falta apontar", "warning"],
  provisioning: ["Em preparo", "neutral"],
  disabled: ["Desativado", "neutral"],
};

/** Situação de um endereço, igual no painel da arena e no console. */
export function DomainStatus({ status }: { status: string }) {
  const [label, variant] = statuses[status] ?? [status, "neutral"];
  return <Badge variant={variant}>{label}</Badge>;
}
