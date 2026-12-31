import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import {
  type Court,
  courtsQuery,
  type Modality,
  missingFrom,
  modalitiesQuery,
  modalityCatalogQuery,
  modalityImpactQuery,
  refreshModalities,
} from "@/api/arena";
import { api, call } from "@/api/client";
import { queryClient } from "@/api/queries";
import {
  applyProblem,
  Choice,
  FormAlert,
  FormField,
  SwitchField,
  TextField,
} from "@/components/form";
import { ItemColumns, ItemRow, ItemsLoading, QuickAdd } from "@/components/items";
import { useOrder } from "@/components/order";
import { Photo } from "@/components/photo";
import { Photos } from "@/components/photos";
import { SheetForm } from "@/components/sheet-form";
import { Page } from "@/components/shell";
import { LoadError } from "@/components/states";
import { plural } from "@/lib/format";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";

export function ModalitiesPage() {
  useTitle("Modalidades");
  const arena = useArena();
  const tenantId = arena.tenant.id;
  const modalities = useQuery(modalitiesQuery(tenantId));
  const catalog = useQuery(modalityCatalogQuery(tenantId));
  // Quem cuida só do catálogo não enxerga as quadras. A lista funciona sem a contagem.
  const seesCourts = arena.can("courts.manage") || arena.can("schedule.read");
  const courts = useQuery({ ...courtsQuery(tenantId), enabled: seesCourts });
  const [editing, setEditing] = useState<Modality | "nova">();

  if (modalities.error && !modalities.data) {
    return <LoadError error={modalities.error} onRetry={() => modalities.refetch()} />;
  }
  return (
    <Page title="Modalidades" summary="O que se joga na arena. Cada quadra escolhe entre estas.">
      <ItemColumns>
        {modalities.data ? (
          <ModalityList
            arena={arena}
            modalities={modalities.data}
            courts={courts.data}
            onOpen={setEditing}
          />
        ) : (
          <ItemsLoading label="Carregando as modalidades" />
        )}
        {!arena.readOnly && (
          <QuickAdd
            title="Acrescentar"
            text="Um toque já inclui na sua lista."
            missing={
              catalog.error
                ? []
                : modalities.data && catalog.data && missingFrom(catalog.data, modalities.data)
            }
            add={(item) =>
              call(
                api.POST("/api/v1/tenants/{tenant_id}/modalities", {
                  params: { path: { tenant_id: tenantId } },
                  body: { catalog_id: item.id },
                }),
              )
            }
            refresh={() => refreshModalities(tenantId)}
          >
            <Button type="button" variant="outline" onClick={() => setEditing("nova")}>
              <PlusIcon data-icon="inline-start" />
              Criar outra modalidade
            </Button>
          </QuickAdd>
        )}
      </ItemColumns>
      {editing && (
        <ModalitySheet
          key={editing === "nova" ? "nova" : `${editing.id} ${editing.version}`}
          arena={arena}
          modality={editing === "nova" ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onReload={setEditing}
        />
      )}
    </Page>
  );
}

function ModalityList({
  arena,
  modalities,
  courts,
  onOpen,
}: {
  arena: Arena;
  modalities: Modality[];
  courts: Court[] | undefined;
  onOpen: (modality: Modality) => void;
}) {
  const order = useOrder(modalities, modalitiesQuery(arena.tenant.id).queryKey, (ids) =>
    call(
      api.PUT("/api/v1/tenants/{tenant_id}/modalities/order", {
        params: { path: { tenant_id: arena.tenant.id } },
        body: { ids },
      }),
    ),
  );
  if (modalities.length === 0) {
    return (
      <p className="border-rule border-y py-6 text-muted-foreground text-sm">
        Sua lista está vazia. Escolha o que se joga na arena.
      </p>
    );
  }
  const withPhotos = modalities.some((item) => item.media_id);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FormAlert>{order.error}</FormAlert>
      <ul className="border-rule border-b">
        {modalities.map((item, index) => (
          <ItemRow
            key={item.id}
            name={item.name}
            badge={!item.is_active && <Badge variant="neutral">Desativada</Badge>}
            media={
              withPhotos && (
                <Photo
                  tenantId={arena.tenant.id}
                  mediaId={item.media_id ?? undefined}
                  sizes="64px"
                  decorative
                  className="h-12 w-16 rounded-lg"
                />
              )
            }
            details={courts ? <Usage modality={item} courts={courts} /> : item.description}
            menu={!arena.readOnly && order.menu(item, index)}
            onOpen={() => onOpen(item)}
          />
        ))}
      </ul>
    </div>
  );
}

function Usage({ modality, courts }: { modality: Modality; courts: Court[] }) {
  const used = courts.filter((court) => court.modality_ids.includes(modality.id));
  if (used.length === 0) {
    return modality.is_active ? (
      <span className="text-warning-ink">Nenhuma quadra</span>
    ) : (
      "Nenhuma quadra"
    );
  }
  return used.map((court) => court.name).join(", ");
}

const schema = z.object({
  name: z.string().trim().min(2, "Dê um nome à modalidade.").max(60, "Use até 60 caracteres."),
  description: z.string().trim().max(600, "Use até 600 caracteres."),
  media_ids: z.array(z.string()),
  is_active: z.boolean(),
});

function ModalitySheet({
  arena,
  modality,
  onClose,
  onReload,
}: {
  arena: Arena;
  modality: Modality | undefined;
  onClose: () => void;
  onReload: (modality: Modality | undefined) => void;
}) {
  const tenantId = arena.tenant.id;
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: modality?.name ?? "",
      description: modality?.description ?? "",
      media_ids: modality?.media_id ? [modality.media_id] : [],
      is_active: modality?.is_active ?? true,
    },
  });
  const { errors } = form.formState;
  const turningOff = modality?.is_active && !form.watch("is_active");

  const submit = form.handleSubmit(async ({ name, description, media_ids, is_active }) => {
    const body = { name, description: description || null, media_id: media_ids[0] ?? null };
    const path = { tenant_id: tenantId };
    try {
      await call(
        modality
          ? api.PATCH("/api/v1/tenants/{tenant_id}/modalities/{modality_id}", {
              params: { path: { ...path, modality_id: modality.id } },
              body: { ...body, is_active, version: modality.version },
            })
          : api.POST("/api/v1/tenants/{tenant_id}/modalities", { params: { path }, body }),
      );
      await refreshModalities(tenantId);
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["name", "description"]);
    }
  });

  return (
    <SheetForm
      form={form}
      title={modality?.name ?? "Nova modalidade"}
      description="Aparece na página pública e no filtro de quadras."
      submitLabel={modality ? "Salvar modalidade" : "Criar modalidade"}
      readOnly={arena.readOnly}
      onSubmit={submit}
      onClose={onClose}
      onReload={async () => {
        const fresh = await queryClient.fetchQuery({ ...modalitiesQuery(tenantId), staleTime: 0 });
        onReload(fresh.find((item) => item.id === modality?.id));
      }}
    >
      <TextField
        label="Nome"
        placeholder="Futevôlei"
        autoComplete="off"
        field={form.register("name")}
        error={errors.name?.message}
      />
      <FormField label="Descrição" error={errors.description?.message}>
        {(control) => (
          <Textarea
            rows={3}
            placeholder="Aulas para iniciantes e quadras com medidas oficiais"
            {...form.register("description")}
            {...control}
          />
        )}
      </FormField>
      <Controller
        control={form.control}
        name="media_ids"
        render={({ field }) => (
          <Choice label="Foto">
            {(ids) => (
              <fieldset {...ids}>
                <Photos
                  tenantId={tenantId}
                  value={field.value}
                  onChange={field.onChange}
                  disabled={arena.readOnly}
                  max={1}
                  placeholder="Dupla jogando futevôlei na areia"
                />
              </fieldset>
            )}
          </Choice>
        )}
      />
      {modality && (
        <Controller
          control={form.control}
          name="is_active"
          render={({ field }) => (
            <SwitchField
              label="Modalidade ativa"
              hint="Desativada, ela fica guardada e some para o cliente."
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          )}
        />
      )}
      {turningOff && <Impact tenantId={tenantId} modality={modality} />}
    </SheetForm>
  );
}

/** Antes de salvar, mostra o que some junto com a modalidade. */
function Impact({ tenantId, modality }: { tenantId: string; modality: Modality }) {
  const { data } = useQuery(modalityImpactQuery(tenantId, modality.id));
  if (!data) return null;
  const effects = [
    data.courts > 0 &&
      `${plural(data.courts, "quadra deixa", "quadras deixam")} de oferecer ${modality.name}.`,
    data.courts_without_other > 0 &&
      `${plural(data.courts_without_other, "quadra fica", "quadras ficam")} sem nenhuma modalidade.`,
    data.upcoming_reservations > 0 &&
      `${plural(data.upcoming_reservations, "reserva marcada continua", "reservas marcadas continuam")} na agenda.`,
    data.pricing_rules > 0 &&
      `${plural(data.pricing_rules, "regra de preço deixa", "regras de preço deixam")} de valer.`,
  ].filter((text) => text !== false);
  if (effects.length === 0) return null;
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertDescription>
        <p>{effects.join(" ")}</p>
      </AlertDescription>
    </Alert>
  );
}
