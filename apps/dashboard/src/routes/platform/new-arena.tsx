import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { Link, useNavigate } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { arenaQuery, plansQuery } from "@/api/queries";
import { applyProblem, FormAlert, FormField, SubmitButton, TextField } from "@/components/form";
import { Page } from "@/components/shell";
import { LoadError } from "@/components/states";
import { arenaHost, toSlug } from "@/lib/format";
import { timezones } from "@/lib/labels";
import { useTitle } from "@/lib/use-title";

const schema = z.object({
  name: z.string().trim().min(2, "Informe o nome da arena.").max(80, "Use até 80 caracteres."),
  slug: z
    .string()
    .regex(
      /^(?!.*--)[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/,
      "Use de 3 a 40 letras minúsculas, números ou hifens.",
    ),
  plan_id: z.string().min(1, "Escolha um plano."),
  timezone: z.string(),
  owner_email: z.email("Informe um e-mail válido."),
});
type Values = z.infer<typeof schema>;

export function NewArenaPage() {
  useTitle("Nova arena");
  const navigate = useNavigate();
  const client = useQueryClient();
  const plans = useQuery(plansQuery);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      slug: "",
      plan_id: "",
      timezone: "America/Sao_Paulo",
      owner_email: "",
    },
  });
  const { errors, isSubmitting, dirtyFields } = form.formState;
  const [slug, planId] = useWatch({ control: form.control, name: ["slug", "plan_id"] });
  const plan = plans.data?.find((item) => item.id === planId);

  const submit = form.handleSubmit(async (body) => {
    try {
      const arena = await call(api.POST("/api/platform/tenants", { body }));
      client.setQueryData(arenaQuery(arena.id).queryKey, arena);
      client.invalidateQueries({ queryKey: ["platform", "arenas"] });
      navigate(`/platform/${arena.id}`, { replace: true });
    } catch (error) {
      applyProblem(error, form.setError, ["name", "slug", "plan_id", "timezone", "owner_email"]);
    }
  });

  if (plans.error) return <LoadError error={plans.error} onRetry={() => plans.refetch()} />;
  return (
    <Page
      title="Nova arena"
      back={{ to: "/platform", label: "Arenas" }}
      summary="Ao criar, o endereço já funciona e o proprietário recebe o convite por e-mail."
    >
      <form onSubmit={submit} noValidate className="max-w-lg">
        <FieldGroup className="gap-5">
          <FormAlert>{errors.root?.message}</FormAlert>
          <TextField
            label="Nome da arena"
            autoComplete="off"
            autoFocus
            field={form.register("name", {
              onChange: (event) => {
                // Sugere o endereço até a pessoa editar o campo.
                if (!dirtyFields.slug)
                  form.resetField("slug", { defaultValue: toSlug(event.target.value) });
              },
            })}
            error={errors.name?.message}
          />
          <TextField
            label="Endereço"
            hint={`A página ficará em ${arenaHost(slug || "nome-da-arena")}`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            field={form.register("slug")}
            error={errors.slug?.message}
          />
          <FormField label="Plano" hint={plan?.description} error={errors.plan_id?.message}>
            {(control) => (
              <NativeSelect {...form.register("plan_id")} {...control} disabled={!plans.data}>
                <NativeSelectOption value="" disabled>
                  {plans.data ? "Escolha um plano" : "Carregando planos"}
                </NativeSelectOption>
                {plans.data?.map((item) => (
                  <NativeSelectOption key={item.id} value={item.id}>
                    {item.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField
            label="Fuso horário"
            hint="Define o horário das reservas."
            error={errors.timezone?.message}
          >
            {(control) => (
              <NativeSelect {...form.register("timezone")} {...control}>
                {timezones.map(([value, label]) => (
                  <NativeSelectOption key={value} value={value}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <TextField
            label="E-mail do proprietário"
            type="email"
            autoComplete="off"
            field={form.register("owner_email")}
            error={errors.owner_email?.message}
          />
          <div className="flex gap-3">
            <SubmitButton pending={isSubmitting}>Criar arena</SubmitButton>
            <Button variant="outline" asChild>
              <Link to="/platform">Cancelar</Link>
            </Button>
          </div>
        </FieldGroup>
      </form>
    </Page>
  );
}
