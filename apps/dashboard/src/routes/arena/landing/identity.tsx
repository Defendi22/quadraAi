import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { FieldGroup } from "@quadraai/ui/components/field";
import { Input } from "@quadraai/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { Controller, type UseFormReturn, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type Branding, type BrandingDraft, brandingQuery, refreshPreview } from "@/api/landing";
import { queryClient } from "@/api/queries";
import { SaveBar, useEditor } from "@/components/editor";
import { applyProblem, FormField } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { Photos } from "@/components/photos";
import { LoadError } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { useDraft, usePageEditor } from "./layout";

const fonts = {
  "ibm-plex-sans": "IBM Plex Sans, clara e direta",
  archivo: "Archivo, larga e firme",
  barlow: "Barlow, esportiva",
  manrope: "Manrope, arredondada",
  "source-serif": "Source Serif, clássica, com serifa",
} satisfies Record<BrandingDraft["font_key"], string>;
type FontKey = keyof typeof fonts;

const color = z
  .string()
  .trim()
  .regex(/^#[0-9a-f]{6}$/i, "Use um código como #1f6f4a.");
const schema = z.object({
  primary_color: color,
  secondary_color: color,
  font_key: z.enum(Object.keys(fonts) as [FontKey, ...FontKey[]]),
  logo: z.array(z.string()),
  favicon: z.array(z.string()),
});
type Values = z.infer<typeof schema>;

const valuesOf = (data: Branding): Values => ({
  primary_color: data.primary_color,
  secondary_color: data.secondary_color,
  font_key: data.font_key,
  logo: data.logo_media_id ? [data.logo_media_id] : [],
  favicon: data.favicon_media_id ? [data.favicon_media_id] : [],
});
const bodyOf = ({ logo, favicon, ...look }: Values): BrandingDraft => ({
  ...look,
  template_key: "classic",
  logo_media_id: logo[0] ?? null,
  favicon_media_id: favicon[0] ?? null,
});

export function IdentityPage() {
  useTitle("Identidade");
  const { tenant } = usePageEditor();
  const branding = useQuery(brandingQuery(tenant.id));
  if (branding.data) return <IdentityForm branding={branding.data} />;
  if (branding.error) {
    return <LoadError error={branding.error} onRetry={() => branding.refetch()} />;
  }
  return <ItemsLoading label="Carregando a identidade" />;
}

function IdentityForm({ branding }: { branding: Branding }) {
  const { tenant, readOnly, preview } = usePageEditor();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: valuesOf(branding),
  });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record: branding,
    valuesOf,
    current: () => queryClient.fetchQuery({ ...brandingQuery(tenant.id), staleTime: 0 }),
  });
  const typed = schema.safeParse(useWatch({ control: form.control }));
  useDraft(typed.success ? { branding: bodyOf(typed.data) } : undefined);

  const submit = form.handleSubmit(async (values) => {
    try {
      const saved = await call(
        api.PUT("/api/v1/tenants/{tenant_id}/branding", {
          params: { path: { tenant_id: tenant.id } },
          body: { ...bodyOf(values), version: editor.version.current },
        }),
      );
      editor.saved(saved);
      queryClient.setQueryData(brandingQuery(tenant.id).queryKey, saved);
      await refreshPreview(tenant.id);
    } catch (error) {
      applyProblem(error, form.setError, ["primary_color", "secondary_color", "font_key"]);
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col pb-7">
        <FieldGroup className="gap-6">
          <ColorField
            form={form}
            name="primary_color"
            label="Cor principal"
            hint="Botões e o fundo dos preços."
            error={errors.primary_color?.message}
          />
          <ColorField
            form={form}
            name="secondary_color"
            label="Cor secundária"
            hint="O fundo do contato e os detalhes."
            error={errors.secondary_color?.message}
          />
          {/* A API calcula o texto que se lê sobre cada cor e avisa quando a dupla não funciona. */}
          <div role="status" className="flex flex-col gap-2 empty:hidden">
            {preview?.color_warnings.map((warning) => (
              <Alert key={warning} variant="warning">
                <TriangleAlertIcon />
                <AlertDescription>{warning}</AlertDescription>
              </Alert>
            ))}
          </div>
          <FormField label="Letra" error={errors.font_key?.message}>
            {(control) => (
              <NativeSelect {...form.register("font_key")} {...control}>
                {Object.entries(fonts).map(([key, label]) => (
                  <NativeSelectOption key={key} value={key}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
          {(["logo", "favicon"] as const).map((kind) => (
            <fieldset key={kind} className="flex min-w-0 flex-col">
              <legend className="mb-1 font-medium text-sm">
                {kind === "logo" ? "Logotipo" : "Ícone da aba"}
              </legend>
              <p className="mb-3 text-muted-foreground text-sm">
                {kind === "logo"
                  ? "Fica no alto da página. Sem ele, aparece o nome da arena."
                  : "A imagem pequena na aba do navegador. Prefira um arquivo quadrado."}
              </p>
              <Controller
                control={form.control}
                name={kind}
                render={({ field }) => (
                  <Photos
                    tenantId={tenant.id}
                    kind={kind}
                    value={field.value}
                    onChange={field.onChange}
                    disabled={readOnly}
                    max={1}
                  />
                )}
              />
            </fieldset>
          ))}
        </FieldGroup>
      </fieldset>
      {!readOnly && <SaveBar form={form} editor={editor} label="Salvar identidade" />}
    </form>
  );
}

/** A amostra abre o seletor do aparelho. O código serve para quem já tem a cor da marca. */
function ColorField({
  form,
  name,
  label,
  hint,
  error,
}: {
  form: UseFormReturn<Values>;
  name: "primary_color" | "secondary_color";
  label: string;
  hint: string;
  error: string | undefined;
}) {
  return (
    <Controller
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormField label={label} hint={hint} error={error}>
          {(control) => (
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label={`${label}: escolher na paleta`}
                value={color.safeParse(field.value).success ? field.value : "#ffffff"}
                onChange={(event) => field.onChange(event.target.value)}
                className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-background p-1 max-sm:h-11"
              />
              <Input
                {...field}
                {...control}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={7}
                className="max-w-32 tabular-nums"
              />
            </div>
          )}
        </FormField>
      )}
    />
  );
}
