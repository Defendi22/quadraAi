import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@quadraai/ui/components/badge";
import { Input } from "@quadraai/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Textarea } from "@quadraai/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import {
  type PaymentMethods,
  type PaymentPolicy,
  paymentMethodsQuery,
  paymentPolicyQuery,
  refreshPayments,
} from "@/api/settings";
import { Block, SaveBar, useEditor } from "@/components/editor";
import {
  applyProblem,
  Choice,
  FormAlert,
  FormField,
  MoneyField,
  SwitchField,
  TextField,
} from "@/components/form";
import { ItemRow } from "@/components/items";
import { useOrder } from "@/components/order";
import { SheetForm } from "@/components/sheet-form";
import { LoadError } from "@/components/states";
import { moneyText, parseMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { SettingsLoading } from "./layout";

type Method = PaymentMethods["methods"][number];
const methodLabels: Record<Method["method"], string> = {
  pix: "PIX",
  cash: "Dinheiro",
  credit_card: "Cartão de crédito",
  debit_card: "Cartão de débito",
};

export function PaymentsPage() {
  useTitle("Pagamentos");
  const arena = useArena();
  const policy = useQuery(paymentPolicyQuery(arena.tenant.id));
  const methods = useQuery(paymentMethodsQuery(arena.tenant.id));
  const failed = [policy, methods].find((query) => query.error && !query.data);
  if (failed) return <LoadError error={failed.error} onRetry={() => failed.refetch()} />;
  if (!policy.data || !methods.data) return <SettingsLoading />;
  return <PolicyForm arena={arena} policy={policy.data} methods={methods.data} />;
}

type Deposit = { policy: string; deposit_type: string };
const usesPercent = (v: Deposit) => v.policy === "deposit" && v.deposit_type === "percent";
const usesAmount = (v: Deposit) => v.policy === "deposit" && v.deposit_type === "fixed";

const schema = z
  .object({
    policy: z.enum(["on_site", "deposit", "full"]),
    deposit_type: z.enum(["percent", "fixed"]),
    percent: z.string(),
    amount: z.string(),
    pix_key_type: z.enum(["cpf", "cnpj", "email", "phone", "random"]),
    pix_key: z.string().trim(),
    pix_holder_name: z.string().trim().max(120, "Use até 120 caracteres."),
  })
  .refine((v) => !usesPercent(v) || /^[1-9]\d?$/.test(v.percent.trim()), {
    path: ["percent"],
    message: "Use um número de 1 a 99.",
  })
  .refine((v) => !usesAmount(v) || (parseMoney(v.amount) ?? 0) > 0, {
    path: ["amount"],
    message: "Escreva um valor como 50 ou 50,50.",
  });
type Values = z.infer<typeof schema>;

const valuesOf = (data: PaymentPolicy): Values => ({
  policy: data.policy,
  deposit_type: data.deposit_type ?? "percent",
  percent: data.deposit_type === "percent" ? String(data.deposit_value) : "",
  amount: data.deposit_type === "fixed" ? moneyText(data.deposit_value ?? 0) : "",
  pix_key_type: data.pix_key_type ?? "cnpj",
  pix_key: data.pix_key ?? "",
  pix_holder_name: data.pix_holder_name ?? "",
});

const policies: [value: Values["policy"], label: string][] = [
  ["on_site", "Tudo no local"],
  ["deposit", "Um sinal antes"],
  ["full", "Tudo antes"],
];
const keyTypes: [value: Values["pix_key_type"], label: string][] = [
  ["cnpj", "CNPJ"],
  ["cpf", "CPF"],
  ["email", "E-mail"],
  ["phone", "Celular"],
  ["random", "Chave aleatória"],
];

function PolicyForm({
  arena,
  policy,
  methods,
}: {
  arena: Arena;
  policy: PaymentPolicy;
  methods: PaymentMethods;
}) {
  const tenantId = arena.tenant.id;
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: valuesOf(policy) });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record: policy,
    valuesOf,
    current: async () => {
      await refreshPayments(tenantId);
      return queryClient.fetchQuery({ ...paymentPolicyQuery(tenantId), staleTime: 0 });
    },
  });
  const chosen = form.watch(["policy", "deposit_type"]);
  const current = { policy: chosen[0], deposit_type: chosen[1] };

  const submit = form.handleSubmit(async (values) => {
    const deposit = values.policy === "deposit";
    try {
      const saved = await call(
        api.PUT("/api/v1/tenants/{tenant_id}/payment-settings", {
          params: { path: { tenant_id: tenantId } },
          body: {
            version: editor.version.current,
            policy: values.policy,
            deposit_type: deposit ? values.deposit_type : null,
            deposit_value: usesPercent(values)
              ? Number(values.percent)
              : usesAmount(values)
                ? parseMoney(values.amount)
                : null,
            // Só valem com pagamento online, que ainda não existe. A tela não oferece e não apaga.
            require_payment_to_confirm:
              values.policy !== "on_site" && policy.require_payment_to_confirm,
            payment_timeout_minutes: policy.payment_timeout_minutes,
            pix_key: values.pix_key || null,
            pix_key_type: values.pix_key ? values.pix_key_type : null,
            pix_holder_name: values.pix_key ? values.pix_holder_name || null : null,
          },
        }),
      );
      editor.saved(saved);
      await refreshPayments(tenantId);
    } catch (error) {
      const refusal = asProblem(error).fields.deposit_value;
      if (refusal) {
        form.setError(usesPercent(values) ? "percent" : "amount", { message: refusal });
      } else {
        applyProblem(error, form.setError, ["policy", "pix_key", "pix_holder_name"]);
      }
    }
  });

  return (
    <>
      <Methods
        arena={arena}
        data={methods}
        onSaved={(version) => {
          // As duas partes dividem a versão. A mudança foi desta tela, então não é conflito.
          if (editor.version.current === methods.version) editor.version.current = version;
        }}
      />
      <form onSubmit={submit} noValidate className="pt-2">
        <fieldset disabled={arena.readOnly} className="flex min-w-0 flex-col">
          <Block
            title="Quando o cliente paga"
            text="No dia do jogo ou antes, para garantir a reserva."
          >
            <Controller
              control={form.control}
              name="policy"
              render={({ field }) => (
                <Choice label="Pagamento" error={errors.policy?.message}>
                  {(ids) => (
                    <ToggleGroup
                      {...ids}
                      type="single"
                      variant="outline"
                      spacing={1}
                      className="flex-wrap"
                      value={field.value}
                      onValueChange={(next) => next && field.onChange(next)}
                    >
                      {policies.map(([value, label]) => (
                        <ToggleGroupItem key={value} value={value}>
                          {label}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  )}
                </Choice>
              )}
            />
            {current.policy === "deposit" && (
              <Controller
                control={form.control}
                name="deposit_type"
                render={({ field }) => (
                  <Choice label="O sinal é">
                    {(ids) => (
                      <ToggleGroup
                        {...ids}
                        type="single"
                        variant="outline"
                        spacing={1}
                        value={field.value}
                        onValueChange={(next) => next && field.onChange(next)}
                      >
                        <ToggleGroupItem value="percent">Parte do total</ToggleGroupItem>
                        <ToggleGroupItem value="fixed">Valor fixo</ToggleGroupItem>
                      </ToggleGroup>
                    )}
                  </Choice>
                )}
              />
            )}
            {usesPercent(current) && (
              <div className="w-28">
                {" "}
                <FormField label="Porcentagem" error={errors.percent?.message}>
                  {(control) => (
                    <div className="relative">
                      <Input
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder="30"
                        {...form.register("percent")}
                        {...control}
                        className="pr-8 tabular-nums"
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted-foreground text-sm"
                      >
                        %
                      </span>
                    </div>
                  )}
                </FormField>
              </div>
            )}
            {usesAmount(current) && (
              <MoneyField
                label="Valor do sinal"
                placeholder="50,00"
                field={form.register("amount")}
                error={errors.amount?.message}
              />
            )}
            {current.policy !== "on_site" && (
              <p className="text-muted-foreground text-sm">
                O horário já fica reservado e o pagamento aparece como pendente até a equipe
                registrar o PIX. Para conferir antes, ligue a aprovação em{" "}
                <Link
                  to={`${arena.base}/configuracoes/reservas`}
                  className="text-foreground underline underline-offset-4"
                >
                  Reservas
                </Link>
                .
              </p>
            )}
          </Block>
          <Block
            title="Chave PIX"
            text="O dinheiro vai direto para a sua conta. O QuadraAI não movimenta valores."
          >
            <FormField label="Tipo da chave">
              {(control) => (
                <NativeSelect {...form.register("pix_key_type")} {...control}>
                  {keyTypes.map(([value, label]) => (
                    <NativeSelectOption key={value} value={value}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <TextField
              label="Chave"
              autoComplete="off"
              autoCapitalize="none"
              field={form.register("pix_key")}
              error={errors.pix_key?.message}
            />
            <TextField
              label="Nome de quem recebe"
              hint="Como aparece no banco, para o cliente conferir antes de pagar."
              autoComplete="off"
              field={form.register("pix_holder_name")}
              error={errors.pix_holder_name?.message}
            />
          </Block>
        </fieldset>
        {!arena.readOnly && <SaveBar form={form} editor={editor} label="Salvar pagamento" />}
      </form>
    </>
  );
}

function Methods({
  arena,
  data,
  onSaved,
}: {
  arena: Arena;
  data: PaymentMethods;
  onSaved: (version: number) => void;
}) {
  const tenantId = arena.tenant.id;
  const [editing, setEditing] = useState<Method>();
  const save = async (methods: Method[]) => {
    const saved = await call(
      api.PUT("/api/v1/tenants/{tenant_id}/payment-methods", {
        params: { path: { tenant_id: tenantId } },
        body: {
          version: data.version,
          methods: methods.map(({ method, is_active, instructions }) => ({
            method,
            is_active,
            instructions,
          })),
        },
      }),
    );
    onSaved(saved.version);
    queryClient.setQueryData(paymentMethodsQuery(tenantId).queryKey, saved);
    return saved;
  };
  const items = data.methods.map((item) => ({
    ...item,
    id: item.method,
    name: methodLabels[item.method],
  }));
  const order = useOrder(items, paymentMethodsQuery(tenantId).queryKey, (ids) =>
    save(ids.flatMap((id) => data.methods.filter((item) => item.method === id))),
  );
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-semibold text-base">Formas aceitas no local</h2>
      <FormAlert>{order.error}</FormAlert>
      <ul className="border-rule border-b">
        {items.map((item, index) => (
          <ItemRow
            key={item.id}
            name={item.name}
            badge={!item.is_active && <Badge variant="neutral">Não aceita</Badge>}
            details={item.instructions}
            menu={!arena.readOnly && order.menu(item, index)}
            onOpen={() => setEditing(item)}
          />
        ))}
      </ul>
      {editing && (
        <MethodSheet
          key={`${editing.method} ${data.version}`}
          readOnly={arena.readOnly}
          method={editing}
          onClose={() => setEditing(undefined)}
          onSave={(next) =>
            save(data.methods.map((item) => (item.method === next.method ? next : item)))
          }
        />
      )}
    </section>
  );
}

const methodSchema = z.object({
  is_active: z.boolean(),
  instructions: z.string().trim().max(300, "Use até 300 caracteres."),
});

function MethodSheet({
  readOnly,
  method,
  onClose,
  onSave,
}: {
  readOnly: boolean;
  method: Method;
  onClose: () => void;
  onSave: (method: Method) => Promise<unknown>;
}) {
  const form = useForm({
    resolver: zodResolver(methodSchema),
    defaultValues: { is_active: method.is_active, instructions: method.instructions ?? "" },
  });
  const { errors } = form.formState;
  const submit = form.handleSubmit(async ({ is_active, instructions }) => {
    try {
      await onSave({ ...method, is_active, instructions: instructions || null });
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, []);
    }
  });
  return (
    <SheetForm
      form={form}
      title={methodLabels[method.method]}
      description="Aparece para o cliente antes de reservar."
      submitLabel="Salvar"
      readOnly={readOnly}
      onSubmit={submit}
      onClose={onClose}
    >
      <Controller
        control={form.control}
        name="is_active"
        render={({ field }) => (
          <SwitchField
            label="A arena aceita"
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
      <FormField label="Orientação para o cliente" error={errors.instructions?.message}>
        {(control) => (
          <Textarea
            rows={3}
            placeholder="Pague na recepção antes do jogo"
            {...form.register("instructions")}
            {...control}
          />
        )}
      </FormField>
    </SheetForm>
  );
}
