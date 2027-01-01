import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { type ReactNode, useId, useState } from "react";
import { api, call } from "@/api/client";
import { type Account, accountChanged, accountQuery, type Entry } from "@/api/payments";
import { asProblem } from "@/api/problem";
import type { ReservationDetail } from "@/api/reservations";
import { ConfirmDialog } from "@/components/confirm";
import { FormAlert, SubmitButton } from "@/components/form";
import { formatDate } from "@/lib/format";
import { methodLabels } from "@/lib/labels";
import { formatMoney } from "@/lib/money";
import { canSeePayments, dueLabels } from "@/lib/payments";
import { dayMonth } from "@/lib/week";
import type { Arena } from "../../tenant";
import { PriceLines } from "./booking-sheet";
import { PaymentForm } from "./payment-form";

export const useAccount = (arena: Arena, reservationId: string) =>
  useQuery({ ...accountQuery(arena.tenant.id, reservationId), enabled: canSeePayments(arena) });

const situations = {
  unpaid: ["neutral", "Não pago"],
  partial: ["warning", "Pago em parte"],
  paid: ["positive", "Pago"],
  refunded: ["neutral", "Devolvido"],
} as const;

/** O preço da reserva e, para quem cuida do dinheiro, o que entrou e o que falta. */
export function Money({ arena, row }: { arena: Arena; row: ReservationDetail }) {
  const id = useId();
  const query = useAccount(arena, row.id);
  const account = query.data;
  // Reserva de graça, ou que acabou antes de alguém pagar, não tem conta para acompanhar.
  const empty = !account?.entries.length && account?.missing_cents === 0;
  // Na cancelada, "pago em parte" não diz nada: o que importa é o que falta devolver.
  const settled = row.status !== "cancelled" || account?.situation === "refunded";
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-lg bg-muted p-3">
      <div className="flex items-center justify-between gap-3">
        <h3 id={id} className="font-medium">
          Pagamento
        </h3>
        {account && !empty && settled && (
          <Badge variant={situations[account.situation][0]}>
            {situations[account.situation][1]}
          </Badge>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <Line label="Total" value={row.total_cents} strong />
        <PriceLines lines={row.price_lines} />
      </div>
      {row.deposit_cents > 0 && <Line label="Sinal combinado" value={row.deposit_cents} top />}
      {canSeePayments(arena) &&
        (account ? (
          !empty && <Balance arena={arena} row={row} account={account} />
        ) : query.error ? (
          <p role="alert" className="border-t pt-3">
            Não deu para carregar os pagamentos.{" "}
            <button
              type="button"
              className="underline underline-offset-4"
              onClick={() => query.refetch()}
            >
              Tentar de novo
            </button>
          </p>
        ) : (
          <Skeleton className="h-16 w-full" />
        ))}
    </section>
  );
}

function Line({
  label,
  value,
  strong,
  top,
}: {
  label: string;
  value: number;
  strong?: boolean;
  top?: boolean;
}) {
  return (
    <p className={cn("flex items-baseline justify-between gap-3", top && "border-t pt-3")}>
      <span>{label}</span>
      <span className={cn("tabular-nums", strong && "text-xl")}>{formatMoney(value)}</span>
    </p>
  );
}

function Balance({
  arena,
  row,
  account,
}: {
  arena: Arena;
  row: ReservationDetail;
  account: Account;
}) {
  const [form, setForm] = useState<"payment" | "refund">();
  const [wrong, setWrong] = useState<Entry>();
  const cancelled = row.status === "cancelled";
  const { due } = account;
  const canRefund = !arena.readOnly && arena.can("payments.refund");
  const canReceive = !arena.readOnly && arena.can("payments.record") && account.missing_cents > 0;
  const close = useMutation({
    mutationFn: async (closed: boolean) =>
      accountChanged(
        arena.tenant.id,
        await call(
          api.POST("/api/v1/tenants/{tenant_id}/reservations/{reservation_id}/account", {
            params: { path: { tenant_id: arena.tenant.id, reservation_id: row.id } },
            body: { closed },
          }),
        ),
      ),
  });
  const receive = canReceive && (
    <Button
      key="receive"
      type="button"
      size="sm"
      variant={cancelled ? "ghost" : "outline"}
      onClick={() => setForm("payment")}
    >
      Registrar pagamento
    </Button>
  );
  const buttons: ReactNode[] = [
    !cancelled && receive,
    canRefund && account.net_cents > 0 && (
      <Button
        key="refund"
        type="button"
        size="sm"
        variant="outline"
        onClick={() => setForm("refund")}
      >
        Registrar devolução
      </Button>
    ),
    canRefund && (due || account.closed_at) && (
      <SubmitButton
        key="close"
        type="button"
        size="sm"
        variant="ghost"
        pending={close.isPending}
        onClick={() => close.mutate(!account.closed_at)}
      >
        {account.closed_at
          ? "Voltar às pendências"
          : due === "refund"
            ? "Ficar com o valor"
            : due === "deposit"
              ? "Dispensar o sinal"
              : "Não cobrar mais"}
      </SubmitButton>
    ),
    // Na cancelada é raro: o PIX que chegou antes do cancelamento e ninguém tinha registrado.
    cancelled && receive,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-3 border-t pt-3">
      {account.entries.length > 0 && (
        <ul aria-label="Lançamentos" className="flex flex-col gap-3">
          {account.entries.map((entry) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              onVoid={entry.can_void && !arena.readOnly ? () => setWrong(entry) : undefined}
            />
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-1">
        {due ? (
          <p className="flex items-baseline justify-between gap-3 font-medium">
            <span>{dueLabels[due].one}</span>
            <span className="tabular-nums">{formatMoney(account.due_cents)}</span>
          </p>
        ) : (
          !cancelled &&
          account.missing_cents > 0 && <Line label="Falta" value={account.missing_cents} />
        )}
        {cancelled && due === "refund" && (
          <p className="text-muted-foreground">
            {account.cancelled_late
              ? "Cancelada depois do prazo combinado com o cliente."
              : "Cancelada dentro do prazo combinado com o cliente."}
          </p>
        )}
        {account.closed_at && (
          <p className="text-muted-foreground">
            Fora das pendências desde {formatDate(account.closed_at)}.
          </p>
        )}
      </div>
      <FormAlert>{close.error && asProblem(close.error).detail}</FormAlert>
      {buttons.length > 0 && <div className="flex flex-wrap gap-2">{buttons}</div>}
      {form && (
        <PaymentForm
          arena={arena}
          account={account}
          kind={form}
          preferred={row.payment_method}
          onClose={() => setForm(undefined)}
        />
      )}
      <VoidDialog arena={arena} entry={wrong} onClose={() => setWrong(undefined)} />
    </div>
  );
}

function EntryRow({ entry, onVoid }: { entry: Entry; onVoid?: () => void }) {
  const refund = entry.kind === "refund";
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
      <span className={cn(entry.voided_at && "text-muted-foreground line-through")}>
        {refund ? "Devolução, " : ""}
        {methodLabels[entry.method]}
      </span>
      <span
        className={cn(
          "text-right tabular-nums",
          entry.voided_at && "text-muted-foreground line-through",
        )}
      >
        {refund && "−"}
        {formatMoney(entry.amount_cents)}
      </span>
      <span className="text-[13px] text-muted-foreground">
        {dayMonth(entry.paid_on)}
        {entry.recorded_by && `, por ${entry.recorded_by}`}
        {entry.voided_at && (
          <span className="block break-words">
            Cancelado{entry.voided_by && ` por ${entry.voided_by}`}
            {entry.void_reason && `: ${entry.void_reason}`}
          </span>
        )}
      </span>
      {onVoid && (
        <button
          type="button"
          onClick={onVoid}
          aria-label={`Cancelar o lançamento de ${formatMoney(entry.amount_cents)} em ${methodLabels[entry.method]}`}
          className="self-start rounded-sm py-0.5 text-[13px] underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          Cancelar
        </button>
      )}
    </li>
  );
}

function VoidDialog({
  arena,
  entry,
  onClose,
}: {
  arena: Arena;
  entry: Entry | undefined;
  onClose: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState("");
  const leave = () => {
    setReason("");
    onClose();
  };
  return (
    <ConfirmDialog
      open={entry !== undefined}
      onOpenChange={(open) => !open && leave()}
      title="Cancelar este lançamento?"
      text="Ele deixa de contar no saldo e no caixa, e continua na lista com o motivo. Nenhum dinheiro é movimentado."
      confirm="Cancelar lançamento"
      disabled={reason.trim().length < 2}
      run={async () => {
        if (!entry) return;
        const saved = await call(
          api.POST("/api/v1/tenants/{tenant_id}/payments/{payment_id}/void", {
            params: { path: { tenant_id: arena.tenant.id, payment_id: entry.id } },
            body: { reason: reason.trim() },
          }),
        );
        await accountChanged(arena.tenant.id, saved);
        leave();
      }}
    >
      <div className="flex flex-col gap-2 text-left text-sm">
        <label htmlFor={id} className="font-medium">
          Motivo
        </label>
        <Input
          id={id}
          value={reason}
          maxLength={300}
          autoComplete="off"
          placeholder="Valor digitado errado"
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
    </ConfirmDialog>
  );
}
