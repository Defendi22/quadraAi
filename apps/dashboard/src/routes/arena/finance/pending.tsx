import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useSearchParams } from "react-router";
import type { Schemas } from "@/api/client";
import { type Due, pendingQuery, pendingTotalsQuery } from "@/api/payments";
import { ItemsLoading } from "@/components/items";
import { Section } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { dueLabels } from "@/lib/payments";
import { useTitle } from "@/lib/use-title";
import { clockIn, dateIn, dayMonth, shortDay, weekdayOf } from "@/lib/week";
import { useArena } from "../../tenant";
import { ReservationPanel, useOpenReservation } from "../schedule/panels";
import { FinanceFrame, More } from "./frame";

/** O endereço usa as palavras da tela. */
const views: Record<string, Due> = { receber: "receive", sinal: "deposit", devolver: "refund" };
const about: Record<Due, { text: string; none: string; help: string }> = {
  receive: {
    text: "Jogos que já começaram e ainda não foram pagos por inteiro.",
    none: "Nenhum jogo sem pagamento",
    help: "Quando um jogo começa sem estar todo pago, ele aparece aqui.",
  },
  deposit: {
    text: "Jogos marcados que ainda não têm o sinal combinado.",
    none: "Nenhum sinal esperando",
    help: "Reservas com sinal aparecem aqui até você registrar que ele entrou.",
  },
  refund: {
    text: "Reservas canceladas depois de pagas, ou que ficaram mais baratas.",
    none: "Nada a devolver",
    help: "Se uma reserva paga for cancelada, ela aparece aqui para você decidir.",
  },
};

/** As reservas em que o dinheiro não fecha, separadas pelo que fazer com elas. */
export function PendingPage() {
  useTitle("Pendências");
  const arena = useArena();
  const [params, setParams] = useSearchParams();
  const totals = useQuery(pendingTotalsQuery(arena.tenant.id));
  const due = views[params.get("ver") ?? ""] ?? "receive";
  const totalOf = (key: Due) => totals.data?.find((item) => item.due === key);
  const total = totalOf(due);
  return (
    <FinanceFrame arena={arena}>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={1}
        className="flex-wrap"
        aria-label="O que falta"
        value={due}
        onValueChange={(next) => {
          const name = Object.keys(views).find((key) => views[key] === next);
          if (name) setParams(next === "receive" ? {} : { ver: name }, { replace: true });
        }}
      >
        {Object.values(views).map((key) => {
          const count = totalOf(key)?.count ?? 0;
          return (
            <ToggleGroupItem key={key} value={key}>
              {dueLabels[key].many}
              {count > 0 && <span className="tabular-nums">{count}</span>}
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
      <Section
        title={total ? formatMoney(total.total_cents) : dueLabels[due].many}
        detail={about[due].text}
      >
        <PendingList key={due} due={due} />
      </Section>
      <ReservationPanel arena={arena} />
    </FinanceFrame>
  );
}

function PendingList({ due }: { due: Due }) {
  const arena = useArena();
  const query = useInfiniteQuery(pendingQuery(arena.tenant.id, due));
  const items = query.data?.pages.flatMap((page) => page.items);
  if (query.error && !items) {
    return <LoadError error={query.error} onRetry={() => query.refetch()} />;
  }
  if (!items) return <ItemsLoading label="Carregando as pendências" />;
  return (
    <>
      <span role="status" className="sr-only">
        {plural(items.length, "reserva na lista", "reservas na lista")}
        {query.hasNextPage && ", e há mais"}
      </span>
      {items.length > 0 ? (
        <ul className="border-rule border-b">
          {items.map((item) => (
            <Row key={item.reservation_id} item={item} due={due} />
          ))}
        </ul>
      ) : (
        <div className="border-rule border-t">
          <Message title={about[due].none}>{about[due].help}</Message>
        </div>
      )}
      <More query={query} label="Ver mais reservas" />
    </>
  );
}

function Row({ item, due }: { item: Schemas["PendingAccount"]; due: Due }) {
  const arena = useArena();
  const [, open] = useOpenReservation();
  const { timezone } = arena.context;
  const date = dateIn(timezone, item.starts_at);
  const when = `${shortDay(weekdayOf(date))} ${dayMonth(date)}, ${clockIn(timezone, item.starts_at)}`;
  const amount = formatMoney(item.due_cents);
  const canOpen = arena.can("reservations.read");
  const note =
    due === "refund"
      ? item.status !== "cancelled"
        ? "Ficou mais barata"
        : item.cancelled_late
          ? "Cancelada fora do prazo"
          : "Cancelada no prazo"
      : item.net_cents > 0
        ? `Pagou ${formatMoney(item.net_cents)} de ${formatMoney(item.total_cents)}`
        : "";
  const name = "truncate text-left font-medium";
  return (
    <li
      className={cn(
        "relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-0.5 border-rule border-t py-2.5 text-sm md:grid-cols-[minmax(0,2fr)_9rem_minmax(0,2fr)_minmax(0,2fr)_7rem]",
        canOpen && "hover:bg-muted/60",
      )}
    >
      {canOpen ? (
        <button
          type="button"
          onClick={() => open(item.reservation_id)}
          aria-label={`${item.customer.name}, ${when}, ${amount}`}
          className={cn(
            name,
            "rounded-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50",
          )}
        >
          {item.customer.name}
        </button>
      ) : (
        <span className={name}>{item.customer.name}</span>
      )}
      <span className="tabular-nums first-letter:uppercase max-md:order-2 max-md:text-[13px] max-md:text-muted-foreground">
        {when}
      </span>
      <span className="truncate text-muted-foreground max-md:hidden">
        {item.court_name}, {item.modality_name}
      </span>
      <span className="truncate text-muted-foreground max-md:order-3 max-md:text-right max-md:text-[13px]">
        {note}
      </span>
      <span className="text-right font-medium tabular-nums max-md:order-1">{amount}</span>
    </li>
  );
}
