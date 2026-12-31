import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Textarea } from "@quadraai/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { type Control, Controller, useForm } from "react-hook-form";
import { Link, useNavigate, useParams } from "react-router";
import { z } from "zod";
import { refreshServices, type Service, servicesQuery } from "@/api/arena";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { ConfirmButton } from "@/components/confirm";
import { ArchiveBlock, Block, SaveBar, useEditor } from "@/components/editor";
import {
  applyProblem,
  Choice,
  FormAlert,
  FormField,
  MoneyField,
  SwitchField,
  TextField,
} from "@/components/form";
import { Photos } from "@/components/photos";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { moneyText, parseMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { kindLabels, priceLabels } from "./services";

const servicesOf = (arena: Arena) => ({ to: `${arena.base}/servicos`, label: "Serviços" });

export function NewServicePage() {
  const arena = useArena();
  useTitle("Novo serviço");
  return (
    <Page title="Novo serviço" back={servicesOf(arena)}>
      {arena.readOnly ? (
        <Message title="A arena está suspensa">
          Você pode consultar os serviços, mas não criar outro.
        </Message>
      ) : (
        <ServiceForm arena={arena} />
      )}
    </Page>
  );
}

export function ServicePage() {
  const arena = useArena();
  const { serviceId } = useParams();
  const services = useQuery(servicesQuery(arena.tenant.id));
  const service = services.data?.find((item) => item.id === serviceId);
  useTitle(service?.name ?? "Serviço");
  const place = servicesOf(arena);

  if (services.error && !services.data) {
    return <LoadError error={services.error} onRetry={() => services.refetch()} />;
  }
  if (!services.data) {
    return (
      <Page title="Serviço" back={place}>
        <div className="flex flex-col gap-6" aria-busy="true">
          <span className="sr-only">Carregando o serviço</span>
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      </Page>
    );
  }
  if (!service) {
    return (
      <Message
        title="Este serviço não existe mais"
        action={
          <Button variant="outline" asChild>
            <Link to={place.to}>Ver os serviços</Link>
          </Button>
        }
      >
        Ele pode ter sido arquivado por outra pessoa da equipe.
      </Message>
    );
  }
  return (
    <Page title={service.name} back={place}>
      <ServiceForm key={service.id} arena={arena} service={service} />
      {!arena.readOnly && <Archive arena={arena} service={service} />}
    </Page>
  );
}

const schema = z
  .object({
    name: z.string().trim().min(2, "Dê um nome ao serviço.").max(80, "Use até 80 caracteres."),
    description: z.string().trim().max(600, "Use até 600 caracteres."),
    kind: z.enum(["class", "rental", "event", "tournament", "package", "other"]),
    price_mode: z.enum(["fixed", "from", "on_request", "free"]),
    price: z.string(),
    availability: z.string().trim().max(160, "Use até 160 caracteres."),
    cta_action: z.enum(["whatsapp", "contact"]),
    is_active: z.boolean(),
    media_ids: z.array(z.string()),
  })
  .refine((values) => !hasPrice(values.price_mode) || parseMoney(values.price) !== null, {
    path: ["price"],
    message: "Escreva um valor como 80 ou 80,50.",
  });
type Values = z.infer<typeof schema>;

const hasPrice = (mode: Service["price_mode"]) => mode === "fixed" || mode === "from";
const ctaLabels: Record<Service["cta_action"], string> = {
  whatsapp: "Abrir o WhatsApp",
  contact: "Ir para o contato",
};

const blank: Values = {
  name: "",
  description: "",
  kind: "class",
  price_mode: "fixed",
  price: "",
  availability: "",
  cta_action: "whatsapp",
  is_active: true,
  media_ids: [],
};
const valuesOf = (service: Service): Values => ({
  name: service.name,
  description: service.description ?? "",
  kind: service.kind,
  price_mode: service.price_mode,
  price: service.price_cents === null ? "" : moneyText(service.price_cents),
  availability: service.availability.summary ?? "",
  cta_action: service.cta_action,
  is_active: service.is_active,
  media_ids: service.media_ids,
});

function ServiceForm({ arena, service }: { arena: Arena; service?: Service }) {
  const navigate = useNavigate();
  const tenantId = arena.tenant.id;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: service ? valuesOf(service) : blank,
  });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record: service,
    valuesOf,
    createdNotice: "Serviço criado",
    current: async () => {
      const fresh = await queryClient.fetchQuery({ ...servicesQuery(tenantId), staleTime: 0 });
      return fresh.find((item) => item.id === service?.id);
    },
  });

  const submit = form.handleSubmit(async ({ price, availability, description, ...rest }) => {
    const body = {
      ...rest,
      description: description || null,
      price_cents: hasPrice(rest.price_mode) ? parseMoney(price) : null,
      availability: { summary: availability || null },
    };
    const path = { tenant_id: tenantId };
    try {
      if (service) {
        const saved = await call(
          api.PATCH("/api/v1/tenants/{tenant_id}/services/{service_id}", {
            params: { path: { ...path, service_id: service.id } },
            body: { ...body, version: editor.version.current },
          }),
        );
        editor.saved(saved);
        await refreshServices(tenantId);
      } else {
        const saved = await call(
          api.POST("/api/v1/tenants/{tenant_id}/services", { params: { path }, body }),
        );
        await refreshServices(tenantId);
        editor.leave();
        navigate(`${arena.base}/servicos/${saved.id}`, { replace: true, state: { created: true } });
      }
    } catch (error) {
      const refusal = asProblem(error).fields.price_cents;
      if (refusal) form.setError("price", { message: refusal });
      else applyProblem(error, form.setError, ["name", "description", "media_ids"]);
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={arena.readOnly} className="flex min-w-0 flex-col">
        <Block title="Identificação" text="Como o serviço aparece na página pública.">
          <TextField
            label="Nome"
            autoComplete="off"
            placeholder="Aula de beach tennis"
            field={form.register("name")}
            error={errors.name?.message}
          />
          <Options control={form.control} name="kind" label="Tipo" options={kindLabels} />
          <FormField label="Descrição" error={errors.description?.message}>
            {(control) => (
              <Textarea
                rows={3}
                placeholder="Turmas de até 6 pessoas, com material incluído"
                {...form.register("description")}
                {...control}
              />
            )}
          </FormField>
          <Controller
            control={form.control}
            name="is_active"
            render={({ field }) => (
              <SwitchField
                label="Mostrar na página pública"
                checked={field.value}
                onCheckedChange={field.onChange}
              />
            )}
          />
        </Block>

        <Block title="Preço e horário" text="Informação para o cliente. Nada é cobrado por aqui.">
          <Options
            control={form.control}
            name="price_mode"
            label="Forma de preço"
            options={priceLabels}
          />
          {hasPrice(form.watch("price_mode")) && (
            <MoneyField
              label="Preço"
              placeholder="80,00"
              field={form.register("price")}
              error={errors.price?.message}
            />
          )}
          <TextField
            label="Quando acontece"
            autoComplete="off"
            placeholder="Terças e quintas à noite"
            field={form.register("availability")}
            error={errors.availability?.message}
          />
        </Block>

        <Block title="Contato" text="O que o botão do serviço faz.">
          <Options control={form.control} name="cta_action" label="Botão" options={ctaLabels} />
        </Block>

        <Block title="Fotos" text="A primeira foto é a capa do serviço.">
          <Controller
            control={form.control}
            name="media_ids"
            render={({ field }) => (
              <Photos
                tenantId={tenantId}
                value={field.value}
                onChange={field.onChange}
                disabled={arena.readOnly}
                placeholder="Professora com um grupo de alunos na areia"
              />
            )}
          />
          <FormAlert>{errors.media_ids?.message}</FormAlert>
        </Block>
      </fieldset>
      {!arena.readOnly && (
        <SaveBar
          form={form}
          editor={editor}
          label={service ? "Salvar alterações" : "Criar serviço"}
        />
      )}
    </form>
  );
}

function Options({
  control,
  name,
  label,
  options,
}: {
  control: Control<Values>;
  name: "kind" | "price_mode" | "cta_action";
  label: string;
  options: Record<string, string>;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Choice label={label}>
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
              {Object.entries(options).map(([value, text]) => (
                <ToggleGroupItem key={value} value={value}>
                  {text}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
        </Choice>
      )}
    />
  );
}

function Archive({ arena, service }: { arena: Arena; service: Service }) {
  const navigate = useNavigate();
  return (
    <ArchiveBlock text="O serviço sai da lista e da página pública.">
      <ConfirmButton
        label="Arquivar serviço"
        title={`Arquivar ${service.name}?`}
        text="Não dá para desfazer pelo painel. Para uma pausa, desligue “Mostrar na página pública”."
        confirm={`Arquivar ${service.name}`}
        run={async () => {
          await call(
            api.POST("/api/v1/tenants/{tenant_id}/services/{service_id}/archive", {
              params: { path: { tenant_id: arena.tenant.id, service_id: service.id } },
            }),
          );
          await navigate(`${arena.base}/servicos`, { replace: true });
          await refreshServices(arena.tenant.id);
        }}
      />
    </ArchiveBlock>
  );
}
