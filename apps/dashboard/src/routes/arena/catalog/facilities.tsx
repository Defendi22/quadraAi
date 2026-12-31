import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import {
  type Facility,
  facilitiesQuery,
  facilityCatalogQuery,
  missingFrom,
  refreshFacilities,
} from "@/api/arena";
import { api, call } from "@/api/client";
import { queryClient } from "@/api/queries";
import { ConfirmButton } from "@/components/confirm";
import { applyProblem, FormAlert, FormField, SwitchField, TextField } from "@/components/form";
import { useOrder } from "@/components/order";
import { SheetForm } from "@/components/sheet-form";
import { Page } from "@/components/shell";
import { LoadError } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { CatalogPicker, ItemColumns, ItemRow, ItemsLoading } from "./item-page";

const isPublic = (item: Facility) => item.is_active && item.show_on_landing;

export function FacilitiesPage() {
  useTitle("Estrutura");
  const arena = useArena();
  const tenantId = arena.tenant.id;
  const facilities = useQuery(facilitiesQuery(tenantId));
  const catalog = useQuery(facilityCatalogQuery(tenantId));
  const [editing, setEditing] = useState<Facility | "novo">();

  if (facilities.error && !facilities.data) {
    return <LoadError error={facilities.error} onRetry={() => facilities.refetch()} />;
  }
  return (
    <Page title="Estrutura" summary="O que a arena oferece além das quadras.">
      <ItemColumns>
        {facilities.data ? (
          <FacilityList arena={arena} facilities={facilities.data} onOpen={setEditing} />
        ) : (
          <ItemsLoading label="Carregando a estrutura" />
        )}
        {!arena.readOnly && (
          <CatalogPicker
            title="Acrescentar"
            text="Um toque já inclui na sua lista."
            missing={
              catalog.error
                ? []
                : facilities.data && catalog.data && missingFrom(catalog.data, facilities.data)
            }
            add={(item) =>
              call(
                api.POST("/api/v1/tenants/{tenant_id}/facilities", {
                  params: { path: { tenant_id: tenantId } },
                  body: { catalog_id: item.id, show_on_landing: true },
                }),
              )
            }
            refresh={() => refreshFacilities(tenantId)}
          >
            <Button type="button" variant="outline" onClick={() => setEditing("novo")}>
              <PlusIcon data-icon="inline-start" />
              Criar outro item
            </Button>
          </CatalogPicker>
        )}
      </ItemColumns>
      {editing && (
        <FacilitySheet
          key={editing === "novo" ? "novo" : `${editing.id} ${editing.version}`}
          arena={arena}
          facility={editing === "novo" ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onReload={setEditing}
        />
      )}
    </Page>
  );
}

function FacilityList({
  arena,
  facilities,
  onOpen,
}: {
  arena: Arena;
  facilities: Facility[];
  onOpen: (facility: Facility) => void;
}) {
  const order = useOrder(facilities, facilitiesQuery(arena.tenant.id).queryKey, (ids) =>
    call(
      api.PUT("/api/v1/tenants/{tenant_id}/facilities/order", {
        params: { path: { tenant_id: arena.tenant.id } },
        body: { ids },
      }),
    ),
  );
  if (facilities.length === 0) {
    return (
      <p className="border-rule border-y py-6 text-muted-foreground text-sm">
        Sua lista está vazia. Escolha o que o cliente encontra na arena.
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FormAlert>{order.error}</FormAlert>
      <ul className="border-rule border-b">
        {facilities.map((item, index) => (
          <ItemRow
            key={item.id}
            name={item.name}
            badge={!isPublic(item) && <Badge variant="neutral">Fora da página</Badge>}
            details={item.description}
            menu={!arena.readOnly && order.menu(item, index)}
            onOpen={() => onOpen(item)}
          />
        ))}
      </ul>
    </div>
  );
}

const schema = z.object({
  name: z.string().trim().min(2, "Dê um nome ao item.").max(60, "Use até 60 caracteres."),
  description: z.string().trim().max(600, "Use até 600 caracteres."),
  is_public: z.boolean(),
});

function FacilitySheet({
  arena,
  facility,
  onClose,
  onReload,
}: {
  arena: Arena;
  facility: Facility | undefined;
  onClose: () => void;
  onReload: (facility: Facility | undefined) => void;
}) {
  const tenantId = arena.tenant.id;
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: facility?.name ?? "",
      description: facility?.description ?? "",
      is_public: facility ? isPublic(facility) : true,
    },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit(async ({ name, description, is_public }) => {
    const body = { name, description: description || null, show_on_landing: is_public };
    const path = { tenant_id: tenantId };
    try {
      await call(
        facility
          ? api.PATCH("/api/v1/tenants/{tenant_id}/facilities/{facility_id}", {
              params: { path: { ...path, facility_id: facility.id } },
              // Para o cliente, desativado e fora da página são a mesma coisa.
              body: { ...body, ...(is_public && { is_active: true }), version: facility.version },
            })
          : api.POST("/api/v1/tenants/{tenant_id}/facilities", { params: { path }, body }),
      );
      await refreshFacilities(tenantId);
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["name", "description"]);
    }
  });

  return (
    <SheetForm
      form={form}
      title={facility?.name ?? "Novo item"}
      description="Ajuda o cliente a saber o que encontra na arena."
      submitLabel={facility ? "Salvar item" : "Criar item"}
      readOnly={arena.readOnly}
      danger={
        facility && (
          <ConfirmButton
            label="Apagar"
            title={`Apagar ${facility.name}?`}
            text="O item sai da lista e da página pública. Para esconder por um tempo, desligue “Mostrar na página pública”."
            confirm="Apagar item"
            run={async () => {
              await call(
                api.DELETE("/api/v1/tenants/{tenant_id}/facilities/{facility_id}", {
                  params: { path: { tenant_id: tenantId, facility_id: facility.id } },
                }),
              );
              await refreshFacilities(tenantId);
              onClose();
            }}
          />
        )
      }
      onSubmit={submit}
      onClose={onClose}
      onReload={async () => {
        const fresh = await queryClient.fetchQuery({ ...facilitiesQuery(tenantId), staleTime: 0 });
        onReload(fresh.find((item) => item.id === facility?.id));
      }}
    >
      <TextField
        label="Nome"
        placeholder="Estacionamento"
        autoComplete="off"
        field={form.register("name")}
        error={errors.name?.message}
      />
      <FormField label="Descrição" error={errors.description?.message}>
        {(control) => (
          <Textarea
            rows={3}
            placeholder="30 vagas cobertas, sem custo para quem joga"
            {...form.register("description")}
            {...control}
          />
        )}
      </FormField>
      <Controller
        control={form.control}
        name="is_public"
        render={({ field }) => (
          <SwitchField
            label="Mostrar na página pública"
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
    </SheetForm>
  );
}
