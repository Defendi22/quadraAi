import { Input } from "@quadraai/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";
import type { UseFormReturn } from "react-hook-form";
import { z } from "zod";
import type { Court, Modality } from "@/api/arena";
import { asProblem } from "@/api/problem";
import { availabilityQuery } from "@/api/reservations";
import { Choice, FormField, TextField } from "@/components/form";
import { clockIn, duration, isDate, parseClock } from "@/lib/week";

export const slotFields = {
  modality_id: z.string().min(1, "Escolha a modalidade."),
  court_id: z.string().min(1, "Escolha a quadra."),
  date: z.string().refine(isDate, { message: "Escolha o dia." }),
  time: z.string().refine((text) => parseClock(text) !== null, { message: "Informe a hora." }),
  duration: z.number(),
};
type SlotValues = z.infer<z.ZodObject<typeof slotFields>>;

const offers = (court: Court, modalityId: string) =>
  court.status === "active" && court.modality_ids.includes(modalityId);
const offeredIn = (courts: Court[], modalities: Modality[]) =>
  modalities.filter((item) => item.is_active && courts.some((court) => offers(court, item.id)));

/** Por onde o formulário começa: a quadra pedida, se ela receber alguma modalidade. */
export function firstCourt(courts: Court[], modalities: Modality[], courtId?: string) {
  const offered = offeredIn(courts, modalities);
  const asked = courts.find((court) => court.id === courtId);
  const modality = offered.find((item) => asked && offers(asked, item.id)) ?? offered[0];
  const court = asked ?? courts.find((item) => modality && offers(item, modality.id));
  return { modality_id: modality?.id ?? "", court_id: court?.id ?? "" };
}

/** Quadra, dia, duração e hora, com o que a quadra aceita e o que está livre no dia. */
export function useSlotFields<V extends SlotValues>({
  tenantId,
  timezone,
  form: anyForm,
  courts,
  modalities,
  keepDuration = false,
}: {
  tenantId: string;
  timezone: string;
  form: UseFormReturn<V>;
  courts: Court[];
  modalities: Modality[];
  /** Ao reagendar, a duração combinada fica, mesmo fora das que a quadra aceita hoje. */
  keepDuration?: boolean;
}) {
  // Os campos são os mesmos em qualquer formulário que os inclua, mas o tipo não chega a saber.
  const form = anyForm as unknown as UseFormReturn<SlotValues>;
  const values = form.watch();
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
    if (shortest && !keepDuration && !lengths.includes(values.duration)) {
      form.setValue("duration", shortest);
    }
  }, [shortest, lengths, values.duration, keepDuration, form]);
  const minute = parseClock(values.time);
  return {
    form,
    courts,
    offered: offeredIn(courts, modalities),
    choices: courts.filter((court) => offers(court, values.modality_id)),
    lengths,
    free: available.data?.slots.map((item) => clockIn(timezone, item.starts_at)),
    error: available.error,
    minute,
    ready:
      isDate(values.date) &&
      minute !== null &&
      !!values.court_id &&
      !!values.modality_id &&
      values.duration > 0,
  };
}

export function SlotFields({
  slot,
  moving = false,
  dateLabel = "Dia",
  children,
}: {
  slot: ReturnType<typeof useSlotFields>;
  /** A modalidade de uma reserva feita não muda. */
  moving?: boolean;
  dateLabel?: string;
  /** Mais campos na mesma grade. */
  children?: ReactNode;
}) {
  const { form, courts, offered, choices, lengths, free } = slot;
  const { errors } = form.formState;
  const values = form.watch();
  return (
    <>
      <div className="grid grid-cols-2 gap-x-3 gap-y-5 [&_[data-slot=native-select-wrapper]]:w-full">
        {!moving && (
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
        <FormField label={dateLabel} error={errors.date?.message}>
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
        {children}
      </div>
      <Choice
        label="Horários livres neste dia"
        hint={
          free?.length === 0
            ? "Nenhum com esta duração. Tente outro dia, outra quadra ou uma duração menor."
            : undefined
        }
        error={slot.error ? asProblem(slot.error).detail : undefined}
      >
        {(ids) =>
          free ? (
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
    </>
  );
}
