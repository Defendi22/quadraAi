import { Input } from "@quadraai/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Court, type Modality, simulationQuery } from "@/api/arena";
import { asProblem } from "@/api/problem";
import { FormAlert, FormField } from "@/components/form";
import { formatMoney } from "@/lib/money";
import { clockIn, instantIn, isDate, parseClock } from "@/lib/week";
import type { Arena } from "../../tenant";

const durations: [minutes: number, label: string][] = [
  [60, "1 hora"],
  [90, "1 h 30"],
  [120, "2 horas"],
  [180, "3 horas"],
];

/** Quanto o cliente pagaria, pela mesma conta que a reserva usa. */
export function Simulator({
  arena,
  court,
  modality,
  today,
}: {
  arena: Arena;
  court: Court;
  modality: Modality | undefined;
  today: string;
}) {
  const [date, setDate] = useState(today);
  const [time, setTime] = useState("19:00");
  const [duration, setDuration] = useState(60);
  const { timezone } = arena.context;
  const minute = parseClock(time);
  const ready = isDate(date) && minute !== null;
  const price = useQuery({
    ...simulationQuery(arena.tenant.id, {
      court_id: court.id,
      modality_id: modality?.id ?? null,
      starts_at: ready ? instantIn(timezone, date, minute) : "",
      duration_minutes: duration,
    }),
    enabled: ready,
  });

  return (
    <section className="flex flex-col gap-4 rounded-lg bg-muted p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="font-semibold text-base">Simular uma reserva</h2>
        <p className="text-muted-foreground text-sm">
          {[court.name, modality?.name].filter(Boolean).join(", ")}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 *:first:col-span-2 [&_input]:bg-background [&_select]:bg-background">
        <FormField label="Dia">
          {(control) => (
            <Input
              {...control}
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          )}
        </FormField>
        <FormField label="Início">
          {(control) => (
            <Input
              {...control}
              type="time"
              step={300}
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          )}
        </FormField>
        <FormField label="Duração">
          {(control) => (
            <NativeSelect
              {...control}
              value={duration}
              onChange={(event) => setDuration(Number(event.target.value))}
            >
              {durations.map(([minutes, label]) => (
                <NativeSelectOption key={minutes} value={minutes}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      </div>
      <div aria-live="polite" className="flex flex-col gap-2 border-t pt-4 text-sm">
        {!ready ? (
          <p className="text-muted-foreground">Escolha o dia e a hora.</p>
        ) : price.error ? (
          <FormAlert>{asProblem(price.error).detail}</FormAlert>
        ) : !price.data ? (
          <Skeleton className="h-8 w-28" />
        ) : (
          <>
            <p className="flex items-baseline justify-between gap-3">
              <span>Total</span>
              <span className="text-2xl tabular-nums">{formatMoney(price.data.total_cents)}</span>
            </p>
            <ul className="flex flex-col gap-1 text-[13px] text-muted-foreground">
              {price.data.lines.map((line) => (
                <li key={line.starts_at} className="flex justify-between gap-3 tabular-nums">
                  <span>
                    {clockIn(timezone, line.starts_at)} às {clockIn(timezone, line.ends_at)},{" "}
                    {line.name}
                  </span>
                  <span className="shrink-0">{formatMoney(line.price_cents)}/h</span>
                </li>
              ))}
            </ul>
            <p className="text-[13px] text-muted-foreground">
              Só o preço. Não confere se a quadra está livre.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
