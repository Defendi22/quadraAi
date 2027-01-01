import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@quadraai/ui/components/table";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Link, useSearchParams } from "react-router";
import type { Schemas } from "@/api/client";
import { type ContractGroup, type ContractItem, contractsQuery, metricsQuery } from "@/api/console";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { formatDay, plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { ClearFilters, FilterTabs, ListSkeleton, MoreButton } from "./filters";
import { ContractSituation } from "./status";

type Metrics = Schemas["MetricsOutput"];

const groups: { slug: string; value?: ContractGroup; label: string; count: Counter }[] = [
  {
    slug: "",
    label: "Todos",
    count: (m) => m.current + m.overdue + m.trialing + m.trial_ended,
  },
  { slug: "atraso", value: "overdue", label: "Em atraso", count: (m) => m.overdue },
  { slug: "teste", value: "trialing", label: "Em teste", count: (m) => m.trialing + m.trial_ended },
  { slug: "em-dia", value: "current", label: "Em dia", count: (m) => m.current },
];
type Counter = (metrics: Metrics) => number;

export function ContractsPage() {
  useTitle("Contratos");
  const [params] = useSearchParams();
  const group = groups.find((item) => item.slug === params.get("situacao"))?.value;
  const metrics = useQuery(metricsQuery);
  const list = useInfiniteQuery({ ...contractsQuery(group), placeholderData: keepPreviousData });
  const contracts = list.data?.pages.flatMap((page) => page.items);
  return (
    <Page
      title="Contratos"
      summary="O que cada arena paga e até quando. A cobrança é feita por fora."
    >
      {metrics.data && <Revenue metrics={metrics.data} />}
      <div className="flex flex-col gap-4">
        <FilterTabs
          label="Filtrar por situação"
          items={groups.map((item) => ({
            value: item.slug,
            label: item.label,
            count: metrics.data && item.count(metrics.data),
          }))}
        />
        {list.error && !contracts ? (
          <LoadError error={list.error} onRetry={() => list.refetch()} />
        ) : !contracts ? (
          <ListSkeleton label="Carregando contratos" />
        ) : contracts.length === 0 ? (
          <Message
            title={group ? "Nenhum contrato nesta situação" : "Nenhum contrato ainda"}
            action={group && <ClearFilters />}
          >
            {group
              ? "Escolha outra situação ou veja todos."
              : "O contrato nasce junto com a arena, com o plano escolhido."}
          </Message>
        ) : (
          <div className={cn("flex flex-col gap-4", list.isPlaceholderData && "opacity-60")}>
            <ContractTable contracts={contracts} />
            <ContractList contracts={contracts} />
            <MoreButton list={list} />
          </div>
        )}
      </div>
    </Page>
  );
}

function Revenue({ metrics }: { metrics: Metrics }) {
  const notes = [
    metrics.paying > 0
      ? `Em ${plural(metrics.paying, "contrato pago", "contratos pagos")}.`
      : "Nenhum contrato com preço ainda.",
    metrics.without_price > 0 &&
      `${plural(metrics.without_price, "contrato está", "contratos estão")} sem preço definido.`,
    "Testes e arenas suspensas não entram na conta.",
  ];
  return (
    <section aria-label="Receita mensal contratada" className="flex flex-col gap-1">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-semibold text-3xl tabular-nums tracking-tight">
          {formatMoney(metrics.revenue_cents)}
        </span>
        <span className="text-muted-foreground text-sm">contratados por mês</span>
      </p>
      <p className="text-muted-foreground text-sm">{notes.filter(Boolean).join(" ")}</p>
    </section>
  );
}

const pageOf = (item: ContractItem) => `/platform/${item.tenant_id}/contrato`;
const price = (item: ContractItem) =>
  item.contracted_price_cents === null ? "Sem preço" : formatMoney(item.contracted_price_cents);

function dueText({ situation, due_on }: ContractItem) {
  if (!due_on) return "Sem vencimento";
  if (situation === "trialing") return `Teste até ${formatDay(due_on)}`;
  if (situation === "trial_ended") return `Teste acabou em ${formatDay(due_on)}`;
  return formatDay(due_on);
}

function ContractTable({ contracts }: { contracts: ContractItem[] }) {
  return (
    <div className="-mx-3 max-sm:hidden">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Arena</TableHead>
            <TableHead>Situação</TableHead>
            <TableHead>Plano</TableHead>
            <TableHead>Vencimento</TableHead>
            <TableHead className="text-right">Por mês</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {contracts.map((item) => (
            <TableRow key={item.tenant_id} className="relative">
              <TableCell className="max-w-72">
                <Link to={pageOf(item)} className="font-medium after:absolute after:inset-0">
                  <span className="block truncate">{item.tenant_name}</span>
                </Link>
                {item.tenant_status === "suspended" && (
                  <span className="block text-muted-foreground text-xs">Arena suspensa</span>
                )}
              </TableCell>
              <TableCell>
                <ContractSituation situation={item.situation} />
              </TableCell>
              <TableCell>{item.plan_name}</TableCell>
              <TableCell className="tabular-nums">{dueText(item)}</TableCell>
              <TableCell className="text-right tabular-nums">{price(item)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ContractList({ contracts }: { contracts: ContractItem[] }) {
  return (
    <ul className="sm:hidden">
      {contracts.map((item) => (
        <li key={item.tenant_id} className="border-rule border-b">
          <Link to={pageOf(item)} className="flex flex-col gap-1 py-3 text-sm">
            <span className="flex items-center justify-between gap-3">
              <span className="truncate font-medium">{item.tenant_name}</span>
              <ContractSituation situation={item.situation} />
            </span>
            <span className="flex justify-between gap-3 text-[13px] text-muted-foreground tabular-nums">
              <span className="truncate">
                {item.plan_name}, {dueText(item).toLowerCase()}
              </span>
              <span className="shrink-0">{price(item)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
