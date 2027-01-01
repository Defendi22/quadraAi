import { zodResolver } from "@hookform/resolvers/zod";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Textarea } from "@quadraai/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import {
  type ArenaDetail,
  arenaQuery,
  type Contract,
  type Entitlements,
  type Plan,
  plansQuery,
  storeArena,
} from "@/api/console";
import { queryClient } from "@/api/queries";
import { applyProblem, Choice, FormField, MoneyField, TextField } from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { formatMoney, moneyText, parseMoney } from "@/lib/money";
import { contractStatuses } from "./contract-status";
import { inForce } from "./exception-sheet";
import { limitLabels } from "./limit-field";

const statuses = ["active", "trialing", "past_due"] as const;
const hints: Record<Values["status"], string> = {
  active: "Passado o vencimento, aparece como em atraso.",
  trialing: "Não entra na receita contratada.",
  past_due: "É só uma marca: a arena continua funcionando. Para bloquear, use Suspender.",
};

const schema = z
  .object({
    plan_id: z.string(),
    status: z.enum(statuses),
    price: z.string().refine((text) => text.trim() === "" || parseMoney(text) !== null, {
      message: "Escreva um valor como 199 ou 199,90.",
    }),
    current_period_end: z.string(),
    trial_ends_on: z.string(),
    internal_note: z.string().trim().max(1000, "Use até 1000 caracteres."),
  })
  .refine((values) => values.status !== "trialing" || values.trial_ends_on !== "", {
    path: ["trial_ends_on"],
    message: "Informe até quando vai o teste.",
  });
type Values = z.infer<typeof schema>;

/** O que a troca de plano faz com esta arena, contando as exceções que ela tem. */
export function planEffects(plan: Plan, rights: Entitlements): string[] {
  const names = rights.modules
    .filter((item) => item.enabled && item.available && item.released)
    .filter((item) => item.in_plan && !plan.modules.includes(item.key))
    .filter((item) => !inForce(item.exception))
    .map((item) => item.name);
  const effects = rights.limits
    .filter((item) => !inForce(item.exception))
    .flatMap((item) => {
      const limit = plan.limits[item.key as keyof Plan["limits"]];
      if (limit === null || item.used <= limit) return [];
      return `${limitLabels[item.key]}: a arena usa ${item.used} e o plano vai até ${limit}. Nada é desativado, mas ela não cria mais.`;
    });
  if (names.length > 0) {
    effects.unshift(`Param de funcionar: ${new Intl.ListFormat("pt-BR").format(names)}.`);
  }
  return effects;
}

export function ContractSheet({
  arena,
  contract,
  rights,
  onClose,
}: {
  arena: ArenaDetail;
  contract: Contract;
  rights?: Entitlements;
  onClose: () => void;
}) {
  const plans = useQuery(plansQuery);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      plan_id: contract.plan_id,
      status: statuses.find((status) => status === contract.status) ?? "past_due",
      price:
        contract.contracted_price_cents === null ? "" : moneyText(contract.contracted_price_cents),
      current_period_end: contract.current_period_end ?? "",
      trial_ends_on: contract.trial_ends_on ?? "",
      internal_note: contract.internal_note ?? "",
    },
  });
  const { errors } = form.formState;
  const [planId, status] = useWatch({ control: form.control, name: ["plan_id", "status"] });
  const plan = plans.data?.find((item) => item.id === planId);
  const effects = plan && rights && planId !== contract.plan_id ? planEffects(plan, rights) : [];

  const submit = form.handleSubmit(async (values) => {
    try {
      const saved = await call(
        api.PUT("/api/platform/tenants/{tenant_id}/subscription", {
          params: { path: { tenant_id: arena.id } },
          body: {
            version: contract.version,
            plan_id: values.plan_id,
            status: values.status,
            contracted_price_cents: values.price.trim() ? parseMoney(values.price) : null,
            current_period_end: values.current_period_end || null,
            trial_ends_on: values.trial_ends_on || null,
            internal_note: values.internal_note || null,
          },
        }),
      );
      onClose();
      await storeArena(saved);
    } catch (error) {
      applyProblem(error, form.setError, [
        "plan_id",
        "current_period_end",
        "trial_ends_on",
        "internal_note",
      ]);
    }
  });

  return (
    <SheetForm
      form={form}
      title={`Contrato de ${arena.name}`}
      description="Vale na hora. A cobrança continua sendo feita por fora."
      submitLabel="Salvar contrato"
      readOnly={false}
      onSubmit={submit}
      onClose={onClose}
      onReload={() => queryClient.invalidateQueries({ queryKey: arenaQuery(arena.id).queryKey })}
    >
      <FormField
        label="Plano"
        hint={
          effects.length > 0 ? (
            <span className="text-foreground">{effects.join(" ")}</span>
          ) : (
            plan?.description
          )
        }
        error={errors.plan_id?.message}
      >
        {(control) => (
          <NativeSelect
            {...form.register("plan_id", {
              onChange: (event) => {
                // O preço de tabela é só o ponto de partida: o combinado pode ser outro.
                const next = plans.data?.find((item) => item.id === event.target.value);
                const price =
                  next?.id === contract.plan_id
                    ? contract.contracted_price_cents
                    : next?.price_cents;
                if (typeof price === "number") form.setValue("price", moneyText(price));
              },
            })}
            {...control}
          >
            {/* Antes da lista chegar, o plano atual já aparece escolhido. */}
            {!plan && (
              <NativeSelectOption value={contract.plan_id}>{arena.plan_name}</NativeSelectOption>
            )}
            {plans.data
              ?.filter((item) => item.is_active || item.id === contract.plan_id)
              .map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  {item.name}
                </NativeSelectOption>
              ))}
          </NativeSelect>
        )}
      </FormField>
      <MoneyField
        label="Preço por mês"
        hint={
          plan && plan.price_cents !== null
            ? `O preço do plano é ${formatMoney(plan.price_cents)}.`
            : "Deixe em branco se ainda não foi combinado."
        }
        field={form.register("price")}
        error={errors.price?.message}
      />
      <Controller
        control={form.control}
        name="status"
        render={({ field }) => (
          <Choice label="Situação" hint={hints[field.value]}>
            {(ids) => (
              <ToggleGroup
                {...ids}
                type="single"
                variant="outline"
                spacing={1}
                value={field.value}
                onValueChange={(next) => next && field.onChange(next)}
              >
                {statuses.map((value) => (
                  <ToggleGroupItem key={value} value={value}>
                    {contractStatuses[value]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          </Choice>
        )}
      />
      {status === "trialing" ? (
        <TextField
          key="trial"
          type="date"
          label="Teste até"
          className="w-44"
          field={form.register("trial_ends_on")}
          error={errors.trial_ends_on?.message}
        />
      ) : (
        <TextField
          key="due"
          type="date"
          label="Vencimento"
          hint="Em branco, o contrato não vence."
          className="w-44"
          field={form.register("current_period_end")}
          error={errors.current_period_end?.message}
        />
      )}
      <FormField
        label="Observação interna"
        hint="A arena não vê este texto."
        error={errors.internal_note?.message}
      >
        {(control) => <Textarea rows={4} {...form.register("internal_note")} {...control} />}
      </FormField>
    </SheetForm>
  );
}
