import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import type { Court } from "@/api/arena";
import { api, call, type Schemas } from "@/api/client";
import { queryClient } from "@/api/queries";
import { type BookingRules, bookingRulesQuery, refreshBookingRules } from "@/api/settings";
import { ConfirmButton } from "@/components/confirm";
import { Block, SaveBar, useEditor } from "@/components/editor";
import { applyProblem, FormField } from "@/components/form";
import { LoadError } from "@/components/states";
import { plural } from "@/lib/format";
import { useTitle } from "@/lib/use-title";
import { duration } from "@/lib/week";
import { type Arena, useArena } from "../../tenant";
import { CourtScope, SettingsLoading, useCourtScope } from "./layout";

type Rules = Schemas["BookingRulesFields"];
type Key = keyof Rules;
type Rule = {
  key: Key;
  label: string;
  hint?: string;
  options: number[];
  text: (n: number) => string;
};

const zero = (label: string) => (minutes: number) => (minutes === 0 ? label : duration(minutes));
const before = (minutes: number) =>
  minutes === 0 ? "Até a hora do jogo" : `Até ${duration(minutes)} antes`;
const changes = [0, 60, 120, 180, 360, 720, 1440, 2880, 4320, 10080];

const blocks: { title: string; text: string; rules: Rule[] }[] = [
  {
    title: "Duração",
    text: "Quanto tempo o cliente pode reservar de uma vez.",
    rules: [
      {
        key: "min_duration_minutes",
        label: "Duração mínima",
        options: [30, 45, 60, 90, 120],
        text: duration,
      },
      {
        key: "max_duration_minutes",
        label: "Duração máxima",
        options: [60, 90, 120, 180, 240, 300, 360, 480],
        text: duration,
      },
      {
        key: "duration_step_minutes",
        label: "Aumenta de",
        hint: "Com 30 min, dá para reservar 1h, 1h30, 2h.",
        options: [15, 30, 60],
        text: (n) => `${duration(n)} em ${duration(n)}`,
      },
    ],
  },
  {
    title: "Início do jogo",
    text: "Os horários oferecidos na agenda.",
    rules: [
      {
        key: "start_step_minutes",
        label: "Começa a cada",
        options: [15, 30, 60, 90, 120],
        text: duration,
      },
      {
        key: "buffer_minutes",
        label: "Intervalo entre reservas",
        hint: "Tempo livre para limpar ou arrumar a quadra.",
        options: [0, 5, 10, 15, 30, 60],
        text: zero("Sem intervalo"),
      },
      {
        key: "late_tolerance_minutes",
        label: "Tolerância de atraso",
        options: [0, 5, 10, 15, 20, 30],
        text: zero("Sem tolerância"),
      },
    ],
  },
  {
    title: "Antecedência",
    text: "Quando o cliente pode reservar pela página.",
    rules: [
      {
        key: "min_advance_minutes",
        label: "Antecedência mínima",
        options: [0, 30, 60, 120, 180, 360, 720, 1440, 2880],
        text: (n) => (n === 0 ? "Até a hora do jogo" : `${duration(n)} antes`),
      },
      {
        key: "max_advance_days",
        label: "Antecedência máxima",
        options: [7, 14, 15, 30, 45, 60, 90, 180, 365],
        text: (n) => plural(n, "dia antes", "dias antes"),
      },
      {
        key: "max_open_per_customer",
        label: "Reservas futuras por cliente",
        options: [1, 2, 3, 4, 5, 10, 20],
        text: (n) => `Até ${n}`,
      },
    ],
  },
  {
    title: "Confirmação",
    text: "O que acontece quando o cliente pede um horário.",
    rules: [
      {
        key: "requires_approval",
        label: "A reserva é confirmada",
        options: [0, 1],
        text: (n) => (n ? "Depois que a equipe aprovar" : "Na hora"),
      },
      {
        key: "approval_timeout_minutes",
        label: "Prazo para a equipe responder",
        hint: "Só vale quando há aprovação. Depois do prazo, o horário volta a ficar livre.",
        options: [30, 60, 120, 360, 720, 1440, 2880],
        text: duration,
      },
    ],
  },
  {
    title: "Mudanças pelo cliente",
    text: "Até quando ele cancela ou remarca sem falar com a arena.",
    rules: [
      { key: "cancel_until_minutes", label: "Cancelar", options: changes, text: before },
      { key: "reschedule_until_minutes", label: "Remarcar", options: changes, text: before },
      {
        key: "max_reschedules",
        label: "Quantas vezes pode remarcar",
        options: [0, 1, 2, 3, 5],
        text: (n) => (n === 0 ? "Nenhuma" : plural(n, "vez", "vezes")),
      },
    ],
  },
];
const keys = blocks.flatMap((block) => block.rules.map((rule) => rule.key));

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
type Values = Record<Key, string>;
type Record_ = { version: number; values: Partial<Record<Key, number | boolean | null>> };
const recordOf = (rules: BookingRules, court: Court | undefined): Record_ => {
  if (!court) return { version: rules.version, values: rules.default };
  const own = rules.courts.find((item) => item.court_id === court.id);
  return { version: own?.version ?? 0, values: own?.overrides ?? {} };
};
const valuesOf = ({ values }: Record_) =>
  Object.fromEntries(
    keys.map((key) => [key, values[key] == null ? "" : String(Number(values[key]))]),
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
    const parse = (key: Key) => {
      if (values[key] === "") return null;
      return key === "requires_approval" ? values[key] === "1" : Number(values[key]);
    };
    const body = {
      ...(Object.fromEntries(keys.map((key) => [key, parse(key)])) as Rules),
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
      applyProblem(error, form.setError, keys);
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
        {blocks.map((block) => (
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
