import { zodResolver } from "@hookform/resolvers/zod";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { Court, Modality } from "@/api/arena";
import { api, call, type Schemas } from "@/api/client";
import { asProblem } from "@/api/problem";
import { type RecurringDetail, recurringChanged, recurringPreviewQuery } from "@/api/recurring";
import { applyProblem, FormAlert, TextField } from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { newAttemptKey } from "@/lib/attempt-key";
import { plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { dayMonth, isDate, shortDay, todayIn, weekdayOf } from "@/lib/week";
import type { Arena } from "../../tenant";
import { PriceLines } from "../schedule/booking-sheet";
import {
  CustomerPicker,
  checkPerson,
  nobody,
  personBody,
  personFields,
} from "../schedule/customer-picker";
import { firstCourt, SlotFields, slotFields, useSlotFields } from "../schedule/slot-fields";

const schema = z
  .object({
    ...personFields,
    ...slotFields,
    ends_on: z.string().refine((text) => !text || isDate(text), { message: "Confira a data." }),
  })
  .superRefine(checkPerson);

/** O mesmo jogo toda semana. As datas em conflito aparecem antes de confirmar. */
export function NewRecurringSheet({
  arena,
  courts,
  modalities,
  onClose,
  onSaved,
}: {
  arena: Arena;
  courts: Court[];
  modalities: Modality[];
  onClose: () => void;
  onSaved: (saved: RecurringDetail) => void;
}) {
  const tenantId = arena.tenant.id;
  const { timezone } = arena.context;
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      ...nobody,
      ...firstCourt(courts, modalities),
      date: todayIn(timezone),
      time: "",
      duration: 0,
      ends_on: "",
    },
  });
  const values = form.watch();
  const slot = useSlotFields({ tenantId, timezone, form, courts, modalities });
  const body: Schemas["RecurringSlot"] = {
    court_id: values.court_id,
    modality_id: values.modality_id,
    starts_on: values.date,
    start_minute: slot.minute ?? 0,
    duration_minutes: values.duration,
    ends_on: isDate(values.ends_on) ? values.ends_on : null,
  };
  const preview = useQuery({ ...recurringPreviewQuery(tenantId, body), enabled: slot.ready });
  const dates = slot.ready ? preview.data?.dates : undefined;
  const taken = dates?.filter((item) => item.problem) ?? [];
  const free = (dates?.length ?? 0) - taken.length;

  // Repetir o mesmo envio não cria dois horários. Mudou algo, é outro pedido.
  const attempt = useRef({ body: "", key: "" });
  const submit = form.handleSubmit(async (data) => {
    const sent = {
      ...body,
      ...personBody(data),
      skip: taken.map((item) => item.date),
      quoted_price_cents: preview.data?.price_cents ?? null,
    };
    const text = JSON.stringify(sent);
    if (attempt.current.body !== text) attempt.current = { body: text, key: newAttemptKey() };
    try {
      const saved = await call(
        api.POST("/api/v1/tenants/{tenant_id}/recurring", {
          params: {
            path: { tenant_id: tenantId },
            header: { "Idempotency-Key": attempt.current.key },
          },
          body: sent,
        }),
      );
      await recurringChanged(tenantId, saved);
      onSaved(saved);
    } catch (error) {
      const { status, fields } = asProblem(error);
      // Alguém reservou uma das datas ou o preço mudou: a lista mostra o que vale agora.
      if (status === 409) await recurringChanged(tenantId);
      if (fields.customer_id) form.setError("customer", { message: fields.customer_id });
      else if (fields.starts_on) form.setError("date", { message: fields.starts_on });
      else {
        applyProblem(error, form.setError, ["court_id", "modality_id", "ends_on", "name", "phone"]);
      }
    }
  });

  if (slot.offered.length === 0) {
    return (
      <SheetForm
        form={form}
        title="Novo horário fixo"
        description="Falta uma quadra pronta para receber jogos."
        submitLabel="Criar horário fixo"
        readOnly
        onSubmit={submit}
        onClose={onClose}
      >
        <p className="text-sm">
          A arena precisa de uma quadra ativa com pelo menos uma modalidade.
        </p>
      </SheetForm>
    );
  }
  return (
    <SheetForm
      form={form}
      title="Novo horário fixo"
      description="O mesmo jogo toda semana, até alguém encerrar."
      submitLabel={
        taken.length > 0 && free > 0
          ? `Criar pulando ${plural(taken.length, "data", "datas")}`
          : "Criar horário fixo"
      }
      readOnly={arena.readOnly}
      onSubmit={submit}
      onClose={onClose}
    >
      <CustomerPicker arena={arena} form={form} />
      <SlotFields slot={slot} dateLabel="Primeiro jogo">
        <TextField
          label="Último dia (opcional)"
          type="date"
          field={form.register("ends_on")}
          error={form.formState.errors.ends_on?.message}
        />
      </SlotFields>
      <div aria-live="polite" className="flex flex-col gap-4 border-t pt-4 text-sm">
        {!slot.ready ? (
          <p className="text-muted-foreground">Escolha o horário para ver as datas e o preço.</p>
        ) : preview.error ? (
          <FormAlert>
            {Object.values(asProblem(preview.error).fields)[0] ?? asProblem(preview.error).detail}
          </FormAlert>
        ) : !preview.data || !dates ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <>
            <section className="flex flex-col gap-2">
              <h3 className="font-medium">
                {free === 0
                  ? "Nenhuma data livre neste horário"
                  : taken.length > 0
                    ? `${plural(free, "jogo", "jogos")} para começar, ${plural(taken.length, "data fica", "datas ficam")} de fora`
                    : `${plural(free, "jogo", "jogos")} para começar`}
              </h3>
              <ol className="flex flex-col gap-1.5 tabular-nums">
                {dates.map((item) => (
                  <li key={item.date} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3">
                    <span className={item.problem ? "text-muted-foreground line-through" : ""}>
                      {shortDay(weekdayOf(item.date))} {dayMonth(item.date)}
                    </span>
                    <span className={item.problem ? "text-warning-ink" : "text-muted-foreground"}>
                      {item.problem ?? "Livre"}
                    </span>
                  </li>
                ))}
              </ol>
              {free > 0 && !body.ends_on && (
                <p className="text-[13px] text-muted-foreground">
                  As semanas seguintes entram sozinhas. Se uma data não estiver livre, ela é pulada
                  e você vê o aviso aqui em Reservas.
                </p>
              )}
            </section>
            {free > 0 && (
              <section className="flex flex-col gap-2 border-t pt-4">
                <p className="flex items-baseline justify-between gap-3">
                  <span>Preço por jogo</span>
                  <span className="text-2xl tabular-nums">
                    {formatMoney(preview.data.price_cents)}
                  </span>
                </p>
                <PriceLines lines={preview.data.price_lines} />
                <p className="text-[13px] text-muted-foreground">
                  Fica valendo enquanto o horário durar, mesmo que a tabela mude.
                </p>
              </section>
            )}
          </>
        )}
      </div>
    </SheetForm>
  );
}
