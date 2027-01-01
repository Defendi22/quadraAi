import { zodResolver } from "@hookform/resolvers/zod";
import { Textarea } from "@quadraai/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type ArenaDetail, arenaQuery, type Entitlements, storeArena } from "@/api/console";
import { queryClient } from "@/api/queries";
import { ConfirmButton } from "@/components/confirm";
import { applyProblem, Choice, FormField, TextField } from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { addDays, instantIn, todayIn } from "@/lib/week";
import { reasonSchema } from "./addresses";
import { LimitField, limitMessage, limitText, limitValue, validLimit } from "./limit-field";

export type Right =
  | ({ kind: "module" } & Entitlements["modules"][number])
  | ({ kind: "limit"; name: string } & Entitlements["limits"][number]);

/** O último dia em que a exceção vale. Ela termina à meia-noite seguinte, no relógio da arena. */
export const lastDay = (expiresAt: string, timezone: string) =>
  todayIn(timezone, new Date(Date.parse(expiresAt) - 1));

/** Vencida, ela continua à vista até alguém retirar, mas não vale mais. */
export const inForce = (exception: Right["exception"]) =>
  exception !== null && (!exception.expires_at || new Date(exception.expires_at) > new Date());

const schema = z.object({
  effect: z.enum(["grant", "deny"]),
  limit: z.object({ value: z.string(), free: z.boolean() }),
  until: z.string(),
  reason: reasonSchema,
});
type Values = z.infer<typeof schema>;

/** O que esta arena tem de diferente do plano dela, em um módulo ou em um limite. */
export function ExceptionSheet({
  arena,
  right,
  onClose,
}: {
  arena: ArenaDetail;
  right: Right;
  onClose: () => void;
}) {
  const { exception } = right;
  const today = todayIn(arena.timezone);
  const form = useForm<Values>({
    resolver: zodResolver(
      schema
        .refine((values) => right.kind === "module" || validLimit(values.limit), {
          path: ["limit"],
          message: limitMessage,
        })
        .refine((values) => !values.until || values.until >= today, {
          path: ["until"],
          message: "Escolha hoje ou um dia que ainda vem.",
        }),
    ),
    defaultValues: {
      effect: exception?.effect ?? (right.kind === "module" && right.in_plan ? "deny" : "grant"),
      limit: limitText(
        exception ? exception.limit_value : right.kind === "limit" ? right.in_plan : undefined,
      ),
      until: exception?.expires_at ? lastDay(exception.expires_at, arena.timezone) : "",
      reason: exception?.reason ?? "",
    },
  });
  const { errors } = form.formState;
  const path = { tenant_id: arena.id };

  const refresh = async () => {
    const fresh = await queryClient.fetchQuery({ ...arenaQuery(arena.id), staleTime: 0 });
    await storeArena(fresh);
  };
  const submit = form.handleSubmit(async ({ effect, limit, until, reason }) => {
    const subject =
      right.kind === "module"
        ? { module_key: right.key, effect }
        : {
            limit_key: right.key as "active_courts" | "staff_users",
            limit_value: limitValue(limit),
          };
    try {
      await call(
        api.POST("/api/platform/tenants/{tenant_id}/features", {
          params: { path },
          body: {
            ...subject,
            reason,
            expires_at: until ? instantIn(arena.timezone, addDays(until, 1), 0) : null,
          },
        }),
      );
      await refresh();
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["reason"]);
    }
  });

  return (
    <SheetForm
      form={form}
      title={right.name}
      description={`Vale só para ${arena.name}, por cima do plano ${arena.plan_name ?? ""}.`}
      submitLabel="Salvar exceção"
      readOnly={false}
      onSubmit={submit}
      onClose={onClose}
      danger={
        exception && (
          <ConfirmButton
            label="Retirar"
            title="Retirar a exceção?"
            text="Volta a valer o que está no plano. Nenhum dado é apagado."
            confirm="Retirar exceção"
            run={async () => {
              await call(
                api.DELETE("/api/platform/tenants/{tenant_id}/features/{feature_id}", {
                  params: { path: { ...path, feature_id: exception.id } },
                }),
              );
              await refresh();
              onClose();
            }}
          />
        )
      }
    >
      {right.kind === "module" ? (
        <Controller
          control={form.control}
          name="effect"
          render={({ field }) => (
            <Choice
              label="Para esta arena"
              hint={
                field.value === "grant"
                  ? "Fica disponível mesmo fora do plano. Quem liga é a arena."
                  : "Para de funcionar na hora, mesmo que o plano inclua."
              }
            >
              {(ids) => (
                <ToggleGroup
                  {...ids}
                  type="single"
                  variant="outline"
                  spacing={1}
                  value={field.value}
                  onValueChange={(next) => next && field.onChange(next)}
                >
                  <ToggleGroupItem value="grant">Liberar</ToggleGroupItem>
                  <ToggleGroupItem value="deny">Bloquear</ToggleGroupItem>
                </ToggleGroup>
              )}
            </Choice>
          )}
        />
      ) : (
        <Controller
          control={form.control}
          name="limit"
          render={({ field, fieldState }) => (
            <LimitField
              label="Limite desta arena"
              subject={right.name}
              hint={`O plano dá ${right.in_plan ?? "sem limite"}. A arena usa ${right.used}.`}
              value={field.value}
              onChange={field.onChange}
              error={fieldState.error?.message}
            />
          )}
        />
      )}
      <TextField
        type="date"
        label="Vale até"
        hint="Em branco, vale até você retirar."
        min={today}
        className="w-44"
        field={form.register("until")}
        error={errors.until?.message}
      />
      <FormField label="Motivo" hint="A arena não vê este texto." error={errors.reason?.message}>
        {(control) => <Textarea rows={3} {...form.register("reason")} {...control} />}
      </FormField>
    </SheetForm>
  );
}
