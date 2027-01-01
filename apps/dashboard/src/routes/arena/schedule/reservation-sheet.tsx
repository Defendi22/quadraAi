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
import { Textarea } from "@quadraai/ui/components/textarea";
import { useMutation, useQuery } from "@tanstack/react-query";
import { MessageCircleIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Link } from "react-router";
import { api, call, type Schemas } from "@/api/client";
import { messagesQuery } from "@/api/notices";
import { asProblem } from "@/api/problem";
import { type ReservationDetail, reservationChanged, reservationQuery } from "@/api/reservations";
import { ConfirmDialog } from "@/components/confirm";
import { FormAlert, FormField, SubmitButton } from "@/components/form";
import { LoadError } from "@/components/states";
import { contactLink, phoneText } from "@/lib/contact";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { emailText, tellCustomer } from "@/lib/notices";
import { historyText, sourceLabels, statusLabels, statusVariants } from "@/lib/reservations";
import { clockIn, dateIn, dayMonth, longDay } from "@/lib/week";
import type { Arena } from "../../tenant";
import { Money, useAccount } from "./money";

type Action = ReservationDetail["actions"][number];

/** Tudo sobre uma reserva e o que dá para fazer com ela agora. */
export function ReservationSheet({
  arena,
  id,
  onClose,
  onReschedule,
}: {
  arena: Arena;
  id: string;
  onClose: () => void;
  onReschedule: (reservation: ReservationDetail) => void;
}) {
  const query = useQuery(reservationQuery(arena.tenant.id, id));
  const row = query.data;
  const { timezone } = arena.context;
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-rule border-b">
          <SheetTitle className="break-words pr-8">{row?.customer.name ?? "Reserva"}</SheetTitle>
          <SheetDescription>
            {row
              ? `${longDay(dateIn(timezone, row.starts_at))}, das ${clockIn(timezone, row.starts_at)} às ${clockIn(timezone, row.ends_at)}`
              : "Carregando"}
          </SheetDescription>
          {row && (
            <Badge variant={statusVariants[row.status]} className="mt-1">
              {statusLabels[row.status]}
            </Badge>
          )}
        </SheetHeader>
        {row ? (
          <Details key={row.id} arena={arena} row={row} onReschedule={() => onReschedule(row)} />
        ) : query.error ? (
          <LoadError error={query.error} onRetry={() => query.refetch()} />
        ) : (
          <div className="flex flex-col gap-4 p-4" aria-busy="true">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Details({
  arena,
  row,
  onReschedule,
}: {
  arena: Arena;
  row: ReservationDetail;
  onReschedule: () => void;
}) {
  const { timezone } = arena.context;
  const contact = row.customer.phone && contactLink(row.customer.phone);
  const pending = row.status === "pending_approval";
  const facts: [string, ReactNode][] = [
    ["Quadra", `${row.court_name}, ${row.modality_name}`],
    [
      "Contato",
      contact ? (
        <a
          key="contact"
          href={contact.href}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-4"
          title={contact.label}
        >
          {phoneText(row.customer.phone)}
        </a>
      ) : (
        "Sem telefone"
      ),
    ],
    ...(pending && row.expires_at
      ? [["Responder até", formatDay(timezone, row.expires_at)] as [string, string]]
      : []),
    [
      "Origem",
      row.recurring_id ? (
        <Link
          key="source"
          to={`${arena.base}/reservas/fixos?fixo=${row.recurring_id}`}
          className="underline underline-offset-4"
        >
          {sourceLabels[row.source]}
        </Link>
      ) : (
        sourceLabels[row.source]
      ),
    ],
    ["Código", <span key="code">{row.code}</span>],
    ...(row.status === "confirmed"
      ? [["Cancela sozinho até", formatDay(timezone, row.free_cancel_until)] as [string, string]]
      : []),
    ...(row.cancel_reason ? [["Motivo", row.cancel_reason] as [string, string]] : []),
    ...(row.customer_notes ? [["Recado do cliente", row.customer_notes] as [string, string]] : []),
  ];
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 text-sm">
        <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-y-2">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <Money arena={arena} row={row} />
        <CustomerMessages arena={arena} row={row} />
        <Notes arena={arena} row={row} />
        {arena.can("customers.read") && (
          <Link
            to={`${arena.base}/clientes/${row.customer.id}`}
            className="w-fit underline underline-offset-4"
          >
            Abrir a ficha do cliente
          </Link>
        )}
        <section className="flex flex-col gap-2">
          <h3 className="font-medium">Histórico</h3>
          <ol className="flex flex-col gap-2 text-[13px]">
            {row.history.map((item) => (
              <li key={item.created_at + item.to_status} className="flex flex-col">
                <span>
                  {historyText(item)}
                  {item.previous_starts_at && (
                    <span className="text-muted-foreground">
                      , antes {formatDay(timezone, item.previous_starts_at)}
                      {item.previous_court_name !== row.court_name &&
                        `, ${item.previous_court_name}`}
                    </span>
                  )}
                </span>
                <span className="text-muted-foreground">
                  {formatDateTime(item.created_at)},{" "}
                  {item.actor_kind === "customer"
                    ? "pelo cliente"
                    : item.actor_kind === "system"
                      ? "automático"
                      : (item.actor_name ?? "equipe")}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
      {!arena.readOnly && row.actions.length > 0 && (
        <Actions arena={arena} row={row} onReschedule={onReschedule} />
      )}
    </>
  );
}

/** O que o cliente já recebeu, e a mensagem pronta para quem a equipe avisa. */
function CustomerMessages({ arena, row }: { arena: Arena; row: ReservationDetail }) {
  const messages = useQuery(messagesQuery(arena.tenant.id, row.id)).data;
  const items = messages?.items ?? [];
  // Só enquanto ainda há o que avisar: em um jogo que já passou, a frase não ajudaria.
  const unreachable = messages?.sends.length === 0 && items.length === 0 && row.actions.length > 0;
  if (items.length === 0 && !row.whatsapp_url) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium">Mensagens ao cliente</h3>
      {messages?.address && (
        <p className="break-words text-[13px] text-muted-foreground">Para {messages.address}</p>
      )}
      {items.length > 0 && (
        <ul className="flex flex-col gap-1 text-[13px]">
          {items.map((item) => {
            const { name, result } = emailText(item, arena.context.timezone);
            return (
              <li key={item.event + item.created_at}>
                {name} <span className="text-muted-foreground">por e-mail, {result}</span>
              </li>
            );
          })}
        </ul>
      )}
      {unreachable && (
        <p className="text-[13px] text-muted-foreground">Este cliente não recebe e-mail.</p>
      )}
      {row.whatsapp_url && (
        <Button variant="outline" className="w-fit" asChild>
          <a href={row.whatsapp_url} target="_blank" rel="noreferrer">
            <MessageCircleIcon data-icon="inline-start" />
            Escrever no WhatsApp
          </a>
        </Button>
      )}
    </section>
  );
}

const formatDay = (timezone: string, iso: string) =>
  `${dayMonth(dateIn(timezone, iso))} às ${clockIn(timezone, iso)}`;

function Notes({ arena, row }: { arena: Arena; row: ReservationDetail }) {
  const [text, setText] = useState(row.internal_notes ?? "");
  const save = useMutation({
    mutationFn: () =>
      call(
        api.PATCH("/api/v1/tenants/{tenant_id}/reservations/{reservation_id}", {
          params: { path: { tenant_id: arena.tenant.id, reservation_id: row.id } },
          body: { version: row.version, internal_notes: text.trim() || null },
        }),
      ),
    onSuccess: (saved) => reservationChanged(arena.tenant.id, saved),
  });
  if (arena.readOnly || !arena.can("reservations.write")) {
    return row.internal_notes ? <p>{row.internal_notes}</p> : null;
  }
  const changed = text.trim() !== (row.internal_notes ?? "");
  return (
    <div className="flex flex-col gap-2">
      <FormField label="Anotação da equipe" hint="O cliente não vê.">
        {(control) => (
          <Textarea
            {...control}
            rows={2}
            maxLength={1000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </FormField>
      <FormAlert>{save.error && asProblem(save.error).detail}</FormAlert>
      {changed && (
        <SubmitButton
          type="button"
          variant="outline"
          className="w-fit"
          pending={save.isPending}
          onClick={() => save.mutate()}
        >
          Salvar anotação
        </SubmitButton>
      )}
    </div>
  );
}

function Actions({
  arena,
  row,
  onReschedule,
}: {
  arena: Arena;
  row: ReservationDetail;
  onReschedule: () => void;
}) {
  const [asking, setAsking] = useState<"cancel" | "reject">();
  const [reason, setReason] = useState("");
  const reasonId = useId();
  const messages = useQuery(messagesQuery(arena.tenant.id, row.id)).data;
  const received = useAccount(arena, row.id).data?.net_cents ?? 0;
  const params = { path: { tenant_id: arena.tenant.id, reservation_id: row.id } };
  const base = "/api/v1/tenants/{tenant_id}/reservations/{reservation_id}";
  const run = async (pending: Promise<Schemas["ReservationDetail"]>) => {
    try {
      const saved = await pending;
      setAsking(undefined);
      await reservationChanged(arena.tenant.id, saved);
    } catch (error) {
      // Outra pessoa respondeu antes: a tela passa a mostrar a situação atual.
      if (asProblem(error).status === 409) await reservationChanged(arena.tenant.id);
      throw error;
    }
  };
  const simple = useMutation({
    mutationFn: (action: "approve" | "no_show" | "attended") =>
      run(
        call(
          action === "approve"
            ? api.POST(`${base}/approve`, { params })
            : action === "no_show"
              ? api.POST(`${base}/no-show`, { params })
              : api.POST(`${base}/attended`, { params }),
        ),
      ),
  });
  const button = (action: Action): ReactNode => {
    switch (action) {
      case "approve":
      case "attended":
      case "no_show":
        return (
          <SubmitButton
            key={action}
            type="button"
            variant={action === "no_show" ? "outline" : "default"}
            pending={simple.isPending && simple.variables === action}
            onClick={() => !simple.isPending && simple.mutate(action)}
          >
            {{ approve: "Aprovar", attended: "Compareceu", no_show: "Não apareceu" }[action]}
          </SubmitButton>
        );
      case "reschedule":
        return (
          <Button key={action} type="button" variant="outline" onClick={onReschedule}>
            Reagendar
          </Button>
        );
      default:
        return (
          <Button
            key={action}
            type="button"
            variant="outline"
            className="text-destructive hover:text-destructive"
            onClick={() => {
              setReason("");
              setAsking(action);
            }}
          >
            {action === "reject" ? "Recusar" : "Cancelar reserva"}
          </Button>
        );
    }
  };
  // Recusar já encerra um pedido. Oferecer os dois confundiria.
  const actions = row.actions.filter(
    (item) => item !== "cancel" || !row.actions.includes("reject"),
  );
  const cancelling = asking === "cancel";
  return (
    <div className="flex flex-col gap-3 border-t p-4">
      <FormAlert>{simple.error && asProblem(simple.error).detail}</FormAlert>
      <div className="flex flex-wrap gap-2">{actions.map(button)}</div>
      <ConfirmDialog
        open={asking !== undefined}
        onOpenChange={(open) => !open && setAsking(undefined)}
        title={cancelling ? "Cancelar esta reserva?" : "Recusar este pedido?"}
        text={
          <>
            O horário volta a ficar livre na hora.{" "}
            {tellCustomer(messages, cancelling ? "cancelled" : "rejected")}
            {cancelling && received > 0 && (
              <span className="mt-2 block">
                Esta reserva já recebeu {formatMoney(received)}. Depois de cancelar, registre a
                devolução ou marque que a arena fica com o valor.
              </span>
            )}
          </>
        }
        confirm={cancelling ? "Cancelar reserva" : "Recusar pedido"}
        disabled={cancelling && reason.trim().length < 2}
        run={() =>
          run(
            call(
              cancelling
                ? api.POST(`${base}/cancel`, { params, body: { reason: reason.trim() } })
                : api.POST(`${base}/reject`, { params, body: { reason: reason.trim() || null } }),
            ),
          )
        }
      >
        <div className="flex flex-col gap-2 text-left text-sm">
          <label htmlFor={reasonId} className="font-medium">
            {cancelling ? "Motivo" : "Motivo (opcional)"}
          </label>
          <Input
            id={reasonId}
            value={reason}
            maxLength={300}
            autoComplete="off"
            placeholder={cancelling ? "Chuva, pedido do cliente" : "Quadra em manutenção"}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
      </ConfirmDialog>
    </div>
  );
}
