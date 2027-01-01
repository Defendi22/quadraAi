import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Link, useNavigate, useParams } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type Plan, type PlanModule, planModulesQuery, plansQuery, storePlan } from "@/api/console";
import { queryClient } from "@/api/queries";
import { ConfirmDialog } from "@/components/confirm";
import { Block, SaveBar, useEditor } from "@/components/editor";
import {
  applyProblem,
  FormAlert,
  FormField,
  MoneyField,
  SwitchField,
  TextField,
} from "@/components/form";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { plural } from "@/lib/format";
import { moneyText, parseMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import {
  LimitField,
  limitLabels,
  limitMessage,
  limitText,
  limitValue,
  validLimit,
} from "./limit-field";

const back = { to: "/platform/planos", label: "Planos" };

export function NewPlanPage() {
  useTitle("Novo plano");
  return (
    <Page title="Novo plano" back={back}>
      <WithModules>{(modules) => <PlanForm modules={modules} />}</WithModules>
    </Page>
  );
}

export function PlanPage() {
  const { planId } = useParams();
  const plans = useQuery(plansQuery);
  const plan = plans.data?.find((item) => item.id === planId);
  useTitle(plan?.name ?? "Plano");
  if (plans.error && !plans.data) {
    return <LoadError error={plans.error} onRetry={() => plans.refetch()} />;
  }
  if (plans.data && !plan) {
    return (
      <Message
        title="Este plano não existe"
        action={
          <Button variant="outline" asChild>
            <Link to={back.to}>Ver os planos</Link>
          </Button>
        }
      >
        Confira o endereço e tente de novo.
      </Message>
    );
  }
  return (
    <Page
      title={plan?.name ?? "Plano"}
      back={back}
      summary={
        plan &&
        (plan.arenas > 0
          ? `${plural(plan.arenas, "arena tem", "arenas têm")} este plano. Mudar módulos e limites vale na hora.`
          : "Nenhuma arena tem este plano.")
      }
    >
      {plan ? (
        <WithModules>
          {(modules) => <PlanForm key={plan.id} plan={plan} modules={modules} />}
        </WithModules>
      ) : (
        <Loading />
      )}
    </Page>
  );
}

const Loading = () => (
  <div className="flex flex-col gap-6" aria-busy="true">
    <span className="sr-only">Carregando o plano</span>
    <Skeleton className="h-48 w-full" />
    <Skeleton className="h-72 w-full" />
  </div>
);

function WithModules({ children }: { children: (modules: PlanModule[]) => React.ReactNode }) {
  const modules = useQuery(planModulesQuery);
  if (modules.data) return children(modules.data);
  if (modules.error) {
    return <LoadError error={modules.error} onRetry={() => modules.refetch()} />;
  }
  return <Loading />;
}

const limit = z.object({ value: z.string(), free: z.boolean() }).refine(validLimit, limitMessage);
const schema = z.object({
  name: z.string().trim().min(2, "Dê um nome ao plano.").max(60, "Use até 60 caracteres."),
  description: z.string().trim().max(200, "Use até 200 caracteres."),
  price: z.string().refine((text) => text.trim() === "" || parseMoney(text) !== null, {
    message: "Escreva um valor como 199 ou 199,90.",
  }),
  is_active: z.boolean(),
  modules: z.array(z.string()),
  limits: z.object({ active_courts: limit, staff_users: limit }),
});
type Values = z.infer<typeof schema>;

const valuesOf = (plan: Plan): Values => ({
  name: plan.name,
  description: plan.description,
  price: plan.price_cents === null ? "" : moneyText(plan.price_cents),
  is_active: plan.is_active,
  modules: plan.modules,
  limits: {
    active_courts: limitText(plan.limits.active_courts),
    staff_users: limitText(plan.limits.staff_users),
  },
});
const empty: Values = {
  name: "",
  description: "",
  price: "",
  is_active: true,
  modules: ["online_booking"],
  limits: { active_courts: limitText(undefined), staff_users: limitText(undefined) },
};
const bodyOf = ({ price, limits, ...rest }: Values) => ({
  ...rest,
  price_cents: price.trim() ? parseMoney(price) : null,
  limits: {
    active_courts: limitValue(limits.active_courts),
    staff_users: limitValue(limits.staff_users),
  },
});

const limitKeys = ["active_courts", "staff_users"] as const;

/** O que as arenas do plano deixam de ter se ele for salvo assim. */
export function losses(plan: Plan, next: ReturnType<typeof bodyOf>, modules: PlanModule[]) {
  const smaller = (before: number | null, after: number | null) =>
    after !== null && (before === null || after < before);
  return [
    ...modules
      .filter(({ key }) => plan.modules.includes(key) && !next.modules.includes(key))
      .map(({ name }) => `${name} sai do plano.`),
    ...limitKeys
      .filter((key) => smaller(plan.limits[key], next.limits[key]))
      .map((key) => `${limitLabels[key]}: o limite cai para ${next.limits[key]}.`),
  ];
}

function PlanForm({ plan, modules }: { plan?: Plan; modules: PlanModule[] }) {
  const navigate = useNavigate();
  const [cuts, setCuts] = useState<string[]>([]);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: plan ? valuesOf(plan) : empty,
  });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record: plan,
    valuesOf,
    createdNotice: "Plano criado",
    current: async () => {
      const fresh = await queryClient.fetchQuery({ ...plansQuery, staleTime: 0 });
      return fresh.find((item) => item.id === plan?.id);
    },
  });
  const save = async (values: Values) => {
    const body = bodyOf(values);
    try {
      if (!plan) {
        const created = await call(api.POST("/api/platform/plans", { body }));
        editor.leave();
        storePlan(created);
        navigate(`/platform/planos/${created.id}`, { replace: true, state: { created: true } });
        return;
      }
      const saved = await call(
        api.PUT("/api/platform/plans/{plan_id}", {
          params: { path: { plan_id: plan.id } },
          body: { ...body, version: editor.version.current },
        }),
      );
      storePlan(saved);
      editor.saved(saved);
    } catch (error) {
      applyProblem(error, form.setError, ["name", "description", "modules"]);
    }
  };
  const submit = form.handleSubmit(async (values) => {
    const lost = plan && plan.arenas > 0 ? losses(plan, bodyOf(values), modules) : [];
    if (lost.length > 0) setCuts(lost);
    else await save(values);
  });
  return (
    <form onSubmit={submit} noValidate>
      <Block title="Dados" text="Como o plano aparece para você e para a arena.">
        <TextField
          label="Nome"
          autoComplete="off"
          field={form.register("name")}
          error={errors.name?.message}
        />
        <FormField label="Descrição" error={errors.description?.message}>
          {(control) => <Textarea rows={2} {...form.register("description")} {...control} />}
        </FormField>
        <MoneyField
          label="Preço por mês"
          hint={
            plan
              ? "Vale para contratos novos. Os que já existem mantêm o preço combinado."
              : "Deixe em branco se ainda não estiver definido."
          }
          field={form.register("price")}
          error={errors.price?.message}
        />
        <Controller
          control={form.control}
          name="is_active"
          render={({ field }) => (
            <SwitchField
              label="À venda"
              hint="Desligado, não aparece para arenas novas. Quem já tem o plano continua com ele."
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          )}
        />
      </Block>
      <Block
        title="Limites"
        text="Ao chegar no limite, a arena não cria mais. Nada do que já existe é apagado."
      >
        {limitKeys.map((key) => (
          <Controller
            key={key}
            control={form.control}
            name={`limits.${key}`}
            render={({ field, fieldState }) => (
              <LimitField
                label={limitLabels[key] ?? key}
                hint={
                  key === "staff_users" ? "Os convites em aberto também ocupam vaga." : undefined
                }
                value={field.value}
                onChange={field.onChange}
                error={fieldState.error?.message}
              />
            )}
          />
        ))}
      </Block>
      <Block title="Módulos" text="O que a arena pode ligar. Quem decide usar é ela.">
        <FormAlert>{errors.modules?.message}</FormAlert>
        <Controller
          control={form.control}
          name="modules"
          render={({ field }) => (
            <ModuleSwitches modules={modules} value={field.value} onChange={field.onChange} />
          )}
        />
      </Block>
      <SaveBar form={form} editor={editor} label={plan ? "Salvar" : "Criar plano"} />
      <ConfirmDialog
        open={cuts.length > 0}
        onOpenChange={(open) => !open && setCuts([])}
        title={`Diminuir o plano de ${plural(plan?.arenas ?? 0, "arena", "arenas")}?`}
        text={`${cuts.join(" ")} Vale na hora. Nenhum dado é apagado, e dá para voltar atrás.`}
        confirm="Salvar assim mesmo"
        run={async () => {
          await save(form.getValues());
          setCuts([]);
        }}
      />
    </form>
  );
}

function ModuleSwitches({
  modules,
  value,
  onChange,
}: {
  modules: PlanModule[];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const nameOf = (key: string | null) => modules.find((item) => item.key === key)?.name;
  const toggle = (item: PlanModule, on: boolean) => {
    if (on) {
      onChange([...value, item.key]);
      return;
    }
    // Sem a base, o que depende dela não funciona: sai junto.
    const dependents = modules.filter((other) => other.depends_on === item.key);
    const gone = [item.key, ...dependents.map((other) => other.key)];
    onChange(value.filter((key) => !gone.includes(key)));
  };
  return (
    <ul className="border-rule border-b">
      {modules.map((item) => {
        const missing = item.depends_on !== null && !value.includes(item.depends_on);
        return (
          <li key={item.key} className="flex flex-col gap-1.5 border-rule border-t py-3">
            <SwitchField
              label={item.name}
              hint={
                <>
                  {item.description}
                  {missing && ` Precisa de ${nameOf(item.depends_on)} no plano.`}
                </>
              }
              checked={value.includes(item.key)}
              disabled={missing}
              onCheckedChange={(on) => toggle(item, on)}
            />
            {!item.released && <Badge variant="neutral">Ainda não lançado</Badge>}
          </li>
        );
      })}
    </ul>
  );
}
