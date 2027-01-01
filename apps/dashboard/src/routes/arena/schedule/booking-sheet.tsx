import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { useRef } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import type { Court, Modality } from "@/api/arena";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { quoteQuery, type ReservationDetail, reservationChanged } from "@/api/reservations";
import { applyProblem, FormAlert, FormField, SwitchField } from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { newAttemptKey } from "@/lib/attempt-key";
import { formatMoney } from "@/lib/money";
import { clock, clockIn, dateIn, duration, instantIn } from "@/lib/week";
import type { Arena } from "../../tenant";
import { CustomerPicker, checkPerson, nobody, personBody, personFields } from "./customer-picker";
import {
  firstCourt,
  SlotFields,
  slotFields as slotFieldsSchema,
  useSlotFields,
} from "./slot-fields";

const schema = z
  .object({
    ...personFields,
    ...slotFieldsSchema,
    override: z.boolean(),
    notes: z.string().trim().max(1000, "Use até 1000 caracteres."),
  })
  .superRefine(checkPerson);
type BookingValues = z.infer<typeof schema>;

export type BookingStart = { courtId?: string; date: string; minute?: number };

/** Cria uma reserva ou, com `reservation`, muda o horário e a quadra dela. */
export function BookingSheet({
  arena,
  courts,
  modalities,
  start,
  reservation,
  onClose,
  onSaved,
}: {
  arena: Arena;
  courts: Court[];
  modalities: Modality[];
  start: BookingStart;
  reservation?: ReservationDetail;
  onClose: () => void;
  onSaved: (saved: ReservationDetail) => void;
}) {
  const tenantId = arena.tenant.id;
  const { timezone } = arena.context;
  const form = useForm<BookingValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      ...nobody,
      who: reservation ? "same" : "existing",
      ...(reservation
        ? { modality_id: reservation.modality_id, court_id: reservation.court_id }
        : firstCourt(courts, modalities, start.courtId)),
      date: reservation ? dateIn(timezone, reservation.starts_at) : start.date,
      time: reservation
        ? clockIn(timezone, reservation.starts_at)
        : start.minute === undefined
          ? ""
          : clock(start.minute),
      duration: reservation
        ? (Date.parse(reservation.ends_at) - Date.parse(reservation.starts_at)) / 60_000
        : 0,
      override: false,
      notes: "",
    },
  });
  const { errors } = form.formState;
  const values = form.watch();
  const slotFields = useSlotFields({
    tenantId,
    timezone,
    form,
    courts,
    modalities,
    keepDuration: !!reservation,
  });
  const { minute, ready, offered } = slotFields;
  const slot = {
    court_id: values.court_id,
    starts_at: ready ? instantIn(timezone, values.date, minute ?? 0) : "",
    duration_minutes: values.duration,
    override_rules: values.override,
  };
  const quote = useQuery({
    ...quoteQuery(tenantId, {
      ...slot,
      modality_id: values.modality_id,
      reservation_id: reservation?.id ?? null,
    }),
    enabled: ready,
  });
  const mayOverride = arena.can("reservations.override_rules");
  const outside = !!quote.data?.can_override || values.override;

  // Repetir o mesmo envio não cria duas reservas. Mudou algo, é outro pedido.
  const attempt = useRef({ body: "", key: "" });
  const submit = form.handleSubmit(async (data) => {
    const quoted = { ...slot, quoted_total_cents: quote.data?.total_cents ?? null };
    try {
      let saved: ReservationDetail;
      if (reservation) {
        saved = await call(
          api.POST("/api/v1/tenants/{tenant_id}/reservations/{reservation_id}/reschedule", {
            params: { path: { tenant_id: tenantId, reservation_id: reservation.id } },
            body: { ...quoted, version: reservation.version },
          }),
        );
      } else {
        const body = {
          ...quoted,
          modality_id: data.modality_id,
          ...personBody(data),
          internal_notes: data.notes || null,
        };
        const text = JSON.stringify(body);
        if (attempt.current.body !== text) {
          attempt.current = { body: text, key: newAttemptKey() };
        }
        saved = await call(
          api.POST("/api/v1/tenants/{tenant_id}/reservations", {
            params: {
              path: { tenant_id: tenantId },
              header: { "Idempotency-Key": attempt.current.key },
            },
            body,
          }),
        );
      }
      await reservationChanged(tenantId, saved);
      onSaved(saved);
    } catch (error) {
      const { code, detail, fields } = asProblem(error);
      // O horário foi ocupado ou o preço mudou: a tela mostra o que vale agora.
      if (code === "slot_unavailable" || code === "price_changed")
        await reservationChanged(tenantId);
      if (fields.starts_at || fields.duration_minutes) {
        form.setError(fields.starts_at ? "time" : "duration", { message: detail });
        return;
      }
      if (fields.customer_id) form.setError("customer", { message: fields.customer_id });
      else applyProblem(error, form.setError, ["court_id", "modality_id", "name", "phone"]);
    }
  });

  if (offered.length === 0 && !reservation) {
    return (
      <SheetForm
        form={form}
        title="Nova reserva"
        description="Falta uma quadra pronta para receber jogos."
        submitLabel="Reservar"
        readOnly
        onSubmit={submit}
        onClose={onClose}
      >
        <p className="text-sm">
          Para reservar, a arena precisa de uma quadra ativa com pelo menos uma modalidade.
        </p>
      </SheetForm>
    );
  }
  return (
    <SheetForm
      form={form}
      title={reservation ? "Reagendar" : "Nova reserva"}
      description={
        reservation
          ? `${reservation.customer.name}, ${reservation.modality_name}. O preço é recalculado.`
          : "Já nasce confirmada."
      }
      submitLabel={reservation ? "Reagendar" : "Reservar"}
      readOnly={arena.readOnly}
      onSubmit={submit}
      onClose={onClose}
      onReload={onClose}
    >
      {!reservation && <CustomerPicker arena={arena} form={form} />}
      <SlotFields slot={slotFields} moving={!!reservation} />
      {outside && mayOverride && (
        <Controller
          control={form.control}
          name="override"
          render={({ field }) => (
            <SwitchField
              label="Reservar fora das regras"
              hint="Aceita qualquer duração e horário fechado. Um conflito continua proibido."
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          )}
        />
      )}
      {!reservation && (
        <FormField
          label="Anotação da equipe"
          hint="O cliente não vê."
          error={errors.notes?.message}
        >
          {(control) => <Textarea rows={2} {...form.register("notes")} {...control} />}
        </FormField>
      )}
      <div aria-live="polite" className="flex flex-col gap-2 border-t pt-4 text-sm">
        {!ready ? (
          <p className="text-muted-foreground">Escolha o horário para ver o preço.</p>
        ) : quote.error ? (
          <FormAlert>
            {Object.values(asProblem(quote.error).fields)[0] ?? asProblem(quote.error).detail}
          </FormAlert>
        ) : !quote.data ? (
          <Skeleton className="h-8 w-28" />
        ) : (
          <>
            {quote.data.problem && (
              <Alert variant="warning">
                <TriangleAlertIcon />
                <AlertDescription>{quote.data.problem}</AlertDescription>
              </Alert>
            )}
            <p className="flex items-baseline justify-between gap-3">
              <span>
                Total
                {reservation && quote.data.total_cents !== reservation.total_cents && (
                  <span className="text-muted-foreground">
                    , antes {formatMoney(reservation.total_cents)}
                  </span>
                )}
              </span>
              <span className="text-2xl tabular-nums">{formatMoney(quote.data.total_cents)}</span>
            </p>
            <PriceLines lines={quote.data.price_lines} />
          </>
        )}
      </div>
    </SheetForm>
  );
}

export const PriceLines = ({ lines }: { lines: ReservationDetail["price_lines"] }) => (
  <ul className="flex flex-col gap-1 text-[13px] text-muted-foreground">
    {lines.map((line, index) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: a lista não muda de ordem e não tem ID.
      <li key={index} className="flex justify-between gap-3 tabular-nums">
        <span>
          {duration(line.minutes)}, {line.name}
        </span>
        <span className="shrink-0">{formatMoney(line.price_cents)}/h</span>
      </li>
    ))}
  </ul>
);
