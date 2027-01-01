import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import type { Court } from "@/api/arena";
import { api, call } from "@/api/client";
import { queryClient } from "@/api/queries";
import { type BookingRules, bookingRulesQuery, refreshBookingRules } from "@/api/settings";
import { ConfirmButton } from "@/components/confirm";
import { Block, SaveBar, useEditor } from "@/components/editor";
import { applyProblem, FormField } from "@/components/form";
import { LoadError } from "@/components/states";
import { type RuleKey, type Rules, ruleBlocks, ruleKeys } from "@/lib/booking-rules";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { CourtScope, SettingsLoading, useCourtScope } from "./layout";

export function BookingRulesPage() {
  useTitle("Regras de reserva");
  const arena = useArena();
  const scope = useCourtScope(arena);
  const rules = useQuery(bookingRulesQuery(arena.tenant.id));
  if (rules.error && !rules.data) {
    return <LoadError error={rules.error} onRetry={() => rules.refetch()} />;
  }
  if (!rules.data || scope.waiting) return <SettingsLoading />;
  return (
    <>
      <CourtScope
        label="Regras de"
        courts={scope.courts}
        court={scope.court}
        custom={new Set(rules.data.courts.map((item) => item.court_id))}
        onChoose={scope.choose}
      />
      <RulesForm
        key={scope.court?.id ?? "arena"}
        arena={arena}
        rules={rules.data}
        court={scope.court}
      />
    </>
  );
}

/** Tudo vira texto no formulário. Vazio quer dizer "segue a arena". */
type Values = Record<RuleKey, string>;
type Record_ = { version: number; values: Partial<Record<RuleKey, number | boolean | null>> };
const recordOf = (rules: BookingRules, court: Court | undefined): Record_ => {
  if (!court) return { version: rules.version, values: rules.default };
  const own = rules.courts.find((item) => item.court_id === court.id);
  return { version: own?.version ?? 0, values: own?.overrides ?? {} };
};
const valuesOf = ({ values }: Record_) =>
  Object.fromEntries(
    ruleKeys.map((key) => [key, values[key] == null ? "" : String(Number(values[key]))]),
  ) as Values;

function RulesForm({
  arena,
  rules,
  court,
}: {
  arena: Arena;
  rules: BookingRules;
  court: Court | undefined;
}) {
  const tenantId = arena.tenant.id;
  const record = recordOf(rules, court);
  const form = useForm<Values>({ defaultValues: valuesOf(record) });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record,
    valuesOf,
    current: async () =>
      recordOf(
        await queryClient.fetchQuery({ ...bookingRulesQuery(tenantId), staleTime: 0 }),
        court,
      ),
  });
  const submit = form.handleSubmit(async (values) => {
    const parse = (key: RuleKey) => {
      if (values[key] === "") return null;
      return key === "requires_approval" ? values[key] === "1" : Number(values[key]);
    };
    const body = {
      ...(Object.fromEntries(ruleKeys.map((key) => [key, parse(key)])) as Rules),
      version: editor.version.current,
    };
    const path = { tenant_id: tenantId };
    try {
      const saved = await call(
        court
          ? api.PUT("/api/v1/tenants/{tenant_id}/booking-rules/courts/{court_id}", {
              params: { path: { ...path, court_id: court.id } },
              body,
            })
          : api.PUT("/api/v1/tenants/{tenant_id}/booking-rules", { params: { path }, body }),
      );
      editor.saved(recordOf(saved, court));
      await refreshBookingRules(tenantId);
    } catch (error) {
      applyProblem(error, form.setError, ruleKeys);
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      {court && (
        <p className="pb-6 text-muted-foreground text-sm">
          {court.name} segue as regras da arena. Mude aqui só o que é diferente nela.
        </p>
      )}
      <fieldset disabled={arena.readOnly} className="flex min-w-0 flex-col">
        {ruleBlocks.map((block) => (
          <Block key={block.title} title={block.title} text={block.text}>
            {block.rules.map((rule) => {
              const inherited = Number(rules.default[rule.key]);
              const saved = record.values[rule.key];
              const options = new Set(rule.options);
              // Um valor gravado por outro caminho continua disponível.
              if (saved != null) options.add(Number(saved));
              return (
                <FormField
                  key={rule.key}
                  label={rule.label}
                  hint={rule.hint}
                  error={errors[rule.key]?.message}
                >
                  {(control) => (
                    <NativeSelect {...form.register(rule.key)} {...control}>
                      {court && (
                        <NativeSelectOption value="">
                          Igual à arena: {rule.text(inherited)}
                        </NativeSelectOption>
                      )}
                      {[...options]
                        .sort((a, b) => a - b)
                        .map((value) => (
                          <NativeSelectOption key={value} value={String(value)}>
                            {rule.text(value)}
                          </NativeSelectOption>
                        ))}
                    </NativeSelect>
                  )}
                </FormField>
              );
            })}
          </Block>
        ))}
      </fieldset>
      {!arena.readOnly && (
        <SaveBar
          form={form}
          editor={editor}
          label={court ? `Salvar regras de ${court.name}` : "Salvar regras"}
        />
      )}
      {court && record.version > 0 && !arena.readOnly && (
        <ConfirmButton
          label="Voltar a seguir a arena"
          title={`${court.name} volta a seguir a arena?`}
          text="Todas as diferenças desta quadra são apagadas."
          confirm="Seguir a arena"
          run={async () => {
            await call(
              api.DELETE("/api/v1/tenants/{tenant_id}/booking-rules/courts/{court_id}", {
                params: { path: { tenant_id: tenantId, court_id: court.id } },
              }),
            );
            await refreshBookingRules(tenantId);
            await editor.reload();
          }}
        />
      )}
    </form>
  );
}
