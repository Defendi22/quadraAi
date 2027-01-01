import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@quadraai/ui/components/sheet";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useMutation, useQuery } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { api, call } from "@/api/client";
import { recurringMessagesQuery } from "@/api/notices";
import { asProblem } from "@/api/problem";
import { type RecurringDetail, recurringChanged, recurringQuery } from "@/api/recurring";
import { ConfirmDialog } from "@/components/confirm";
import { Choice, FormAlert, FormField, SubmitButton } from "@/components/form";
import { LoadError } from "@/components/states";
import { contactLink, phoneText } from "@/lib/contact";
import { formatDay, plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { tellCustomer } from "@/lib/notices";
import { everyWeek, skippedAlone, statusLabels, statusVariants } from "@/lib/reservations";
import { clock, clockIn, dateIn, dayMonth, isDate, shortDay, todayIn, weekdayOf } from "@/lib/week";
import type { Arena } from "../../tenant";
import { useOpenReservation } from "../schedule/panels";

/** Um horário fixo: o combinado, as próximas datas e como encerrar. */
export function RecurringSheet({
  arena,
  id,
  onClose,
}: {
  arena: Arena;
  id: string;
  onClose: () => void;
}) {
  const query = useQuery(recurringQuery(arena.tenant.id, id));
  const row = query.data;
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-rule border-b">
          <SheetTitle className="break-words pr-8">
            {row?.customer.name ?? "Horário fixo"}
          </SheetTitle>
          <SheetDescription>{row ? everyWeek(row) : "Carregando"}</SheetDescription>
          {row && (
            <Badge variant={row.active ? "positive" : "neutral"} className="mt-1">
              {row.active ? "Em vigor" : "Encerrado"}
            </Badge>
          )}
        </SheetHeader>
        {row ? (
          <Details arena={arena} row={row} />
        ) : query.error ? (
          <LoadError error={query.error} onRetry={() => query.refetch()} />
        ) : (
          <div className="flex flex-col gap-4 p-4" aria-busy="true">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Details({ arena, row }: { arena: Arena; row: RecurringDetail }) {
  const contact = row.customer.phone && contactLink(row.customer.phone);
  const alone = skippedAlone(row);
  const dismiss = useMutation({
    mutationFn: () =>
      call(
        api.POST("/api/v1/tenants/{tenant_id}/recurring/{recurring_id}/skips/seen", {
          params: { path: { tenant_id: arena.tenant.id, recurring_id: row.id } },
          body: { dates: alone.map((skip) => skip.date) },
        }),
      ),
    onSuccess: (saved) => recurringChanged(arena.tenant.id, saved),
  });
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 text-sm">
        <FormAlert>{dismiss.error && asProblem(dismiss.error).detail}</FormAlert>
        {alone.length > 0 && (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>
              {plural(alone.length, "data ficou", "datas ficaram")} sem jogo. Combine outro horário
              com o cliente e reserve pela agenda.
              {!arena.readOnly && arena.can("reservations.write") && (
                <SubmitButton
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 text-foreground"
                  pending={dismiss.isPending}
                  onClick={() => dismiss.mutate()}
                >
                  Já falei com o cliente
                </SubmitButton>
              )}
            </AlertDescription>
          </Alert>
        )}
        <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-y-2">
          <dt className="text-muted-foreground">Quadra</dt>
          <dd>
            {row.court_name}, {row.modality_name}
          </dd>
          <dt className="text-muted-foreground">Contato</dt>
          <dd>
            {contact ? (
              <a
                href={contact.href}
                target="_blank"
                rel="noreferrer"
                title={contact.label}
                className="underline underline-offset-4"
              >
                {phoneText(row.customer.phone)}
              </a>
            ) : (
              "Sem telefone"
            )}
          </dd>
          <dt className="text-muted-foreground">Primeiro jogo</dt>
          <dd>{formatDay(row.starts_on)}</dd>
          {row.ends_on && (
            <>
              <dt className="text-muted-foreground">Último dia</dt>
              <dd>{formatDay(row.ends_on)}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Preço por jogo</dt>
          <dd className="tabular-nums">{formatMoney(row.price_cents)}</dd>
        </dl>
        <Dates arena={arena} row={row} />
        {arena.can("customers.read") && (
          <Link
            to={`${arena.base}/clientes/${row.customer.id}`}
            className="w-fit underline underline-offset-4"
          >
            Abrir a ficha do cliente
          </Link>
        )}
      </div>
      {row.active && !arena.readOnly && arena.can("reservations.write") && (
        <div className="border-t p-4">
          <Ending arena={arena} row={row} />
        </div>
      )}
    </>
  );
}

/** Jogos e datas puladas na mesma lista, na ordem em que acontecem. */
function Dates({ arena, row }: { arena: Arena; row: RecurringDetail }) {
  const { timezone } = arena.context;
  const [, openReservation] = useOpenReservation();
  const items = [
    ...row.games.map((game) => ({ date: dateIn(timezone, game.starts_at), game })),
    ...row.skipped.map((skip) => ({ date: skip.date, skip })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium">Próximas datas</h3>
      <ol className="border-rule border-b">
        {items.map((item) => {
          const day = `${shortDay(weekdayOf(item.date))} ${dayMonth(item.date)}`;
          if ("skip" in item) {
            return (
              <li
                key={`pulada-${item.date}`}
                className="flex min-h-10 flex-col justify-center border-rule border-t py-2"
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="tabular-nums">{day}</span>
                  <Badge variant={item.skip.seen ? "neutral" : "warning"}>Sem jogo</Badge>
                </span>
                <span className="text-[13px] text-muted-foreground">{item.skip.reason}</span>
              </li>
            );
          }
          const start = clockIn(timezone, item.game.starts_at);
          return (
            <li
              key={item.game.reservation_id}
              className="relative flex min-h-10 items-center justify-between gap-3 border-rule border-t py-2 hover:bg-muted/60"
            >
              <button
                type="button"
                onClick={() => openReservation(item.game.reservation_id)}
                aria-label={`Abrir a reserva de ${day}`}
                className="rounded-sm text-left tabular-nums outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
              >
                {day}
                {/* Só o que foi reagendado sai do horário combinado. */}
                {start !== clock(row.start_minute) && `, às ${start}`}
              </button>
              <Badge variant={statusVariants[item.game.status]}>
                {statusLabels[item.game.status]}
              </Badge>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Ending({ arena, row }: { arena: Arena; row: RecurringDetail }) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<"now" | "date">("now");
  const [date, setDate] = useState("");
  const { timezone } = arena.context;
  const now = Date.now();
  const cancelled = row.games.filter(
    (game) =>
      game.status === "confirmed" &&
      Date.parse(game.starts_at) > now &&
      (when === "now" || (isDate(date) && dateIn(timezone, game.starts_at) > date)),
  ).length;
  const waiting = when === "date" && !isDate(date);
  const messages = useQuery(recurringMessagesQuery(arena.tenant.id, row.id)).data;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setWhen("now");
        setDate("");
      }}
      trigger={
        <Button type="button" variant="outline" className="text-destructive hover:text-destructive">
          Encerrar horário fixo
        </Button>
      }
      title={`Encerrar o horário de ${row.customer.name}?`}
      text={`Os jogos que já aconteceram continuam no histórico. ${tellCustomer(messages, "recurring_ended")}`}
      confirm="Encerrar horário fixo"
      disabled={waiting}
      run={async () => {
        const saved = await call(
          api.POST("/api/v1/tenants/{tenant_id}/recurring/{recurring_id}/end", {
            params: { path: { tenant_id: arena.tenant.id, recurring_id: row.id } },
            body: { ends_on: when === "date" ? date : null },
          }),
        );
        setOpen(false);
        await recurringChanged(arena.tenant.id, saved);
      }}
    >
      <div className="flex flex-col gap-4 text-left text-sm">
        <Choice label="Quando">
          {(ids) => (
            <ToggleGroup
              {...ids}
              type="single"
              variant="outline"
              spacing={1}
              value={when}
              onValueChange={(next) => next && setWhen(next as typeof when)}
            >
              <ToggleGroupItem value="now">Agora</ToggleGroupItem>
              <ToggleGroupItem value="date">Depois de uma data</ToggleGroupItem>
            </ToggleGroup>
          )}
        </Choice>
        {when === "date" && (
          <FormField label="Último dia">
            {(control) => (
              <Input
                {...control}
                type="date"
                className="w-44"
                min={todayIn(timezone)}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            )}
          </FormField>
        )}
        <p aria-live="polite">
          {waiting
            ? "Escolha a data para ver quantos jogos saem da agenda."
            : cancelled === 0
              ? "Nenhum jogo marcado é cancelado."
              : `${plural(cancelled, "jogo marcado é cancelado", "jogos marcados são cancelados")} e a quadra fica livre.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}
