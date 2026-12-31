import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import type { Court } from "@/api/arena";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { holidaysQuery, refreshHours, type SpecialDate, specialDatesQuery } from "@/api/settings";
import { ConfirmButton } from "@/components/confirm";
import { applyProblem, Choice, FormAlert, FormField, TextField } from "@/components/form";
import { ItemColumns, ItemRow, ItemsLoading, QuickAdd } from "@/components/items";
import { SheetForm } from "@/components/sheet-form";
import { clock, dayMonth, rangeMinutes, todayIn, weekdayNames, weekdayOf } from "@/lib/week";
import type { Arena } from "../../tenant";
import { RangesInput, rangesFilled } from "./ranges";

const joinYears = <T,>(results: UseQueryResult<T[]>[]) => ({
  error: results.find((item) => item.error && !item.data)?.error,
  data: results.every((item) => item.data) ? results.flatMap((item) => item.data ?? []) : undefined,
});

/** Feriados e dias fora do comum. Vencem a semana. */
export function SpecialDates({ arena, courts }: { arena: Arena; courts: Court[] }) {
  const tenantId = arena.tenant.id;
  const today = todayIn(arena.context.timezone);
  const thisYear = Number(today.slice(0, 4));
  const [adding, setAdding] = useState(false);
  // A API responde por ano. A tela junta os dois para mostrar o que vem pela frente.
  const years = [thisYear, thisYear + 1] as const;
  const dates = useQueries({
    queries: years.map((year) => specialDatesQuery(tenantId, year)),
    combine: joinYears,
  });
  const holidays = useQueries({
    queries: years.map((year) => holidaysQuery(tenantId, year)),
    combine: joinYears,
  });
  const upcoming = dates.data?.filter((item) => item.date >= today);
  const nextYear = `${thisYear + 1}${today.slice(4)}`;
  const taken = new Set(dates.data?.filter((item) => !item.court_id).map((item) => item.date));

  return (
    <section className="flex flex-col gap-4 border-rule border-t pt-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold text-base">Datas especiais</h2>
          <p className="text-muted-foreground text-sm">
            Feriado, manutenção ou evento. Nesses dias, vale o que está aqui em vez da semana.
          </p>
        </div>
        {!arena.readOnly && (
          <Button type="button" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon data-icon="inline-start" />
            Nova data
          </Button>
        )}
      </div>
      <ItemColumns>
        {dates.error ? (
          <FormAlert>{asProblem(dates.error).detail}</FormAlert>
        ) : !upcoming ? (
          <ItemsLoading label="Carregando as datas" />
        ) : upcoming.length === 0 ? (
          <p className="border-rule border-y py-6 text-muted-foreground text-sm">
            Nenhuma data especial marcada.
          </p>
        ) : (
          <ul className="border-rule border-b">
            {upcoming.map((item) => (
              <DateRow key={item.id} arena={arena} item={item} courts={courts} year={thisYear} />
            ))}
          </ul>
        )}
        {!arena.readOnly && (
          <QuickAdd
            title="Feriados"
            text="Os dos próximos 12 meses. Um toque fecha a arena no dia."
            missing={
              holidays.error
                ? []
                : dates.data &&
                  holidays.data
                    ?.filter(
                      (item) => item.date >= today && item.date < nextYear && !taken.has(item.date),
                    )
                    .map((item) => ({
                      id: item.date,
                      label: item.name,
                      name: `${dayMonth(item.date)} ${item.name}`,
                    }))
            }
            add={({ id, label }) =>
              call(
                api.POST("/api/v1/tenants/{tenant_id}/special-dates", {
                  params: { path: { tenant_id: tenantId } },
                  body: { date: id, is_closed: true, label, ranges: [] },
                }),
              )
            }
            refresh={() => refreshHours(tenantId)}
          />
        )}
      </ItemColumns>
      {adding && (
        <DateSheet arena={arena} courts={courts} today={today} onClose={() => setAdding(false)} />
      )}
    </section>
  );
}

function DateRow({
  arena,
  item,
  courts,
  year,
}: {
  arena: Arena;
  item: SpecialDate;
  courts: Court[];
  year: number;
}) {
  const itemYear = item.date.slice(0, 4);
  const shown = dayMonth(item.date) + (itemYear === String(year) ? "" : `/${itemYear}`);
  const day = `${shown}, ${weekdayNames[weekdayOf(item.date)]}`;
  const hours = item.is_closed
    ? "Fechado"
    : item.ranges.map((r) => `${clock(r.open_minute)} às ${clock(r.close_minute)}`).join(" e ");
  const place = item.court_id
    ? (courts.find((court) => court.id === item.court_id)?.name ?? "Uma quadra")
    : undefined;
  return (
    <ItemRow
      name={item.label ?? day}
      details={[item.label && day, place, hours].filter(Boolean).join(" · ")}
      menu={
        !arena.readOnly && (
          <ConfirmButton
            label="Apagar"
            title={`Apagar ${item.label ?? day}?`}
            text="O dia volta a seguir o horário da semana."
            confirm="Apagar data"
            run={async () => {
              await call(
                api.DELETE("/api/v1/tenants/{tenant_id}/special-dates/{special_date_id}", {
                  params: { path: { tenant_id: arena.tenant.id, special_date_id: item.id } },
                }),
              );
              await refreshHours(arena.tenant.id);
            }}
          />
        )
      }
    />
  );
}

const schema = z
  .object({
    date: z.string().min(1, "Escolha a data."),
    label: z.string().trim().max(80, "Use até 80 caracteres."),
    court_id: z.string(),
    mode: z.enum(["closed", "open"]),
    ranges: z.array(z.object({ open: z.string(), close: z.string() })),
  })
  .refine(({ mode, ranges }) => mode === "closed" || (ranges.length > 0 && rangesFilled(ranges)), {
    path: ["mode"],
    message: "Preencha a hora de abrir e de fechar.",
  });

function DateSheet({
  arena,
  courts,
  today,
  onClose,
}: {
  arena: Arena;
  courts: Court[];
  today: string;
  onClose: () => void;
}) {
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      date: "",
      label: "",
      court_id: "",
      mode: "closed",
      ranges: [{ open: "08:00", close: "18:00" }],
    },
  });
  const { errors } = form.formState;
  const submit = form.handleSubmit(async ({ date, label, court_id, mode, ranges }) => {
    try {
      await call(
        api.POST("/api/v1/tenants/{tenant_id}/special-dates", {
          params: { path: { tenant_id: arena.tenant.id } },
          body: {
            date,
            label: label || null,
            court_id: court_id || null,
            is_closed: mode === "closed",
            ranges: mode === "closed" ? [] : ranges.map(rangeMinutes),
          },
        }),
      );
      await refreshHours(arena.tenant.id);
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["date", "label", "court_id"]);
    }
  });
  return (
    <SheetForm
      form={form}
      title="Nova data especial"
      description="Vale só neste dia, no lugar do horário da semana."
      submitLabel="Criar data"
      readOnly={false}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextField
        label="Data"
        type="date"
        min={today}
        max={`${Number(today.slice(0, 4)) + 1}-12-31`}
        field={form.register("date")}
        error={errors.date?.message}
      />
      <TextField
        label="Motivo"
        placeholder="Torneio de aniversário"
        autoComplete="off"
        field={form.register("label")}
        error={errors.label?.message}
      />
      {courts.length > 0 && (
        <FormField label="Vale para" error={errors.court_id?.message}>
          {(control) => (
            <NativeSelect {...form.register("court_id")} {...control}>
              <NativeSelectOption value="">Toda a arena</NativeSelectOption>
              {courts.map((court) => (
                <NativeSelectOption key={court.id} value={court.id}>
                  {court.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      )}
      <Controller
        control={form.control}
        name="mode"
        render={({ field }) => (
          <Choice label="Neste dia" error={errors.mode?.message}>
            {(ids) => (
              <ToggleGroup
                {...ids}
                type="single"
                variant="outline"
                spacing={1}
                value={field.value}
                onValueChange={(next) => next && field.onChange(next)}
              >
                <ToggleGroupItem value="closed">Fechado</ToggleGroupItem>
                <ToggleGroupItem value="open">Abre em outro horário</ToggleGroupItem>
              </ToggleGroup>
            )}
          </Choice>
        )}
      />
      {form.watch("mode") === "open" && (
        <Controller
          control={form.control}
          name="ranges"
          render={({ field }) => (
            <RangesInput
              day="data especial"
              value={field.value}
              onChange={field.onChange}
              disabled={false}
            />
          )}
        />
      )}
    </SheetForm>
  );
}
