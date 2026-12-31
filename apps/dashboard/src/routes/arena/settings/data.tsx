import { zodResolver } from "@hookform/resolvers/zod";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { type ArenaSettings, refreshSettings, settingsQuery } from "@/api/settings";
import { Block, SaveBar, useEditor } from "@/components/editor";
import { applyProblem, FormField, TextField } from "@/components/form";
import { LoadError } from "@/components/states";
import { parsePosition, phoneText, socialUrl, states } from "@/lib/contact";
import { timezoneLabel, timezones } from "@/lib/labels";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { SettingsLoading } from "./layout";

export function ArenaDataPage() {
  useTitle("Dados da arena");
  const arena = useArena();
  const settings = useQuery(settingsQuery(arena.tenant.id));
  if (settings.data) return <DataForm arena={arena} settings={settings.data} />;
  if (settings.error) {
    return <LoadError error={settings.error} onRetry={() => settings.refetch()} />;
  }
  return <SettingsLoading />;
}

const text = (max: number) => z.string().trim().max(max, `Use até ${max} caracteres.`);
const schema = z.object({
  name: text(80).min(2, "Dê um nome à arena."),
  timezone: z.string(),
  description: text(1000),
  whatsapp: text(30),
  phone: text(30),
  email: z.union([z.literal(""), z.email("Informe um e-mail válido.")]),
  postal_code: z
    .string()
    .trim()
    .regex(/^(\d{5}-?\d{3})?$/, "O CEP tem 8 números."),
  address_line: text(160),
  district: text(120),
  city: text(120),
  state: z.string(),
  position: z.string().refine((value) => !value.trim() || parsePosition(value) !== null, {
    message: "Use dois números separados por vírgula, como -23.5505, -46.6333.",
  }),
  social_links: z.object({
    instagram: text(200),
    facebook: text(200),
    tiktok: text(200),
    youtube: text(200),
    x: text(200),
  }),
  legal_name: text(160),
  document: text(20),
});
type Values = z.infer<typeof schema>;

const networks = [
  ["instagram", "Instagram"],
  ["facebook", "Facebook"],
  ["tiktok", "TikTok"],
  ["youtube", "YouTube"],
  ["x", "X"],
] as const;

const valuesOf = (data: ArenaSettings): Values => ({
  name: data.name,
  timezone: data.timezone,
  description: data.description ?? "",
  whatsapp: phoneText(data.whatsapp),
  phone: phoneText(data.phone),
  email: data.email ?? "",
  postal_code: data.postal_code?.replace(/^(\d{5})(\d{3})$/, "$1-$2") ?? "",
  address_line: data.address_line ?? "",
  district: data.district ?? "",
  city: data.city ?? "",
  state: data.state ?? "",
  position: data.latitude === null ? "" : `${data.latitude}, ${data.longitude}`,
  social_links: {
    instagram: data.social_links.instagram ?? "",
    facebook: data.social_links.facebook ?? "",
    tiktok: data.social_links.tiktok ?? "",
    youtube: data.social_links.youtube ?? "",
    x: data.social_links.x ?? "",
  },
  legal_name: data.legal_name ?? "",
  document: data.document ?? "",
});

function DataForm({ arena, settings }: { arena: Arena; settings: ArenaSettings }) {
  const tenantId = arena.tenant.id;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: valuesOf(settings),
  });
  const { errors } = form.formState;
  const editor = useEditor({
    form,
    record: settings,
    valuesOf,
    current: () => queryClient.fetchQuery({ ...settingsQuery(tenantId), staleTime: 0 }),
  });

  const submit = form.handleSubmit(async ({ position, social_links: links, ...rest }) => {
    const { name, timezone, ...optional } = rest;
    const filled = Object.fromEntries(
      Object.entries(optional).map(([key, value]) => [key, value || null]),
    ) as { [Key in keyof typeof optional]: string | null };
    const place = parsePosition(position);
    try {
      const saved = await call(
        api.PUT("/api/v1/tenants/{tenant_id}/settings", {
          params: { path: { tenant_id: tenantId } },
          body: {
            ...filled,
            name,
            timezone,
            latitude: place?.latitude ?? null,
            longitude: place?.longitude ?? null,
            social_links: {
              instagram: socialUrl("instagram", links.instagram),
              facebook: socialUrl("facebook", links.facebook),
              tiktok: socialUrl("tiktok", links.tiktok),
              youtube: socialUrl("youtube", links.youtube),
              x: socialUrl("x", links.x),
            },
            version: editor.version.current,
          },
        }),
      );
      editor.saved(saved);
      queryClient.setQueryData(settingsQuery(tenantId).queryKey, saved);
      await refreshSettings(tenantId);
    } catch (error) {
      const { latitude, longitude } = asProblem(error).fields;
      const refusal = latitude ?? longitude;
      if (refusal) return form.setError("position", { message: refusal });
      applyProblem(error, form.setError, [
        "name",
        "description",
        "whatsapp",
        "phone",
        "email",
        "postal_code",
        "address_line",
        "district",
        "city",
        "state",
        ...networks.map(([key]) => `social_links.${key}` as const),
        "legal_name",
        "document",
      ]);
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={arena.readOnly} className="flex min-w-0 flex-col">
        <Block title="Arena" text="Como os clientes conhecem o lugar.">
          <TextField
            label="Nome"
            autoComplete="off"
            field={form.register("name")}
            error={errors.name?.message}
          />
          <FormField label="Descrição" error={errors.description?.message}>
            {(control) => (
              <Textarea
                rows={4}
                placeholder="Quadras de areia a duas quadras do metrô, com bar e estacionamento"
                {...form.register("description")}
                {...control}
              />
            )}
          </FormField>
          <FormField label="Fuso horário" hint="Todos os horários da arena seguem este relógio.">
            {(control) => (
              <NativeSelect {...form.register("timezone")} {...control}>
                {!timezones.some(([value]) => value === settings.timezone) && (
                  <NativeSelectOption value={settings.timezone}>
                    {timezoneLabel(settings.timezone)}
                  </NativeSelectOption>
                )}
                {timezones.map(([value, label]) => (
                  <NativeSelectOption key={value} value={value}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </Block>

        <Block title="Contato" text="Aparece na página pública.">
          <TextField
            label="WhatsApp"
            type="tel"
            placeholder="(11) 98765-4321"
            autoComplete="off"
            field={form.register("whatsapp")}
            error={errors.whatsapp?.message}
          />
          <TextField
            label="Telefone"
            type="tel"
            placeholder="(11) 3456-7890"
            autoComplete="off"
            field={form.register("phone")}
            error={errors.phone?.message}
          />
          <TextField
            label="E-mail"
            type="email"
            placeholder="contato@suaarena.com.br"
            autoComplete="off"
            field={form.register("email")}
            error={errors.email?.message}
          />
        </Block>

        <Block title="Endereço" text="Para o cliente chegar até você.">
          <div className="max-w-48">
            <TextField
              label="CEP"
              inputMode="numeric"
              placeholder="01310-100"
              autoComplete="off"
              field={form.register("postal_code")}
              error={errors.postal_code?.message}
            />
          </div>
          <TextField
            label="Rua e número"
            placeholder="Rua das Palmeiras, 120"
            autoComplete="off"
            field={form.register("address_line")}
            error={errors.address_line?.message}
          />
          <TextField
            label="Bairro"
            autoComplete="off"
            field={form.register("district")}
            error={errors.district?.message}
          />
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <TextField
              label="Cidade"
              autoComplete="off"
              field={form.register("city")}
              error={errors.city?.message}
            />
            <FormField label="Estado" error={errors.state?.message}>
              {(control) => (
                <NativeSelect {...form.register("state")} {...control}>
                  <NativeSelectOption value="">UF</NativeSelectOption>
                  {states.map((state) => (
                    <NativeSelectOption key={state} value={state}>
                      {state}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
          </div>
          <TextField
            label="Posição no mapa"
            placeholder="-23.5505, -46.6333"
            autoComplete="off"
            hint="No Google Maps, clique com o botão direito na arena e copie os dois números."
            field={form.register("position")}
            error={errors.position?.message}
          />
        </Block>

        <Block title="Redes sociais" text="Escreva o nome do perfil ou cole o endereço.">
          {networks.map(([key, label]) => (
            <TextField
              key={key}
              label={label}
              placeholder="@suaarena"
              autoComplete="off"
              autoCapitalize="none"
              field={form.register(`social_links.${key}`)}
              error={errors.social_links?.[key]?.message}
            />
          ))}
        </Block>

        <Block title="Empresa" text="Dados de cadastro. Não aparecem para o cliente.">
          <TextField
            label="Razão social ou nome completo"
            autoComplete="off"
            field={form.register("legal_name")}
            error={errors.legal_name?.message}
          />
          <TextField
            label="CNPJ ou CPF"
            autoComplete="off"
            field={form.register("document")}
            error={errors.document?.message}
          />
        </Block>
      </fieldset>
      {!arena.readOnly && <SaveBar form={form} editor={editor} label="Salvar alterações" />}
    </form>
  );
}
