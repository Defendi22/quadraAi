import { zodResolver } from "@hookform/resolvers/zod";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import {
  type Court,
  type Modality,
  type PricingRule,
  pricingRulesQuery,
  refreshPrices,
} from "@/api/arena";
import { api, call } from "@/api/client";
import { queryClient } from "@/api/queries";
import { ConfirmButton } from "@/components/confirm";
import {
  applyProblem,
  Choice,
  FormField,
  MoneyField,
  SwitchField,
  TextField,
} from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { moneyText, parseMoney } from "@/lib/money";
import { clock, endAfter, parseClock, shortDay, weekdayNames, weekOrder } from "@/lib/week";
import type { Arena } from "../../tenant";

const time = z.string().refine((text) => parseClock(text) !== null, { message: "Informe a hora." });
const schema = z
  .object({
    name: z.string().trim().min(2, "Dê um nome à regra.").max(60, "Use até 60 caracteres."),
    price: z.string().refine((text) => (parseMoney(text) ?? 0) > 0, {
      message: "Escreva um valor como 140 ou 140,50.",
    }),
    weekdays: z.array(z.string()).min(1, "Escolha pelo menos um dia."),
    start: time,
    end: time,
    court_id: z.string(),
    modality_id: z.string(),
    valid_from: z.string(),
    valid_until: z.string(),
    priority: z.string(),
    is_active: z.boolean(),
  })
  .refine(({ valid_from: from, valid_until: until }) => !from || !until || until >= from, {
    path: ["valid_until"],
    message: "O fim precisa ser depois do início.",
  });
type Values = z.infer<typeof schema>;

const blank: Values = {
  name: "",
  price: "",
  weekdays: ["1", "2", "3", "4", "5"],
  start: "18:00",
  end: "22:00",
  court_id: "",
  modality_id: "",
  valid_from: "",
  valid_until: "",
  priority: "0",
  is_active: true,
};
const valuesOf = (rule: PricingRule): Values => ({
  name: rule.name,
  price: moneyText(rule.price_cents),
  weekdays: rule.weekdays.map(String),
  start: clock(rule.start_minute),
  end: clock(rule.end_minute),
  court_id: rule.court_id ?? "",
  modality_id: rule.modality_id ?? "",
  valid_from: rule.valid_from ?? "",
  valid_until: rule.valid_until ?? "",
  priority: String(rule.priority),
  is_active: rule.is_active,
});

const groups: [label: string, days: string[]][] = [
  ["Dias úteis", ["1", "2", "3", "4", "5"]],
  ["Fim de semana", ["6", "0"]],
  ["Todos", ["1", "2", "3", "4", "5", "6", "0"]],
];
export const priorities: [value: string, label: string][] = [
  ["0", "Normal"],
  ["50", "Alta"],
  ["100", "Máxima"],
];

export function RuleSheet({
  arena,
  rule,
  courts,
  modalities,
  onClose,
  onSaved,
  onReload,
}: {
  arena: Arena;
  rule: PricingRule | undefined;
  courts: Court[];
  modalities: Modality[];
  onClose: () => void;
  onSaved: (rule: PricingRule) => void;
  onReload: (rule: PricingRule | undefined) => void;
}) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: rule ? valuesOf(rule) : blank,
  });
  const { errors } = form.formState;
  const [start, end] = form.watch(["start", "end"]).map(parseClock);
  const nextDay = start != null && end != null && end <= start;
  const known = priorities.some(([value]) => value === String(rule?.priority ?? 0));

  const submit = form.handleSubmit(async (values) => {
    const from = parseClock(values.start) ?? 0;
    const body = {
      name: values.name,
      price_cents: parseMoney(values.price) ?? 0,
      weekdays: values.weekdays.map(Number),
      start_minute: from,
      end_minute: endAfter(from, parseClock(values.end) ?? 0),
      court_id: values.court_id || null,
      modality_id: values.modality_id || null,
      valid_from: values.valid_from || null,
      valid_until: values.valid_until || null,
      priority: Number(values.priority),
      is_active: values.is_active,
    };
    const path = { tenant_id: arena.tenant.id };
    try {
      const saved = await call(
        rule
          ? api.PATCH("/api/v1/tenants/{tenant_id}/pricing-rules/{rule_id}", {
              params: { path: { ...path, rule_id: rule.id } },
              body: { ...body, version: rule.version },
            })
          : api.POST("/api/v1/tenants/{tenant_id}/pricing-rules", { params: { path }, body }),
      );
      await refreshPrices(arena.tenant.id);
      onSaved(saved);
    } catch (error) {
      applyProblem(error, form.setError, [
        "name",
        "weekdays",
        "court_id",
        "modality_id",
        "valid_until",
      ]);
    }
  });

  return (
    <SheetForm
      form={form}
      title={rule ? rule.name : "Nova regra de preço"}
      description="Nos dias e horas da regra, este valor substitui o preço base."
      submitLabel={rule ? "Salvar regra" : "Criar regra"}
      readOnly={arena.readOnly}
      danger={rule && <DeleteRule arena={arena} rule={rule} onDeleted={onClose} />}
      onSubmit={submit}
      onClose={onClose}
      onReload={async () => {
        const fresh = await queryClient.fetchQuery({
          ...pricingRulesQuery(arena.tenant.id),
          staleTime: 0,
        });
        onReload(fresh.find((item) => item.id === rule?.id));
      }}
    >
      <TextField
        label="Nome"
        placeholder="Noite"
        autoComplete="off"
        field={form.register("name")}
        error={errors.name?.message}
      />
      <MoneyField
        label="Preço"
        suffix="por hora"
        placeholder="140,00"
        field={form.register("price")}
        error={errors.price?.message}
      />
      <Controller
        control={form.control}
        name="weekdays"
        render={({ field }) => (
          <Choice
            label="Dias"
            error={errors.weekdays?.message}
            hint={
              <span className="flex flex-wrap gap-x-4">
                {groups.map(([label, days]) => (
                  <button
                    key={label}
                    type="button"
                    className="rounded-sm py-0.5 underline-offset-4 hover:underline max-sm:py-3"
                    onClick={() => field.onChange(days)}
                  >
                    {label}
                  </button>
                ))}
              </span>
            }
          >
            {(ids) => (
              <ToggleGroup
                {...ids}
                type="multiple"
                variant="outline"
                spacing={1}
                className="grid w-full grid-cols-7"
                value={field.value}
                onValueChange={field.onChange}
              >
                {weekOrder.map((day) => (
                  <ToggleGroupItem
                    key={day}
                    value={String(day)}
                    // O nome começa pelo texto visível, para funcionar também por comando de voz.
                    aria-label={`${shortDay(day)}, ${weekdayNames[day]}`}
                    className="px-0 capitalize max-sm:min-w-0"
                  >
                    {shortDay(day)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          </Choice>
        )}
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Das"
          type="time"
          field={form.register("start")}
          error={errors.start?.message}
        />
        <TextField
          label="Até"
          type="time"
          hint={nextDay && "Termina no dia seguinte."}
          field={form.register("end")}
          error={errors.end?.message}
        />
      </div>
      <FormField label="Quadra" error={errors.court_id?.message}>
        {(control) => (
          <NativeSelect {...form.register("court_id")} {...control}>
            <NativeSelectOption value="">Todas as quadras</NativeSelectOption>
            {courts.map((court) => (
              <NativeSelectOption key={court.id} value={court.id}>
                {court.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      {modalities.length > 0 && (
        <FormField label="Modalidade" error={errors.modality_id?.message}>
          {(control) => (
            <NativeSelect {...form.register("modality_id")} {...control}>
              <NativeSelectOption value="">Todas as modalidades</NativeSelectOption>
              {modalities.map((modality) => (
                <NativeSelectOption key={modality.id} value={modality.id}>
                  {modality.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      )}
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Vale a partir de"
          type="date"
          field={form.register("valid_from")}
          error={errors.valid_from?.message}
        />
        <TextField
          label="Vale até"
          type="date"
          field={form.register("valid_until")}
          error={errors.valid_until?.message}
        />
      </div>
      <FormField
        label="Prioridade"
        hint="Decide qual preço vale quando duas regras caem no mesmo horário."
      >
        {(control) => (
          <NativeSelect {...form.register("priority")} {...control}>
            {priorities.map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
            {rule && !known && (
              <NativeSelectOption value={String(rule.priority)}>
                Outra ({rule.priority})
              </NativeSelectOption>
            )}
          </NativeSelect>
        )}
      </FormField>
      <Controller
        control={form.control}
        name="is_active"
        render={({ field }) => (
          <SwitchField
            label="Regra ligada"
            hint="Desligada, ela fica guardada e não muda nenhum preço."
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
    </SheetForm>
  );
}

function DeleteRule({
  arena,
  rule,
  onDeleted,
}: {
  arena: Arena;
  rule: PricingRule;
  onDeleted: () => void;
}) {
  return (
    <ConfirmButton
      label="Apagar"
      title={`Apagar a regra ${rule.name}?`}
      text="Os horários dela voltam a usar o preço base ou outra regra. Reservas já feitas não mudam."
      confirm="Apagar regra"
      run={async () => {
        await call(
          api.DELETE("/api/v1/tenants/{tenant_id}/pricing-rules/{rule_id}", {
            params: { path: { tenant_id: arena.tenant.id, rule_id: rule.id } },
          }),
        );
        await refreshPrices(arena.tenant.id);
        onDeleted();
      }}
    />
  );
}
