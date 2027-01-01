import { Input } from "@quadraai/ui/components/input";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useSearchParams } from "react-router";
import type { Schemas } from "@/api/client";
import { cashQuery, cashTotalsQuery, type Period } from "@/api/payments";
import { FormField } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { Section } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { plural } from "@/lib/format";
import { methodLabels } from "@/lib/labels";
import { formatMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { addDays, dayMonth, isDate, longDay, todayIn } from "@/lib/week";
import { useArena } from "../../tenant";
import { ReservationPanel, useOpenReservation } from "../schedule/panels";
import { FinanceFrame, More } from "./frame";

const choices = {
  hoje: "Hoje",
  semana: "7 dias",
  mes: "Este mês",
  anterior: "Mês passado",
  escolher: "Escolher",
} as const;
type Choice = keyof typeof choices;

const monthOf = (date: string) => `${date.slice(0, 8)}01`;
export function periodOf(choice: Choice, today: string): Period {
  const month = monthOf(today);
  switch (choice) {
    case "semana":
      return { from: addDays(today, -6), to: today };
    case "mes":
      return { from: month, to: today };
    case "anterior": {
      const last = addDays(month, -1);
      return { from: monthOf(last), to: last };
    }
    default:
      return { from: today, to: today };
  }
}

/** O que entrou e saiu em um período, para conferir com a gaveta, a maquininha e o extrato. */
export function CashPage() {
  useTitle("Financeiro");
  const arena = useArena();
  const [params, setParams] = useSearchParams();
  const today = todayIn(arena.context.timezone);
  const asked = params.get("periodo") ?? "";
  const choice: Choice = asked in choices ? (asked as Choice) : "hoje";
  const [from, to] = [params.get("de"), params.get("ate")];
  const period: Period =
    choice === "escolher" && isDate(from) && isDate(to) ? { from, to } : periodOf(choice, today);
  const show = (values: Record<string, string>) =>
    setParams(
      (current) => {
        for (const [name, value] of Object.entries(values)) {
          if (value) current.set(name, value);
          else current.delete(name);
        }
        return current;
      },
      { replace: true },
    );
  return (
    <FinanceFrame arena={arena}>
      <div className="flex flex-col gap-4">
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={1}
          className="flex-wrap"
          aria-label="Período"
          value={choice}
          onValueChange={(next) => {
            if (!next) return;
            // Quem vai escolher começa pelo período que já estava vendo.
            const custom = next === "escolher";
            show({
              periodo: next === "hoje" ? "" : next,
              de: custom ? period.from : "",
              ate: custom ? period.to : "",
            });
          }}
        >
          {Object.entries(choices).map(([key, label]) => (
            <ToggleGroupItem key={key} value={key}>
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {choice === "escolher" && (
          <div className="grid max-w-sm grid-cols-2 gap-3">
            {(
              [
                ["De", "de", period.from],
                ["Até", "ate", period.to],
              ] as const
            ).map(([label, name, value]) => (
              <FormField key={name} label={label}>
                {(control) => (
                  <Input
                    {...control}
                    type="date"
                    max={today}
                    value={value}
                    onChange={(event) =>
                      isDate(event.target.value) && show({ [name]: event.target.value })
                    }
                  />
                )}
              </FormField>
            ))}
          </div>
        )}
      </div>
      <Cash period={period} />
      <ReservationPanel arena={arena} />
    </FinanceFrame>
  );
}

function periodText({ from, to }: Period): string {
  if (from === to) return longDay(from);
  const year = (date: string) =>
    from.slice(0, 4) === to.slice(0, 4) ? "" : `/${date.slice(0, 4)}`;
  return `De ${dayMonth(from)}${year(from)} a ${dayMonth(to)}${year(to)}`;
}

function Cash({ period }: { period: Period }) {
  const arena = useArena();
  const totals = useQuery(cashTotalsQuery(arena.tenant.id, period));
  const entries = useInfiniteQuery(cashQuery(arena.tenant.id, period));
  const failed = [totals, entries].find((query) => query.error && !query.data);
  if (failed) {
    return (
      <LoadError
        error={failed.error}
        onRetry={() => {
          totals.refetch();
          entries.refetch();
        }}
      />
    );
  }
  const items = entries.data?.pages.flatMap((page) => page.items);
  if (!totals.data || !items) return <ItemsLoading label="Carregando o caixa" />;
  return (
    <div
      className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
      aria-busy={totals.isPlaceholderData || entries.isPlaceholderData}
    >
      <Totals totals={totals.data} period={period} />
      <Section title="Lançamentos">
        <span role="status" className="sr-only">
          {plural(items.length, "lançamento na lista", "lançamentos na lista")}
          {entries.hasNextPage && ", e há mais"}
        </span>
        {items.length > 0 ? (
          <ul className="border-rule border-b">
            {items.map((item) => (
              <EntryRow key={item.id} item={item} />
            ))}
          </ul>
        ) : (
          <div className="border-rule border-t">
            <Message title="Nada registrado neste período">
              Para anotar um valor recebido, abra a reserva e toque em “Registrar pagamento”.
            </Message>
          </div>
        )}
        <More query={entries} label="Ver mais lançamentos" />
      </Section>
    </div>
  );
}

function Totals({ totals, period }: { totals: Schemas["CashTotals"]; period: Period }) {
  return (
    <Section title="Saldo" detail={periodText(period)}>
      <p className="font-semibold text-[28px] tabular-nums leading-tight">
        {formatMoney(totals.net_cents)}
      </p>
      {totals.refunded_cents > 0 && (
        <p className="text-muted-foreground text-sm tabular-nums">
          Recebido {formatMoney(totals.received_cents)}, devolvido{" "}
          {formatMoney(totals.refunded_cents)}.
        </p>
      )}
      {totals.methods.length > 0 && (
        <ul aria-label="Recebido por forma de pagamento" className="border-rule border-b text-sm">
          {totals.methods.map((item) => (
            <li
              key={item.method}
              className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-rule border-t py-2"
            >
              <span>{methodLabels[item.method]}</span>
              <span className="text-right tabular-nums">
                {formatMoney(item.received_cents)}
                {item.refunded_cents > 0 && (
                  <span className="block text-[13px] text-muted-foreground">
                    devolvido {formatMoney(item.refunded_cents)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function EntryRow({ item }: { item: Schemas["CashEntry"] }) {
  const arena = useArena();
  const [, open] = useOpenReservation();
  const refund = item.kind === "refund";
  const amount = `${refund ? "−" : ""}${formatMoney(item.amount_cents)}`;
  const voided = item.voided_at !== null;
  const name = "truncate text-left font-medium";
  return (
    <li
      className={cn(
        "relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-rule border-t py-2.5 text-sm",
        arena.can("reservations.read") && "hover:bg-muted/60",
      )}
    >
      <span className="flex min-w-0 flex-col">
        {arena.can("reservations.read") ? (
          <button
            type="button"
            onClick={() => open(item.reservation_id)}
            aria-label={`${item.customer.name}, ${amount}, ${dayMonth(item.paid_on)}`}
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
        <span className="truncate text-[13px] text-muted-foreground">
          {dayMonth(item.paid_on)}, {refund && "devolução em "}
          {refund ? methodLabels[item.method].toLowerCase() : methodLabels[item.method]}
          {item.recorded_by && `, por ${item.recorded_by}`}
        </span>
      </span>
      <span className="flex flex-col text-right tabular-nums">
        <span className={cn(voided && "text-muted-foreground line-through")}>{amount}</span>
        {voided && <span className="text-[13px] text-muted-foreground">Cancelado</span>}
      </span>
    </li>
  );
}
