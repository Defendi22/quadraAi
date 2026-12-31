import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { Link } from "react-router";
import { type Plan, plansQuery } from "@/api/console";
import { Page } from "@/components/shell";
import { LoadError } from "@/components/states";
import { plural } from "@/lib/format";
import { shortMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { ListSkeleton } from "./filters";

export function PlansPage() {
  useTitle("Planos");
  const plans = useQuery(plansQuery);
  return (
    <Page
      title="Planos"
      summary="O que cada plano libera. Uma mudança vale na hora para as arenas que o têm."
      actions={
        <Button asChild>
          <Link to="/platform/planos/novo">
            <PlusIcon data-icon="inline-start" />
            Novo plano
          </Link>
        </Button>
      }
    >
      {plans.error && !plans.data ? (
        <LoadError error={plans.error} onRetry={() => plans.refetch()} />
      ) : !plans.data ? (
        <ListSkeleton label="Carregando planos" />
      ) : (
        <ul className="border-rule border-b">
          {plans.data.map((plan) => (
            <Row key={plan.id} plan={plan} />
          ))}
        </ul>
      )}
    </Page>
  );
}

const room = (limit: number | null, one: string, many: string) =>
  limit === null ? `${many} sem limite` : `até ${plural(limit, one, many)}`;

export const planRights = ({ limits, modules }: Plan) =>
  [
    room(limits.active_courts, "quadra ativa", "quadras ativas"),
    room(limits.staff_users, "pessoa na equipe", "pessoas na equipe"),
    plural(modules.length, "módulo", "módulos"),
  ]
    .join(", ")
    .replace(/^./, (letter) => letter.toUpperCase());

function Row({ plan }: { plan: Plan }) {
  return (
    <li className="relative grid items-center gap-x-6 gap-y-1 border-rule border-t py-4 text-sm hover:bg-muted/60 sm:grid-cols-[minmax(0,1fr)_9rem_8rem]">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to={plan.id}
            className="min-w-0 break-words rounded-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
          >
            {plan.name}
          </Link>
          {!plan.is_active && <Badge variant="neutral">Fora de venda</Badge>}
        </div>
        <p className="text-[13px] text-muted-foreground leading-5">{planRights(plan)}</p>
      </div>
      <div className="flex justify-between gap-4 tabular-nums sm:contents">
        {plan.price_cents === null ? (
          <span className="text-muted-foreground">Sem preço</span>
        ) : (
          <span>{shortMoney(plan.price_cents)} por mês</span>
        )}
        <span className="text-muted-foreground sm:text-right">
          {plural(plan.arenas, "arena", "arenas")}
        </span>
      </div>
    </li>
  );
}
