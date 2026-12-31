import { Badge } from "@quadraai/ui/components/badge";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { asProblem } from "@/api/problem";
import { type Reservation, type ReservationFilters, reservationsQuery } from "@/api/reservations";
import { FormAlert, SubmitButton } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { LoadError } from "@/components/states";
import { plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { statusLabels, statusVariants } from "@/lib/reservations";
import { clockIn, dateIn, dayMonth, shortDay, weekdayOf } from "@/lib/week";
import type { Arena } from "../../tenant";
import { ReservationPanel, useOpenReservation } from "../schedule/panels";

/** Reservas em linhas. Cada uma abre os detalhes ao lado. */
export function ReservationList({
  arena,
  filters,
  empty,
}: {
  arena: Arena;
  filters: ReservationFilters;
  empty: ReactNode;
}) {
  const query = useInfiniteQuery(reservationsQuery(arena.tenant.id, filters));
  const [, open] = useOpenReservation();
  const items = query.data?.pages.flatMap((page) => page.items);
  if (query.error && !items) {
    return <LoadError error={query.error} onRetry={() => query.refetch()} />;
  }
  if (!items) return <ItemsLoading label="Carregando as reservas" />;
  return (
    <div className="flex flex-col gap-6" aria-busy={query.isPlaceholderData}>
      <span role="status" className="sr-only">
        {plural(items.length, "reserva na lista", "reservas na lista")}
        {query.hasNextPage && ", e há mais"}
      </span>
      {items.length > 0 ? (
        <ul className="border-rule border-b">
          {items.map((item) => (
            <Row
              key={item.id}
              item={item}
              timezone={arena.context.timezone}
              named={!filters.customer_id}
              onOpen={() => open(item.id)}
            />
          ))}
        </ul>
      ) : (
        empty
      )}
      <FormAlert>
        {query.error && !query.isPlaceholderData && asProblem(query.error).detail}
      </FormAlert>
      {query.hasNextPage && (
        <SubmitButton
          type="button"
          variant="outline"
          className="w-fit"
          pending={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          Ver mais reservas
        </SubmitButton>
      )}
      <ReservationPanel arena={arena} />
    </div>
  );
}

function Row({
  item,
  timezone,
  named,
  onOpen,
}: {
  item: Reservation;
  timezone: string;
  /** Na ficha do cliente, o nome dele seria repetição. */
  named: boolean;
  onOpen: () => void;
}) {
  const date = dateIn(timezone, item.starts_at);
  const year = date.slice(0, 4) === String(new Date().getFullYear()) ? "" : `/${date.slice(0, 4)}`;
  const when = `${shortDay(weekdayOf(date))} ${dayMonth(date)}${year}`;
  const time = `${clockIn(timezone, item.starts_at)} às ${clockIn(timezone, item.ends_at)}`;
  const place = `${item.court_name}, ${item.modality_name}`;
  return (
    <li className="relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 border-rule border-t py-2.5 text-sm hover:bg-muted/60 md:grid-cols-[14rem_minmax(0,1fr)_minmax(0,1fr)_7rem_10rem]">
      <span className="tabular-nums max-md:order-2 max-md:text-[13px] max-md:text-muted-foreground">
        <span className="capitalize">{when}</span>, {time}
      </span>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${named ? item.customer.name : place}, ${when}, ${time}`}
        className="min-w-0 truncate rounded-sm text-left font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 max-md:order-1"
      >
        {named ? item.customer.name : place}
      </button>
      <span className="truncate text-muted-foreground max-md:hidden">
        {named ? place : `Código ${item.code}`}
      </span>
      <span className="text-right tabular-nums max-md:order-2">
        {formatMoney(item.total_cents)}
      </span>
      <Badge
        variant={statusVariants[item.status]}
        className="max-md:order-1 max-md:justify-self-end"
      >
        {statusLabels[item.status]}
      </Badge>
    </li>
  );
}
