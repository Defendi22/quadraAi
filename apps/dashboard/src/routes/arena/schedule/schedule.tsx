import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { courtsQuery, modalitiesQuery } from "@/api/arena";
import { type BlockedPeriod, type Schedule, scheduleQuery } from "@/api/reservations";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { plural } from "@/lib/format";
import { useTitle } from "@/lib/use-title";
import {
  addDays,
  dayMonth,
  isDate,
  longDay,
  mondayOf,
  shortDay,
  todayIn,
  weekdayOf,
} from "@/lib/week";
import { useArena } from "../../tenant";
import { SkippedLink } from "../reservations/skipped";
import { BlockDetails, BlockSheet } from "./block-sheet";
import { BookingSheet, type BookingStart } from "./booking-sheet";
import { type Column, Legend, TimeGrid } from "./grid";
import { ReservationPanel, useOpenReservation } from "./panels";

/** O que já ocupa as quadras e onde ainda cabe um jogo. */
export function SchedulePage() {
  useTitle("Agenda");
  const arena = useArena();
  const tenantId = arena.tenant.id;
  const [params, setParams] = useSearchParams();
  const [, openReservation] = useOpenReservation();
  const [booking, setBooking] = useState<BookingStart>();
  const [blocking, setBlocking] = useState(false);
  const [block, setBlock] = useState<BlockedPeriod>();

  const today = todayIn(arena.context.timezone);
  const asked = params.get("dia");
  const day = isDate(asked) ? asked : today;
  const past = day < today;
  const weekly = params.get("ver") === "semana";
  const courts = useQuery(courtsQuery(tenantId));
  const canWrite = !arena.readOnly && arena.can("reservations.write");
  const modalities = useQuery({ ...modalitiesQuery(tenantId), enabled: canWrite });
  const court = courts.data?.find((item) => item.id === params.get("quadra")) ?? courts.data?.[0];
  const from = weekly ? mondayOf(day) : day;
  const to = weekly ? addDays(from, 6) : day;
  const schedule = useQuery({
    ...scheduleQuery(tenantId, from, to, weekly ? court?.id : undefined),
    enabled: !weekly || !!court,
  });

  const show = (changes: Record<string, string>) =>
    setParams(
      (current) => {
        for (const [name, value] of Object.entries(changes)) {
          if (value) current.set(name, value);
          else current.delete(name);
        }
        return current;
      },
      { replace: true },
    );
  const goTo = (date: string) => show({ dia: date === today ? "" : date });
  const error = courts.error ?? schedule.error;
  if (error && !(courts.data && schedule.data)) {
    return (
      <LoadError
        error={error}
        onRetry={() => {
          courts.refetch();
          schedule.refetch();
        }}
      />
    );
  }
  if (courts.data?.length === 0) {
    return (
      <Page title="Agenda">
        <Message
          title="A agenda começa pela primeira quadra"
          action={
            arena.can("courts.manage") && (
              <Button asChild>
                <Link to={`${arena.base}/quadras/nova`}>Cadastrar quadra</Link>
              </Button>
            )
          }
        >
          Cada quadra vira uma coluna aqui, com os jogos, os bloqueios e os horários livres.
        </Message>
      </Page>
    );
  }
  const data = schedule.data;
  const columns: Column[] = !data
    ? []
    : weekly
      ? Array.from({ length: 7 }, (_, index) => {
          const date = addDays(from, index);
          const name = shortDay(weekdayOf(date));
          return {
            key: date,
            title: name.charAt(0).toUpperCase() + name.slice(1),
            detail: date === today ? `${dayMonth(date)}, hoje` : dayMonth(date),
            courtId: court?.id ?? "",
            date,
            closed: date < today || court?.status !== "active",
          };
        })
      : data.courts.map((item) => ({
          key: item.id,
          title: item.name,
          detail:
            item.status === "active"
              ? undefined
              : item.status === "maintenance"
                ? "em manutenção"
                : "fora de uso",
          courtId: item.id,
          date: day,
          closed: day < today || item.status !== "active",
        }));

  return (
    <Page
      wide
      title="Agenda"
      summary={
        <>
          {weekly ? `Semana de ${dayMonth(from)} a ${dayMonth(to)}` : longDay(day)}
          {data && (
            <Totals data={data} base={arena.base} canList={arena.can("reservations.read")} />
          )}
          {arena.can("reservations.read") && (
            <SkippedLink
              arena={arena}
              className="font-medium text-warning-ink underline underline-offset-4"
            />
          )}
        </>
      }
      actions={
        canWrite && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setBlocking(true)}>
              Bloquear
            </Button>
            <Button onClick={() => setBooking({ date: past ? today : day })}>
              <PlusIcon data-icon="inline-start" />
              Nova reserva
            </Button>
          </div>
        )
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label={weekly ? "Semana anterior" : "Dia anterior"}
            onClick={() => goTo(addDays(day, weekly ? -7 : -1))}
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={weekly ? "Próxima semana" : "Próximo dia"}
            onClick={() => goTo(addDays(day, weekly ? 7 : 1))}
          >
            <ChevronRightIcon />
          </Button>
          <Input
            type="date"
            aria-label="Ir para o dia"
            className="w-38"
            value={day}
            onChange={(event) => isDate(event.target.value) && goTo(event.target.value)}
          />
          {day !== today && (
            <Button variant="ghost" onClick={() => goTo(today)}>
              Hoje
            </Button>
          )}
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={1}
          aria-label="Período"
          value={weekly ? "semana" : "dia"}
          onValueChange={(next) => next && show({ ver: next === "dia" ? "" : next })}
        >
          <ToggleGroupItem value="dia">Dia</ToggleGroupItem>
          <ToggleGroupItem value="semana">Semana</ToggleGroupItem>
        </ToggleGroup>
        {weekly && courts.data && courts.data.length > 1 && (
          <NativeSelect
            aria-label="Quadra"
            value={court?.id}
            onChange={(event) => show({ quadra: event.target.value })}
          >
            {courts.data.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {data && <Legend data={data} className="ml-auto hidden xl:flex" />}
      </div>
      {data ? (
        <>
          <TimeGrid
            label={weekly ? `Semana da ${court?.name}` : `Agenda de ${longDay(day)}`}
            columns={columns}
            focus={day}
            data={data}
            onPick={
              canWrite
                ? (column, minute) =>
                    setBooking({ courtId: column.courtId, date: column.date, minute })
                : undefined
            }
            onReservation={openReservation}
            onBlock={setBlock}
          />
          <Legend data={data} className="flex xl:hidden" />
        </>
      ) : (
        <div aria-busy="true">
          <span className="sr-only">Carregando a agenda</span>
          <Skeleton className="h-[60dvh] w-full" />
        </div>
      )}
      <ReservationPanel arena={arena} />
      {booking && courts.data && modalities.data && (
        <BookingSheet
          arena={arena}
          courts={courts.data}
          modalities={modalities.data}
          start={booking}
          onClose={() => setBooking(undefined)}
          onSaved={() => setBooking(undefined)}
        />
      )}
      {blocking && courts.data && (
        <BlockSheet
          arena={arena}
          courts={courts.data}
          day={past ? today : day}
          onClose={() => setBlocking(false)}
        />
      )}
      {block && (
        <BlockDetails
          arena={arena}
          block={block}
          courtName={courts.data?.find((item) => item.id === block.court_id)?.name ?? "Quadra"}
          onClose={() => setBlock(undefined)}
        />
      )}
    </Page>
  );
}

/** O que há no período e, primeiro, o que espera uma resposta da equipe. */
function Totals({ data, base, canList }: { data: Schedule; base: string; canList: boolean }) {
  const waiting = data.reservations.filter((item) => item.status === "pending_approval").length;
  const text = plural(waiting, "pedido esperando resposta", "pedidos esperando resposta");
  return (
    <>
      : {plural(data.reservations.length, "reserva", "reservas")}
      {waiting > 0 && (
        <>
          , com{" "}
          {canList ? (
            <Link
              to={`${base}/reservas?ver=pedidos`}
              className="font-medium text-warning-ink underline underline-offset-4"
            >
              {text}
            </Link>
          ) : (
            text
          )}
        </>
      )}
      .
    </>
  );
}
