import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Input } from "@quadraai/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Textarea } from "@quadraai/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import type { Court, Modality } from "@/api/arena";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import {
  availabilityQuery,
  quoteQuery,
  type ReservationDetail,
  reservationChanged,
} from "@/api/reservations";
import {
  applyProblem,
  Choice,
  FormAlert,
  FormField,
  SwitchField,
  TextField,
} from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { formatMoney } from "@/lib/money";
import { clock, clockIn, dateIn, duration, instantIn, isDate, parseClock } from "@/lib/week";
import type { Arena } from "../../tenant";
import { CustomerPicker } from "./customer-picker";

const schema = z
  .object({
    who: z.enum(["existing", "new", "same"]),
    customer: z
      .object({ id: z.string(), name: z.string(), phone: z.string().nullable() })
      .nullable(),
    name: z.string().trim(),
    phone: z.string().trim(),
    modality_id: z.string().min(1, "Escolha a modalidade."),
    court_id: z.string().min(1, "Escolha a quadra."),
    date: z.string().refine(isDate, { message: "Escolha o dia." }),
    time: z.string().refine((text) => parseClock(text) !== null, { message: "Informe a hora." }),
    duration: z.number(),
    override: z.boolean(),
    notes: z.string().trim().max(1000, "Use até 1000 caracteres."),
  })
  .refine(({ who, customer }) => who !== "existing" || customer, {
    path: ["customer"],
    message: "Escolha um cliente ou cadastre um novo.",
  })
  .refine(({ who, name }) => who !== "new" || name.length > 1, {
    path: ["name"],
    message: "Escreva o nome do cliente.",
  });
export type BookingValues = z.infer<typeof schema>;

export type BookingStart = { courtId?: string; date: string; minute?: number };

const offers = (court: Court, modalityId: string) =>
  court.status === "active" && court.modality_ids.includes(modalityId);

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
  const offered = modalities.filter(
    (item) => item.is_active && courts.some((court) => offers(court, item.id)),
  );
  const firstModality =
    offered.find((item) => courts.some((c) => c.id === start.courtId && offers(c, item.id))) ??
    offered[0];
  const form = useForm<BookingValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      who: reservation ? "same" : "existing",
      customer: null,
      name: "",
      phone: "",
      modality_id: reservation?.modality_id ?? firstModality?.id ?? "",
      court_id:
        reservation?.court_id ??
        courts.find((court) => court.id === start.courtId)?.id ??
        courts.find((court) => firstModality && offers(court, firstModality.id))?.id ??
        "",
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
  const minute = parseClock(values.time);
  const choices = courts.filter((court) => offers(court, values.modality_id));

  const available = useQuery({
    ...availabilityQuery(tenantId, {
      date: values.date,
      modalityId: values.modality_id,
      courtId: values.court_id,
      duration: values.duration || undefined,
    }),
    enabled: isDate(values.date) && !!values.modality_id && !!values.court_id,
  });
  const lengths = available.data?.courts[0]?.durations ?? [];
  const shortest = lengths[0];
  // A menor duração da quadra entra sozinha, e uma que ela não aceita sai.
  useEffect(() => {
    if (shortest && !reservation && !lengths.includes(values.duration)) {
      form.setValue("duration", shortest);
    }
  }, [shortest, lengths, values.duration, reservation, form]);

  const ready =
    isDate(values.date) &&
    minute !== null &&
    !!values.court_id &&
    !!values.modality_id &&
    values.duration > 0;
  const slot = {
    court_id: values.court_id,
    starts_at: ready ? instantIn(timezone, values.date, minute) : "",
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
          customer_id: data.who === "existing" ? (data.customer?.id ?? null) : null,
          new_customer: data.who === "new" ? { name: data.name, phone: data.phone || null } : null,
          internal_notes: data.notes || null,
        };
        const text = JSON.stringify(body);
        if (attempt.current.body !== text) {
          attempt.current = { body: text, key: crypto.randomUUID() };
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
  const free = available.data?.slots.map((item) => clockIn(timezone, item.starts_at)) ?? [];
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
      <div className="grid grid-cols-2 gap-x-3 gap-y-5 [&_[data-slot=native-select-wrapper]]:w-full">
        {!reservation && (
          <FormField label="Modalidade" error={errors.modality_id?.message}>
            {(control) => (
              <NativeSelect
                {...control}
                {...form.register("modality_id", {
                  onChange: (event) => {
                    const next = event.target.value;
                    const current = courts.find((court) => court.id === values.court_id);
                    if (current && offers(current, next)) return;
                    form.setValue("court_id", courts.find((c) => offers(c, next))?.id ?? "");
                  },
                })}
              >
                {offered.map((item) => (
                  <NativeSelectOption key={item.id} value={item.id}>
                    {item.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        )}
        <FormField label="Quadra" error={errors.court_id?.message}>
          {(control) => (
            <NativeSelect {...control} {...form.register("court_id")}>
              {choices.map((court) => (
                <NativeSelectOption key={court.id} value={court.id}>
                  {court.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Dia" error={errors.date?.message}>
          {(control) => <Input {...control} {...form.register("date")} type="date" />}
        </FormField>
        <FormField label="Duração" error={errors.duration?.message}>
          {(control) => (
            <NativeSelect
              {...control}
              {...form.register("duration", { valueAsNumber: true })}
              value={values.duration}
            >
              {[...new Set([...lengths, values.duration])]
                .filter((minutes) => minutes > 0)
                .sort((a, b) => a - b)
                .map((minutes) => (
                  <NativeSelectOption key={minutes} value={minutes}>
                    {duration(minutes)}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          )}
        </FormField>
        <TextField
          label="Início"
          type="time"
          step={300}
          field={form.register("time")}
          error={errors.time?.message}
        />
      </div>
      <Choice
        label="Horários livres neste dia"
        hint={
          available.data && free.length === 0
            ? "Nenhum com esta duração. Tente outro dia, outra quadra ou uma duração menor."
            : undefined
        }
        error={available.error ? asProblem(available.error).detail : undefined}
      >
        {(ids) =>
          available.data ? (
            free.length > 0 && (
              <ToggleGroup
                {...ids}
                type="single"
                variant="outline"
                spacing={1}
                className="flex-wrap"
                value={values.time}
                onValueChange={(next) => {
                  if (!next) return;
                  form.setValue("time", next);
                  form.clearErrors("time");
                }}
              >
                {free.map((time) => (
                  <ToggleGroupItem key={time} value={time} className="tabular-nums">
                    {time}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )
          ) : (
            <Skeleton className="h-9 w-full" />
          )
        }
      </Choice>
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
