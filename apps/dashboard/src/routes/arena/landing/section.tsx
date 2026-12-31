import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";
import {
  Controller,
  type FieldArrayPath,
  type FieldPath,
  type UseFormReturn,
  useFieldArray,
  useForm,
  useWatch,
} from "react-hook-form";
import { Link, useParams } from "react-router";
import { api, call } from "@/api/client";
import { type LandingSection, putSection, type SectionType, sectionsQuery } from "@/api/landing";
import { asProblem, Problem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { SaveBar, useEditor } from "@/components/editor";
import { applyProblem, FormField, SwitchField, TextField } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { Photos } from "@/components/photos";
import { LoadError, Message } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import {
  type ButtonValues,
  contentOf,
  fieldOf,
  fieldsOf,
  maxImages,
  schema,
  showsError,
  targets,
  type Values,
  valuesOf,
} from "./content";
import { sectionInfo, typeOf } from "./info";
import { useDraft, usePageEditor } from "./layout";

export function SectionPage() {
  const params = useParams();
  const { tenant, base } = usePageEditor();
  const type = typeOf(params.section);
  const info = type && sectionInfo[type];
  useTitle(info?.label ?? "Página pública");
  const sections = useQuery(sectionsQuery(tenant.id));
  const section = sections.data?.items.find((item) => item.type === type);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Link
          to={`${base}/pagina`}
          className="flex w-fit items-center gap-1 rounded-sm text-muted-foreground text-sm underline-offset-4 hover:underline max-sm:py-2"
        >
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
          Todas as seções
        </Link>
        {info && (
          <>
            <h2 className="font-semibold text-lg leading-tight">{info.label}</h2>
            <p className="text-muted-foreground text-sm">{info.about}</p>
          </>
        )}
      </div>
      {section ? (
        <SectionForm key={section.id} section={section} />
      ) : sections.error ? (
        <LoadError error={sections.error} onRetry={() => sections.refetch()} />
      ) : sections.data ? (
        <Message title="Esta seção não existe">Volte à lista e escolha outra.</Message>
      ) : (
        <ItemsLoading label="Carregando a seção" />
      )}
    </div>
  );
}

type Form = UseFormReturn<Values>;

function SectionForm({ section }: { section: LandingSection }) {
  const { tenant, base, can, readOnly, preview } = usePageEditor();
  const { type } = section;
  const info = sectionInfo[type];
  const empty = preview?.hidden.some((item) => item.id === section.id && item.reason === "empty");
  const shown = (field: keyof Values) => fieldsOf[type].includes(field);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: valuesOf(section) });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record: section,
    valuesOf,
    current: async () => {
      const fresh = await queryClient.fetchQuery({ ...sectionsQuery(tenant.id), staleTime: 0 });
      return fresh.items.find((item) => item.id === section.id);
    },
  });
  const typed = schema.safeParse(useWatch({ control: form.control }));
  useDraft(
    typed.success
      ? // Quem edita uma seção desligada também precisa ver como ela fica.
        { section: { id: section.id, enabled: true, content: contentOf(type, typed.data) } }
      : undefined,
  );

  const submit = form.handleSubmit(async (values) => {
    try {
      const saved = await call(
        api.PATCH("/api/v1/tenants/{tenant_id}/landing/sections/{section_id}", {
          params: { path: { tenant_id: tenant.id, section_id: section.id } },
          body: { version: editor.version.current, content: contentOf(type, values) },
        }),
      );
      editor.saved(saved);
      await putSection(tenant.id, saved);
    } catch (error) {
      const { status, code, detail, fields } = asProblem(error);
      const named = Object.fromEntries(
        Object.entries(fields).map(([name, message]) => [fieldOf(type, name), message]),
      );
      applyProblem(
        new Problem(status, code, detail, named),
        form.setError,
        Object.keys(named).filter(showsError) as FieldPath<Values>[],
      );
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col pb-7">
        <FieldGroup className="gap-6">
          {!section.enabled && (
            <Alert variant="warning">
              <AlertDescription>
                Esta seção está desligada. Ela aparece na prévia só enquanto você edita.
              </AlertDescription>
            </Alert>
          )}
          {empty && info.source && (
            <Alert variant="warning">
              <AlertDescription>{info.missing} para a seção aparecer na página.</AlertDescription>
            </Alert>
          )}
          <TextField
            label="Título"
            placeholder={section.default_title}
            hint="Em branco, usamos o texto sugerido."
            autoComplete="off"
            field={form.register("title")}
            error={errors.title?.message}
          />
          {shown("subtitle") && (
            <TextArea
              label="Frase de apoio"
              rows={2}
              hint="Em branco, usamos as modalidades e a cidade."
              field={form.register("subtitle")}
              error={errors.subtitle?.message}
            />
          )}
          {shown("text") && (
            <TextArea
              label="Texto de abertura"
              rows={2}
              field={form.register("text")}
              error={errors.text?.message}
            />
          )}
          {shown("body") && (
            <TextArea
              label="Texto"
              rows={9}
              hint={`Em branco, usamos a descrição da arena. ${formatting}`}
              field={form.register("body")}
              error={errors.body?.message}
            />
          )}
          {shown("note") && (
            <TextField
              label="Observação"
              placeholder="Mensalistas têm condição especial."
              autoComplete="off"
              field={form.register("note")}
              error={errors.note?.message}
            />
          )}
          {shown("show_map") && (
            <Controller
              control={form.control}
              name="show_map"
              render={({ field }) => (
                <SwitchField
                  label="Botão “Ver no mapa”"
                  hint="Abre o endereço no Google Maps."
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  disabled={readOnly}
                />
              )}
            />
          )}
          {shown("image_ids") && (
            <Group title={type === "hero" ? "Foto" : "Fotos"}>
              <Controller
                control={form.control}
                name="image_ids"
                render={({ field }) => (
                  <Photos
                    tenantId={tenant.id}
                    value={field.value}
                    onChange={field.onChange}
                    disabled={readOnly}
                    max={maxImages[type]}
                    cover={false}
                    placeholder="Quadras de areia no fim da tarde"
                  />
                )}
              />
              {errors.image_ids?.message && (
                <p className="text-destructive text-sm">{errors.image_ids.message}</p>
              )}
            </Group>
          )}
          {shown("primary_button") && (
            <>
              <ButtonFields form={form} name="primary_button" title="Botão principal" />
              <ButtonFields form={form} name="secondary_button" title="Segundo botão" />
            </>
          )}
          {shown("testimonials") && (
            <Items
              form={form}
              name="testimonials"
              max={12}
              add="Adicionar depoimento"
              itemName="Depoimento"
              blank={{ author: "", detail: "", text: "" }}
            >
              {(index) => (
                <>
                  <TextArea
                    label="O que a pessoa disse"
                    rows={3}
                    field={form.register(`testimonials.${index}.text`)}
                    error={errors.testimonials?.[index]?.text?.message}
                  />
                  <TextField
                    label="Nome"
                    autoComplete="off"
                    field={form.register(`testimonials.${index}.author`)}
                    error={errors.testimonials?.[index]?.author?.message}
                  />
                  <TextField
                    label="Detalhe"
                    placeholder="Joga às quintas"
                    autoComplete="off"
                    field={form.register(`testimonials.${index}.detail`)}
                    error={errors.testimonials?.[index]?.detail?.message}
                  />
                </>
              )}
            </Items>
          )}
          {shown("questions") && (
            <Items
              form={form}
              name="questions"
              max={20}
              add="Adicionar pergunta"
              itemName="Pergunta"
              blank={{ question: "", answer: "" }}
            >
              {(index) => (
                <>
                  <TextField
                    label="Pergunta"
                    placeholder="Tem estacionamento?"
                    autoComplete="off"
                    field={form.register(`questions.${index}.question`)}
                    error={errors.questions?.[index]?.question?.message}
                  />
                  <TextArea
                    label="Resposta"
                    rows={3}
                    hint={index === 0 ? formatting : undefined}
                    field={form.register(`questions.${index}.answer`)}
                    error={errors.questions?.[index]?.answer?.message}
                  />
                </>
              )}
            </Items>
          )}
          {info.source && can(info.source.permission) && (
            <Button variant="outline" className="w-fit" asChild>
              <Link to={base + info.source.to}>{info.source.label}</Link>
            </Button>
          )}
        </FieldGroup>
      </fieldset>
      {!readOnly && <SaveBar form={form} editor={editor} label="Salvar seção" />}
    </form>
  );
}

const formatting =
  "Para destacar, escreva **negrito** ou *itálico*. Comece a linha com - para listas.";

function TextArea({
  label,
  hint,
  error,
  field,
  ...props
}: Pick<ComponentProps<typeof TextField>, "label" | "hint" | "error" | "field"> &
  ComponentProps<"textarea">) {
  return (
    <FormField label={label} hint={hint} error={error}>
      {(control) => <Textarea {...props} {...field} {...control} />}
    </FormField>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-4">
      <legend className="mb-3 font-medium text-sm">{title}</legend>
      {children}
    </fieldset>
  );
}

const defaultLabels: Record<ButtonValues["action"], string> = {
  "": "",
  book: "Reservar horário",
  whatsapp: "Chamar no WhatsApp",
  section: "Ver mais",
  link: "Saiba mais",
};

function ButtonFields({
  form,
  name,
  title,
}: {
  form: Form;
  name: "primary_button" | "secondary_button";
  title: string;
}) {
  const { context } = usePageEditor();
  const { action, label } = useWatch({ control: form.control, name });
  const errors = form.formState.errors[name];
  // O texto acompanha a ação até alguém escrever o próprio.
  const choose = form.register(`${name}.action`, {
    onChange: (event) => {
      if (label && !Object.values(defaultLabels).includes(label)) return;
      const next = event.target.value as ButtonValues["action"];
      form.setValue(`${name}.label`, defaultLabels[next], { shouldDirty: true });
    },
  });
  const booking = context.modules.includes("online_booking") || action === "book";
  return (
    <Group title={title}>
      <FormField
        label="O que ele faz"
        hint={
          action === "book"
            ? "Aparece quando a reserva pela página for lançada."
            : action === "whatsapp"
              ? "Aparece quando há um WhatsApp nos dados da arena."
              : action === "section"
                ? "Aparece quando a seção escolhida está na página."
                : undefined
        }
      >
        {(control) => (
          <NativeSelect {...choose} {...control}>
            <NativeSelectOption value="">
              {name === "primary_button" ? "Automático: reservar ou WhatsApp" : "Sem segundo botão"}
            </NativeSelectOption>
            {booking && <NativeSelectOption value="book">Abrir a reserva</NativeSelectOption>}
            <NativeSelectOption value="whatsapp">Abrir o WhatsApp</NativeSelectOption>
            <NativeSelectOption value="section">Ir para uma seção</NativeSelectOption>
            <NativeSelectOption value="link">Abrir outro site</NativeSelectOption>
          </NativeSelect>
        )}
      </FormField>
      {action === "section" && (
        <FormField label="Seção">
          {(control) => (
            <NativeSelect {...form.register(`${name}.section`)} {...control}>
              {targets.map((type: SectionType) => (
                <NativeSelectOption key={type} value={type}>
                  {sectionInfo[type].label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      )}
      {action === "link" && (
        <TextField
          label="Endereço"
          type="url"
          placeholder="https://"
          autoComplete="off"
          field={form.register(`${name}.url`)}
          error={errors?.url?.message}
        />
      )}
      {action && (
        <TextField
          label="Texto do botão"
          maxLength={30}
          autoComplete="off"
          field={form.register(`${name}.label`)}
          error={errors?.label?.message}
        />
      )}
    </Group>
  );
}

/** Lista de blocos iguais, que se acrescentam, removem e mudam de lugar. */
function Items<N extends FieldArrayPath<Values>>({
  form,
  name,
  max,
  add,
  itemName,
  blank,
  children,
}: {
  form: Form;
  name: N;
  max: number;
  add: string;
  itemName: string;
  blank: Values[N][number];
  children: (index: number) => ReactNode;
}) {
  const { fields, append, remove, move } = useFieldArray({ control: form.control, name });
  const adder = useRef<HTMLButtonElement>(null);
  const removed = useRef(false);
  // O botão usado some junto com o bloco. O foco vai para o de adicionar.
  useEffect(() => {
    if (!removed.current) return;
    removed.current = false;
    adder.current?.focus();
  });
  return (
    <div className="flex flex-col gap-6">
      {fields.length > 0 && (
        <ol className="flex flex-col gap-6">
          {fields.map((field, index) => {
            const title = `${itemName} ${index + 1}`;
            return (
              <li key={field.id} className="border-rule not-first:border-t not-first:pt-5">
                <fieldset className="flex min-w-0 flex-col gap-4">
                  <legend className="sr-only">{title}</legend>
                  <div className="flex items-center justify-between gap-2">
                    <span aria-hidden="true" className="font-medium text-sm">
                      {title}
                    </span>
                    <div className="flex">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={index === 0}
                        aria-label={`${title}: mover para cima`}
                        onClick={() => move(index, index - 1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={index === fields.length - 1}
                        aria-label={`${title}: mover para baixo`}
                        onClick={() => move(index, index + 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`${title}: remover`}
                        onClick={() => {
                          removed.current = true;
                          remove(index);
                        }}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </div>
                  {children(index)}
                </fieldset>
              </li>
            );
          })}
        </ol>
      )}
      <Button
        ref={adder}
        type="button"
        variant="outline"
        className="w-fit"
        aria-disabled={fields.length >= max}
        onClick={() => fields.length < max && append(blank as never)}
      >
        <PlusIcon data-icon="inline-start" />
        {add}
      </Button>
    </div>
  );
}
