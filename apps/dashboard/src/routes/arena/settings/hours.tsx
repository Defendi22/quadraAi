import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@quadraai/ui/components/dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { CopyIcon } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import type { Court } from "@/api/arena";
import { api, call, type Schemas } from "@/api/client";
import { queryClient } from "@/api/queries";
import { type Hours, hoursQuery, refreshHours } from "@/api/settings";
import { ConfirmButton } from "@/components/confirm";
import { SaveBar, useEditor } from "@/components/editor";
import { applyProblem } from "@/components/form";
import { LoadError } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { rangeMinutes, rangeText, weekdayNames, weekOrder } from "@/lib/week";
import { type Arena, useArena } from "../../tenant";
import { CourtScope, SettingsLoading, useCourtScope } from "./layout";
import { RangesInput, rangesFilled } from "./ranges";
import { SpecialDates } from "./special-dates";

export function HoursPage() {
  useTitle("Horários");
  const arena = useArena();
  const scope = useCourtScope(arena);
  const hours = useQuery(hoursQuery(arena.tenant.id));
  if (hours.error && !hours.data) {
    return <LoadError error={hours.error} onRetry={() => hours.refetch()} />;
  }
  if (!hours.data || scope.waiting) return <SettingsLoading />;
  return (
    <>
      <CourtScope
        label="Horário de"
        courts={scope.courts}
        court={scope.court}
        custom={new Set(hours.data.courts.map((item) => item.court_id))}
        onChoose={scope.choose}
      />
      <WeekSection
        key={scope.court?.id ?? "arena"}
        arena={arena}
        hours={hours.data}
        court={scope.court}
      />
      <SpecialDates arena={arena} courts={scope.courts} />
    </>
  );
}

type Week = Schemas["WeekOutput"];
const weekOf = (hours: Hours, court: Court | undefined): Week | undefined =>
  court ? hours.courts.find((item) => item.court_id === court.id) : hours.arena;

/** Uma quadra segue a arena até alguém definir uma semana só dela. */
function WeekSection({
  arena,
  hours,
  court,
}: {
  arena: Arena;
  hours: Hours;
  court: Court | undefined;
}) {
  const own = weekOf(hours, court);
  const [customizing, setCustomizing] = useState(false);
  if (!court || own || customizing) {
    return (
      <WeekForm
        arena={arena}
        court={court}
        // Zero cria a semana da quadra, que começa igual à da arena.
        week={own ?? { ...hours.arena, version: 0 }}
        onFollow={() => setCustomizing(false)}
      />
    );
  }
  return (
    <div className="flex flex-col items-start gap-4 text-sm">
      <p className="text-muted-foreground">{court.name} abre e fecha junto com a arena.</p>
      {!arena.readOnly && (
        <Button variant="outline" onClick={() => setCustomizing(true)}>
          Definir horário próprio
        </Button>
      )}
    </div>
  );
}

const schema = z.object({
  days: z
    .array(z.array(z.object({ open: z.string(), close: z.string() })))
    .refine((days) => days.every(rangesFilled), "Preencha a hora de abrir e de fechar."),
});
type Values = z.infer<typeof schema>;

const valuesOf = (week: Week): Values => ({
  days: weekdayNames.map((_, day) =>
    week.ranges
      .filter((range) => range.weekday === day)
      .sort((a, b) => a.open_minute - b.open_minute)
      .map(rangeText),
  ),
});

function WeekForm({
  arena,
  court,
  week,
  onFollow,
}: {
  arena: Arena;
  court: Court | undefined;
  week: Week;
  onFollow: () => void;
}) {
  const tenantId = arena.tenant.id;
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: valuesOf(week) });
  const editor = useEditor({
    form,
    record: week,
    valuesOf,
    current: async () => {
      const fresh = await queryClient.fetchQuery({ ...hoursQuery(tenantId), staleTime: 0 });
      return weekOf(fresh, court);
    },
  });
  const submit = form.handleSubmit(async ({ days }) => {
    const body = {
      version: editor.version.current,
      ranges: days.flatMap((ranges, weekday) =>
        ranges.map((range) => ({ weekday, ...rangeMinutes(range) })),
      ),
    };
    const path = { tenant_id: tenantId };
    try {
      const saved = await call(
        court
          ? api.PUT("/api/v1/tenants/{tenant_id}/operating-hours/courts/{court_id}", {
              params: { path: { ...path, court_id: court.id } },
              body,
            })
          : api.PUT("/api/v1/tenants/{tenant_id}/operating-hours", { params: { path }, body }),
      );
      const mine = weekOf(saved, court);
      if (mine) editor.saved(mine);
      await refreshHours(tenantId);
    } catch (error) {
      applyProblem(error, form.setError, []);
    }
  });
  const missing = form.formState.errors.days?.message ?? form.formState.errors.days?.root?.message;

  return (
    <form onSubmit={submit} noValidate>
      <Controller
        control={form.control}
        name="days"
        render={({ field }) => (
          <ul className="border-rule border-t">
            {weekOrder.map((day) => {
              const name = weekdayNames[day];
              const ranges = field.value[day] ?? [];
              const copyTo = (days: readonly number[]) =>
                field.onChange(
                  field.value.map((item, at) =>
                    days.includes(at) ? structuredClone(ranges) : item,
                  ),
                );
              return (
                <li
                  key={day}
                  className="grid grid-cols-[1fr_auto] items-start gap-x-4 gap-y-1 border-rule border-b py-3 last:border-b-0 sm:grid-cols-[8rem_minmax(0,28rem)_auto]"
                >
                  <h2 className="flex min-h-9 items-center font-medium text-sm max-sm:min-h-11">
                    <span className="first-letter:uppercase">{name}</span>
                  </h2>
                  <div className="max-sm:order-last max-sm:col-span-2">
                    <RangesInput
                      day={name}
                      value={ranges}
                      onChange={(next) =>
                        field.onChange(field.value.map((item, at) => (at === day ? next : item)))
                      }
                      disabled={arena.readOnly}
                    />
                  </div>
                  {!arena.readOnly && <CopyMenu day={name} onCopy={copyTo} />}
                </li>
              );
            })}
          </ul>
        )}
      />
      {missing && (
        <p role="alert" className="py-3 text-destructive text-sm">
          {missing}
        </p>
      )}
      {!arena.readOnly && (
        <SaveBar
          form={form}
          editor={editor}
          label={court ? `Salvar horário de ${court.name}` : "Salvar horário"}
        />
      )}
      {court && week.version > 0 && !arena.readOnly && (
        <div className="pb-2">
          <ConfirmButton
            label="Voltar a seguir a arena"
            title={`${court.name} volta a seguir a arena?`}
            text="O horário próprio desta quadra é apagado."
            confirm="Seguir a arena"
            run={async () => {
              await call(
                api.DELETE("/api/v1/tenants/{tenant_id}/operating-hours/courts/{court_id}", {
                  params: { path: { tenant_id: tenantId, court_id: court.id } },
                }),
              );
              editor.leave();
              onFollow();
              await refreshHours(tenantId);
            }}
          />
        </div>
      )}
    </form>
  );
}

const targets: [label: string, days: number[]][] = [
  ["Dias úteis", [1, 2, 3, 4, 5]],
  ["Sábado e domingo", [6, 0]],
  ["Todos os dias", [0, 1, 2, 3, 4, 5, 6]],
];

function CopyMenu({ day, onCopy }: { day: string; onCopy: (days: number[]) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={`Copiar horário de ${day}`}>
          <CopyIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          {targets.map(([label, days]) => (
            <DropdownMenuItem key={label} className="max-sm:h-11" onSelect={() => onCopy(days)}>
              Copiar para {label.toLowerCase()}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
