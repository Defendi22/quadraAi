import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { Link } from "react-router";
import type { Schemas } from "@/api/client";
import {
  occupancyQuery,
  type Reservation,
  reservationsQuery,
  scheduleQuery,
  waitingFilters,
} from "@/api/reservations";
import { ItemsLoading } from "@/components/items";
import { Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { plural } from "@/lib/format";
import { statusLabels, statusVariants } from "@/lib/reservations";
import { addDays, clockIn, dayMonth, longDay, shortDay, todayIn, weekdayOf } from "@/lib/week";
import type { Arena } from "../tenant";
import { usePendingCount } from "./finance/frame";
import { useSkippedCount } from "./reservations/skipped";
import { ReservationPanel, useOpenReservation } from "./schedule/panels";

/** Quantos jogos cabem antes de a lista virar uma segunda agenda. */
const SHOWN = 8;
const linkStyle = "font-medium underline underline-offset-4";

/** O que precisa de alguém agora, os jogos do dia e onde ainda sobra horário para vender. */
export function Today({ arena }: { arena: Arena }) {
  const today = todayIn(arena.context.timezone);
  const schedule = useQuery(scheduleQuery(arena.tenant.id, today, today));
  const week = useQuery(occupancyQuery(arena.tenant.id, today, addDays(today, 6)));
  const error = schedule.error ?? week.error;
  if (error && !(schedule.data && week.data)) {
    return (
      <LoadError
        error={error}
        onRetry={() => {
          schedule.refetch();
          week.refetch();
        }}
      />
    );
  }
  if (!schedule.data || !week.data) return <ItemsLoading label="Carregando os jogos de hoje" />;
  // Sem quadra não há jogo nem ocupação, e o checklist já pede a primeira.
  if (schedule.data.courts.length === 0) return null;
  return (
    <>
      {arena.can("reservations.read") && <Waiting arena={arena} />}
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Games
          arena={arena}
          today={today}
          games={schedule.data.reservations}
          now={schedule.dataUpdatedAt}
        />
        <Week arena={arena} today={today} days={week.data} />
      </div>
      <ReservationPanel arena={arena} />
    </>
  );
}

function Waiting({ arena }: { arena: Arena }) {
  const list = useInfiniteQuery(reservationsQuery(arena.tenant.id, waitingFilters));
  const skipped = useSkippedCount(arena);
  const unpaid = usePendingCount(arena);
  const waiting = list.data?.pages.flatMap((page) => page.items).length ?? 0;
  if (waiting === 0 && skipped === 0 && unpaid === 0) return null;
  return (
    <Alert variant="warning" role="group" aria-label="Precisa de você">
      <TriangleAlertIcon />
      <AlertDescription>
        {waiting > 0 && (
          <Link to={`${arena.base}/reservas?ver=pedidos`} className={linkStyle}>
            {list.hasNextPage
              ? `Mais de ${waiting} pedidos esperando`
              : plural(waiting, "pedido esperando", "pedidos esperando")}
          </Link>
        )}
        {skipped > 0 && (
          <Link to={`${arena.base}/reservas/fixos`} className={linkStyle}>
            {plural(
              skipped,
              "data de horário fixo ficou sem jogo",
              "datas de horário fixo ficaram sem jogo",
            )}
          </Link>
        )}
        {unpaid > 0 && (
          <Link to={`${arena.base}/financeiro/pendencias`} className={linkStyle}>
            {plural(unpaid, "pagamento pendente", "pagamentos pendentes")}
          </Link>
        )}
      </AlertDescription>
    </Alert>
  );
}

function Games({
  arena,
  today,
  games,
  now,
}: {
  arena: Arena;
  today: string;
  games: Reservation[];
  /** A hora da última leitura, que se repete a cada minuto. */
  now: number;
}) {
  const [, open] = useOpenReservation();
  const ahead = games.filter((item) => Date.parse(item.ends_at) > now);
  const over = games.length - ahead.length;
  const more = ahead.length - SHOWN;
  const finished = plural(over, "jogo já terminou", "jogos já terminaram");
  return (
    <Section
      title="Jogos de hoje"
      detail={`${longDay(today)}${ahead.length > 0 && over > 0 ? `. ${finished}.` : ""}`}
      action={
        <Button variant="outline" size="sm" asChild>
          <Link to={`${arena.base}/agenda`}>Abrir a agenda</Link>
        </Button>
      }
    >
      {ahead.length > 0 ? (
        <ul className="border-rule border-b">
          {ahead.slice(0, SHOWN).map((item) => (
            <Game
              key={item.id}
              item={item}
              timezone={arena.context.timezone}
              playing={item.status === "confirmed" && Date.parse(item.starts_at) <= now}
              onOpen={() => open(item.id)}
            />
          ))}
        </ul>
      ) : (
        <p className="border-rule border-t py-4 text-muted-foreground text-sm">
          {over > 0 ? `${finished}. Não há mais nenhum hoje.` : "Nenhum jogo marcado para hoje."}
        </p>
      )}
      {more > 0 && (
        <Link to={`${arena.base}/agenda`} className={`w-fit text-sm ${linkStyle}`}>
          Mais {plural(more, "jogo", "jogos")} na agenda
        </Link>
      )}
    </Section>
  );
}

function Game({
  item,
  timezone,
  playing,
  onOpen,
}: {
  item: Reservation;
  timezone: string;
  playing: boolean;
  onOpen: () => void;
}) {
  const start = clockIn(timezone, item.starts_at);
  const end = `às ${clockIn(timezone, item.ends_at)}`;
  return (
    <li className="relative grid min-h-14 grid-cols-[4rem_minmax(0,1fr)_auto] items-center gap-x-4 border-rule border-t py-2.5 text-sm sm:grid-cols-[7.5rem_minmax(0,1fr)_auto] hover:bg-muted/60">
      <span className="flex gap-x-1 tabular-nums max-sm:flex-col">
        <span>{start}</span>
        <span className="max-sm:text-[13px] max-sm:text-muted-foreground">{end}</span>
      </span>
      <span className="flex min-w-0 flex-col">
        <button
          type="button"
          onClick={onOpen}
          aria-label={`${item.customer.name}, ${start} ${end}`}
          className="truncate rounded-sm text-left font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
        >
          {item.customer.name}
        </button>
        <span className="truncate text-[13px] text-muted-foreground">
          {item.court_name}, {item.modality_name}
        </span>
      </span>
      {/* Confirmada é o normal, e repetir isso em toda linha esconderia o que é diferente. */}
      {playing ? (
        <Badge variant="positive">Jogando</Badge>
      ) : (
        item.status !== "confirmed" && (
          <Badge variant={statusVariants[item.status]}>{statusLabels[item.status]}</Badge>
        )
      )}
    </li>
  );
}

function Week({
  arena,
  today,
  days,
}: {
  arena: Arena;
  today: string;
  days: Schemas["DayOccupancy"][];
}) {
  return (
    <Section title="Ocupação em 7 dias" detail="Do tempo que dá para reservar, quanto já tem jogo.">
      <ul className="border-rule border-b">
        {days.map(({ date, reservations, percent }) => {
          const name = date === today ? "Hoje" : `${shortDay(weekdayOf(date))} ${dayMonth(date)}`;
          const games = plural(reservations, "jogo", "jogos");
          return (
            <li key={date} className="border-rule border-t">
              <Link
                to={`${arena.base}/agenda${date === today ? "" : `?dia=${date}`}`}
                className="grid min-h-11 grid-cols-[4.5rem_minmax(0,1fr)_3.5rem_4rem] items-center gap-x-3 rounded-sm text-sm outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="tabular-nums first-letter:uppercase">{name}</span>
                {percent === null ? (
                  <span className="col-span-2 text-muted-foreground">Fechada</span>
                ) : (
                  <>
                    <span className="h-2 overflow-hidden rounded-full bg-accent">
                      <span
                        className="block h-full rounded-full bg-court"
                        style={{ width: `${percent}%` }}
                      />
                    </span>
                    <span className="text-right font-medium tabular-nums">
                      {percent}%<span className="sr-only"> de ocupação</span>
                    </span>
                  </>
                )}
                <span className="text-right text-muted-foreground tabular-nums">{games}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
