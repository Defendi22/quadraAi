import { zodResolver } from "@hookform/resolvers/zod";
import { Input } from "@quadraai/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@quadraai/ui/components/sheet";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import type { Court } from "@/api/arena";
import { api, call } from "@/api/client";
import { type BlockedPeriod, reservationChanged } from "@/api/reservations";
import { ConfirmButton } from "@/components/confirm";
import { applyProblem, Choice, FormField, TextField } from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { clockIn, dateIn, instantIn, isDate, longDay, parseClock } from "@/lib/week";
import type { Arena } from "../../tenant";

const date = z.string().refine(isDate, { message: "Escolha o dia." });
const time = z.string().refine((text) => parseClock(text) !== null, { message: "Informe a hora." });
const schema = z
  .object({
    courts: z.array(z.string()).min(1, "Escolha pelo menos uma quadra."),
    from: date,
    start: time,
    until: date,
    end: time,
    reason: z.string().trim().min(2, "Escreva o motivo.").max(120, "Use até 120 caracteres."),
  })
  .refine((value) => `${value.until}${value.end}` > `${value.from}${value.start}`, {
    path: ["end"],
    message: "O fim precisa ser depois do início.",
  });
type Values = z.infer<typeof schema>;

export function BlockSheet({
  arena,
  courts,
  day,
  onClose,
}: {
  arena: Arena;
  courts: Court[];
  day: string;
  onClose: () => void;
}) {
  const { timezone } = arena.context;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      courts: courts.length === 1 ? courts.map((court) => court.id) : [],
      from: day,
      start: "",
      until: day,
      end: "",
      reason: "",
    },
  });
  const { errors } = form.formState;
  const only = courts.length === 1 ? courts[0] : undefined;
  const submit = form.handleSubmit(async (values) => {
    try {
      await call(
        api.POST("/api/v1/tenants/{tenant_id}/blocked-periods", {
          params: { path: { tenant_id: arena.tenant.id } },
          body: {
            court_ids: values.courts,
            starts_at: instantIn(timezone, values.from, parseClock(values.start) ?? 0),
            ends_at: instantIn(timezone, values.until, parseClock(values.end) ?? 0),
            reason: values.reason,
          },
        }),
      );
      await reservationChanged(arena.tenant.id);
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["reason"]);
    }
  });
  return (
    <SheetForm
      form={form}
      title="Bloquear horário"
      description={`Manutenção, evento ou uso próprio. Ninguém reserva ${only ? only.name : "a quadra"} durante o bloqueio.`}
      submitLabel="Bloquear"
      readOnly={arena.readOnly}
      onSubmit={submit}
      onClose={onClose}
    >
      {!only && (
        <Controller
          control={form.control}
          name="courts"
          render={({ field }) => (
            <Choice label="Quadras" error={errors.courts?.message}>
              {(ids) => (
                <ToggleGroup
                  {...ids}
                  type="multiple"
                  variant="outline"
                  spacing={1}
                  className="flex-wrap"
                  value={
                    field.value.length === courts.length ? [...field.value, "all"] : field.value
                  }
                  onValueChange={(next) => {
                    const hadAll = field.value.length === courts.length;
                    const all = next.includes("all");
                    if (all !== hadAll) {
                      field.onChange(all ? courts.map((court) => court.id) : []);
                    } else field.onChange(next.filter((id) => id !== "all"));
                  }}
                >
                  <ToggleGroupItem value="all">Todas</ToggleGroupItem>
                  {courts.map((court) => (
                    <ToggleGroupItem key={court.id} value={court.id}>
                      {court.name}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
            </Choice>
          )}
        />
      )}
      <div className="grid grid-cols-2 gap-x-3 gap-y-5">
        <FormField label="Do dia" error={errors.from?.message}>
          {(control) => (
            <Input
              {...control}
              {...form.register("from", {
                onChange: (event) => {
                  if (form.getValues("until") < event.target.value) {
                    form.setValue("until", event.target.value);
                  }
                },
              })}
              type="date"
            />
          )}
        </FormField>
        <TextField
          label="Às"
          type="time"
          step={300}
          field={form.register("start")}
          error={errors.start?.message}
        />
        <TextField
          label="Até o dia"
          type="date"
          field={form.register("until")}
          error={errors.until?.message}
        />
        <TextField
          label="Até as"
          type="time"
          step={300}
          field={form.register("end")}
          error={errors.end?.message}
        />
      </div>
      <TextField
        label="Motivo"
        hint="Só a equipe vê."
        autoComplete="off"
        placeholder="Troca da areia"
        field={form.register("reason")}
        error={errors.reason?.message}
      />
    </SheetForm>
  );
}

/** Um bloqueio já feito. O mesmo motivo em várias quadras são bloqueios separados. */
export function BlockDetails({
  arena,
  block,
  courtName,
  onClose,
}: {
  arena: Arena;
  block: BlockedPeriod;
  courtName: string;
  onClose: () => void;
}) {
  const { timezone } = arena.context;
  const moment = (iso: string) => `${longDay(dateIn(timezone, iso))}, às ${clockIn(timezone, iso)}`;
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-rule border-b">
          <SheetTitle className="break-words pr-8">{block.reason}</SheetTitle>
          <SheetDescription>{courtName} bloqueada</SheetDescription>
        </SheetHeader>
        <dl className="grid flex-1 content-start gap-3 p-4 text-sm">
          <div>
            <dt className="text-muted-foreground">Começa</dt>
            <dd>{moment(block.starts_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Termina</dt>
            <dd>{moment(block.ends_at)}</dd>
          </div>
        </dl>
        {!arena.readOnly && arena.can("reservations.write") && (
          <div className="border-t p-4">
            <ConfirmButton
              label="Liberar quadra"
              title={`Liberar ${courtName}?`}
              text="O período volta a aceitar reservas na hora."
              confirm="Liberar"
              run={async () => {
                await call(
                  api.DELETE("/api/v1/tenants/{tenant_id}/blocked-periods/{blocked_period_id}", {
                    params: { path: { tenant_id: arena.tenant.id, blocked_period_id: block.id } },
                  }),
                );
                onClose();
                await reservationChanged(arena.tenant.id);
              }}
            />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
