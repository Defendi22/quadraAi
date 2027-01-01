import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@quadraai/ui/components/dialog";
import { FieldGroup } from "@quadraai/ui/components/field";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type Account, accountChanged, type Method } from "@/api/payments";
import { paymentMethodsQuery } from "@/api/settings";
import {
  applyProblem,
  Choice,
  FormAlert,
  MoneyField,
  SubmitButton,
  TextField,
} from "@/components/form";
import { newAttemptKey } from "@/lib/attempt-key";
import { methodLabels } from "@/lib/labels";
import { formatMoney, moneyText, parseMoney } from "@/lib/money";
import { isDate, todayIn } from "@/lib/week";
import type { Arena } from "../../tenant";

const schema = z.object({
  amount_cents: z
    .string()
    .refine((text) => (parseMoney(text) ?? 0) > 0, "Escreva um valor como 50 ou 50,50."),
  method: z.string().min(1, "Escolha a forma de pagamento."),
  paid_on: z.string().refine(isDate, "Escolha o dia."),
});

const every = Object.keys(methodLabels) as Method[];

/** Registra um valor que entrou ou saiu. O valor sugerido é o que falta agora. */
export function PaymentForm({
  arena,
  account,
  kind,
  preferred,
  onClose,
}: {
  arena: Arena;
  account: Account;
  kind: "payment" | "refund";
  /** A forma que o cliente escolheu ao reservar. */
  preferred: string | null;
  onClose: () => void;
}) {
  const receiving = kind === "payment";
  const limit = receiving ? account.missing_cents : account.net_cents;
  const suggested = account.due === (receiving ? "deposit" : "refund") ? account.due_cents : limit;
  const today = todayIn(arena.context.timezone);
  const accepted = useQuery(paymentMethodsQuery(arena.tenant.id));
  const active = accepted.data?.methods.filter((item) => item.is_active).map((item) => item.method);
  const last = account.entries.findLast((item) => item.kind === "payment" && !item.voided_at);
  const wanted = receiving ? (account.due === "deposit" ? "pix" : preferred) : last?.method;
  // Dá para devolver pela forma em que entrou, mesmo que a arena tenha deixado de aceitá-la.
  const methods = every.filter(
    (item) => !active?.length || active.includes(item) || (!receiving && item === last?.method),
  );
  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      amount_cents: moneyText(suggested),
      method: every.find((item) => item === wanted) ?? "",
      paid_on: today,
    },
  });
  // Repetir o mesmo envio não lança duas vezes. Mudar um dado é outro lançamento.
  const attempt = useRef({ body: "", key: "" });
  const save = handleSubmit(async (values) => {
    const body = {
      method: values.method as Method,
      amount_cents: parseMoney(values.amount_cents) ?? 0,
      paid_on: values.paid_on,
    };
    const text = JSON.stringify(body);
    if (attempt.current.body !== text) {
      attempt.current = { body: text, key: newAttemptKey() };
    }
    const params = {
      path: { tenant_id: arena.tenant.id, reservation_id: account.reservation_id },
      header: { "Idempotency-Key": attempt.current.key },
    };
    const url = "/api/v1/tenants/{tenant_id}/reservations/{reservation_id}";
    try {
      const saved = await call(
        receiving
          ? api.POST(`${url}/payments`, { params, body })
          : api.POST(`${url}/refunds`, { params, body }),
      );
      await accountChanged(arena.tenant.id, saved);
      onClose();
    } catch (error) {
      applyProblem(error, setError, ["amount_cents", "method", "paid_on"]);
    }
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <form noValidate onSubmit={save} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>{receiving ? "Registrar pagamento" : "Registrar devolução"}</DialogTitle>
            <DialogDescription>
              {receiving
                ? `Anote o que já entrou. Falta receber ${formatMoney(limit)}.`
                : `Anote o que já foi devolvido. A arena tem ${formatMoney(limit)} desta reserva.`}
            </DialogDescription>
          </DialogHeader>
          <FieldGroup className="gap-5">
            <MoneyField
              label="Valor"
              field={register("amount_cents")}
              error={errors.amount_cents?.message}
            />
            <Controller
              control={control}
              name="method"
              render={({ field }) => (
                <Choice label="Forma" error={errors.method?.message}>
                  {(ids) => (
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      spacing={1}
                      className="flex-wrap"
                      {...ids}
                      value={field.value}
                      onValueChange={(next) => next && field.onChange(next)}
                    >
                      {methods.map((item) => (
                        <ToggleGroupItem key={item} value={item}>
                          {methodLabels[item]}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  )}
                </Choice>
              )}
            />
            <TextField
              label={receiving ? "Recebido em" : "Devolvido em"}
              type="date"
              max={today}
              className="max-w-48"
              field={register("paid_on")}
              error={errors.paid_on?.message}
            />
          </FieldGroup>
          <FormAlert>{errors.root?.message}</FormAlert>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Voltar
              </Button>
            </DialogClose>
            <SubmitButton pending={isSubmitting}>Registrar</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
