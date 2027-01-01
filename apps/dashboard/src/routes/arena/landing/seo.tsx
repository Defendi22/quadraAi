import { zodResolver } from "@hookform/resolvers/zod";
import { FieldGroup } from "@quadraai/ui/components/field";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { refreshPreview, type Seo, seoQuery } from "@/api/landing";
import { queryClient } from "@/api/queries";
import { settingsQuery } from "@/api/settings";
import { SaveBar, useEditor } from "@/components/editor";
import { applyProblem, FormField, TextField } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { Photos } from "@/components/photos";
import { LoadError } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { usePageEditor } from "./layout";

const TITLE = 70;
const DESCRIPTION = 170;
const text = (max: number) => z.string().trim().max(max, `Use até ${max} caracteres.`);
const schema = z.object({
  seo_title: text(TITLE),
  seo_description: text(DESCRIPTION),
  images: z.array(z.string()),
});
type Values = z.infer<typeof schema>;
const valuesOf = (data: Seo): Values => ({
  seo_title: data.seo_title ?? "",
  seo_description: data.seo_description ?? "",
  images: data.seo_image_id ? [data.seo_image_id] : [],
});

export function SeoPage() {
  useTitle("Busca");
  const { tenant } = usePageEditor();
  const seo = useQuery(seoQuery(tenant.id));
  if (seo.data) return <SeoForm seo={seo.data} />;
  if (seo.error) return <LoadError error={seo.error} onRetry={() => seo.refetch()} />;
  return <ItemsLoading label="Carregando os textos de busca" />;
}

function SeoForm({ seo }: { seo: Seo }) {
  const { tenant, context, readOnly, preview } = usePageEditor();
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: valuesOf(seo) });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record: seo,
    valuesOf,
    current: () => queryClient.fetchQuery({ ...seoQuery(tenant.id), staleTime: 0 }),
  });
  const typed = useWatch({ control: form.control });
  // O texto automático só é conhecido enquanto a arena não salvou o próprio.
  const automatic = preview?.page.seo;
  const title = typed.seo_title?.trim() || (seo.seo_title ? "" : automatic?.title);
  const description =
    typed.seo_description?.trim() || (seo.seo_description ? "" : automatic?.description);

  const submit = form.handleSubmit(async (values) => {
    try {
      const saved = await call(
        api.PUT("/api/v1/tenants/{tenant_id}/landing/seo", {
          params: { path: { tenant_id: tenant.id } },
          body: {
            seo_title: values.seo_title || null,
            seo_description: values.seo_description || null,
            seo_image_id: values.images[0] ?? null,
            version: editor.version.current,
          },
        }),
      );
      editor.saved(saved);
      queryClient.setQueryData(seoQuery(tenant.id).queryKey, saved);
      await Promise.all([
        refreshPreview(tenant.id),
        queryClient.invalidateQueries({ queryKey: settingsQuery(tenant.id).queryKey }),
      ]);
    } catch (error) {
      applyProblem(error, form.setError, ["seo_title", "seo_description"]);
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col pb-7">
        <FieldGroup className="gap-6">
          <figure className="flex flex-col gap-2">
            <figcaption className="font-medium text-sm">Como aparece no Google</figcaption>
            <div className="flex flex-col gap-0.5 rounded-lg border p-4">
              <span className="truncate text-[13px] text-muted-foreground">
                {context.public_url?.replace(/^https?:\/\//, "")}
              </span>
              <span className="font-medium text-base">{title || "Título automático"}</span>
              <span className="text-muted-foreground text-sm">
                {description || "Descrição automática"}
              </span>
            </div>
          </figure>
          <TextField
            label="Título"
            autoComplete="off"
            placeholder={seo.seo_title ? undefined : automatic?.title}
            hint={count(typed.seo_title, TITLE)}
            field={form.register("seo_title")}
            error={errors.seo_title?.message}
          />
          <FormField
            label="Descrição"
            hint={count(typed.seo_description, DESCRIPTION)}
            error={errors.seo_description?.message}
          >
            {(control) => (
              <Textarea
                rows={4}
                placeholder={seo.seo_description ? undefined : automatic?.description}
                {...form.register("seo_description")}
                {...control}
              />
            )}
          </FormField>
          <fieldset className="flex min-w-0 flex-col">
            <legend className="mb-1 font-medium text-sm">Foto para compartilhar</legend>
            <p className="mb-3 text-muted-foreground text-sm">
              Aparece quando alguém envia o link no WhatsApp ou nas redes sociais.
            </p>
            <Controller
              control={form.control}
              name="images"
              render={({ field }) => (
                <Photos
                  tenantId={tenant.id}
                  value={field.value}
                  onChange={field.onChange}
                  disabled={readOnly}
                  max={1}
                  placeholder="Fachada da arena à noite"
                />
              )}
            />
          </fieldset>
        </FieldGroup>
      </fieldset>
      {!readOnly && <SaveBar form={form} editor={editor} label="Salvar busca" />}
    </form>
  );
}

const count = (value: string | undefined, max: number) =>
  value ? `${value.trim().length} de ${max} caracteres.` : "Em branco, usamos o texto sugerido.";
