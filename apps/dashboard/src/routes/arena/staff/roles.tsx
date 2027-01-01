import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { FieldLegend, FieldSet } from "@quadraai/ui/components/field";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { queryClient } from "@/api/queries";
import { type Member, type Role, refreshRoles, rolesQuery } from "@/api/staff";
import { ConfirmButton } from "@/components/confirm";
import { applyProblem, SwitchField, TextField } from "@/components/form";
import { ItemRow } from "@/components/items";
import { SheetForm } from "@/components/sheet-form";
import { Section } from "@/components/shell";
import { plural } from "@/lib/format";
import { permissionAreas } from "@/lib/labels";
import type { Arena } from "../../tenant";

/** Só se concede ou administra uma função que não pode mais do que a própria. */
export const within = (role: Role, arena: Arena) => role.permissions.every(arena.can);

export function Roles({
  arena,
  roles,
  members,
}: {
  arena: Arena;
  roles: Role[];
  members: Member[];
}) {
  const [editing, setEditing] = useState<Role | "nova">();
  const canCreate = arena.context.modules.includes("staff") && !arena.readOnly;
  return (
    <Section title="Funções">
      <p className="text-muted-foreground text-sm">
        Cada pessoa tem uma função, que define o que ela vê e pode fazer.
      </p>
      <ul className="border-rule border-b">
        {roles.map((role) => {
          const people = members.filter((member) => member.role.id === role.id).length;
          return (
            <ItemRow
              key={role.id}
              name={role.name}
              badge={role.id === arena.context.role.id && <Badge variant="neutral">Sua</Badge>}
              details={
                role.is_locked
                  ? "Acesso total, sempre"
                  : plural(role.permissions.length, "permissão", "permissões")
              }
              menu={
                <span className="shrink-0 text-muted-foreground text-sm">
                  {people === 0 ? "Ninguém" : plural(people, "pessoa", "pessoas")}
                </span>
              }
              onOpen={() => setEditing(role)}
            />
          );
        })}
      </ul>
      {canCreate && (
        <div>
          <Button variant="outline" onClick={() => setEditing("nova")}>
            <PlusIcon data-icon="inline-start" />
            Criar outra função
          </Button>
        </div>
      )}
      {editing && (
        <RoleSheet
          key={editing === "nova" ? "nova" : `${editing.id} ${editing.version}`}
          arena={arena}
          role={editing === "nova" ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onReload={setEditing}
        />
      )}
    </Section>
  );
}

const schema = z.object({
  name: z.string().trim().min(2, "Dê um nome à função.").max(60, "Use até 60 caracteres."),
  permissions: z.array(z.string()),
});

function RoleSheet({
  arena,
  role,
  onClose,
  onReload,
}: {
  arena: Arena;
  role: Role | undefined;
  onClose: () => void;
  onReload: (role: Role | undefined) => void;
}) {
  const tenantId = arena.tenant.id;
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { name: role?.name ?? "", permissions: role?.permissions ?? [] },
  });
  const { errors } = form.formState;
  const own = role?.id === arena.context.role.id;
  const readOnly = arena.readOnly || !!role?.is_locked || own || (!!role && !within(role, arena));
  const description = role?.is_locked
    ? "Quem é proprietário pode tudo. Esta função não muda."
    : own
      ? "Esta é a sua função. Peça a outra pessoa para alterar."
      : role && !within(role, arena)
        ? "Esta função pode mais do que a sua, então você só consulta."
        : "Você só concede permissões que também tem.";

  const submit = form.handleSubmit(async (body) => {
    const path = { tenant_id: tenantId };
    try {
      await call(
        role
          ? api.PATCH("/api/v1/tenants/{tenant_id}/roles/{role_id}", {
              params: { path: { ...path, role_id: role.id } },
              body: { ...body, version: role.version },
            })
          : api.POST("/api/v1/tenants/{tenant_id}/roles", { params: { path }, body }),
      );
      await refreshRoles(tenantId);
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["name"]);
    }
  });

  return (
    <SheetForm
      form={form}
      title={role?.name ?? "Nova função"}
      description={description}
      submitLabel={role ? "Salvar função" : "Criar função"}
      readOnly={readOnly}
      danger={
        role &&
        !role.key && (
          <ConfirmButton
            label="Apagar"
            title={`Apagar a função ${role.name}?`}
            text="Só dá para apagar uma função que ninguém usa."
            confirm="Apagar função"
            run={async () => {
              await call(
                api.DELETE("/api/v1/tenants/{tenant_id}/roles/{role_id}", {
                  params: { path: { tenant_id: tenantId, role_id: role.id } },
                }),
              );
              await refreshRoles(tenantId);
              onClose();
            }}
          />
        )
      }
      onSubmit={submit}
      onClose={onClose}
      onReload={async () => {
        const fresh = await queryClient.fetchQuery({ ...rolesQuery(tenantId), staleTime: 0 });
        onReload(fresh.find((item) => item.id === role?.id));
      }}
    >
      <TextField
        label="Nome"
        placeholder="Professor"
        autoComplete="off"
        field={form.register("name")}
        error={errors.name?.message}
      />
      <Controller
        control={form.control}
        name="permissions"
        render={({ field }) => (
          <>
            {permissionAreas.map(([area, items]) => (
              <FieldSet key={area} className="gap-1">
                <FieldLegend className="mb-2 font-semibold">{area}</FieldLegend>
                {items.map(([key, label]) => (
                  <PermissionSwitch
                    key={key}
                    label={label}
                    locked={!arena.can(key)}
                    checked={field.value.includes(key)}
                    onChange={(on) =>
                      field.onChange(
                        on ? [...field.value, key] : field.value.filter((item) => item !== key),
                      )
                    }
                  />
                ))}
              </FieldSet>
            ))}
          </>
        )}
      />
    </SheetForm>
  );
}

const PermissionSwitch = ({
  label,
  locked,
  checked,
  onChange,
}: {
  label: string;
  locked: boolean;
  checked: boolean;
  onChange: (on: boolean) => void;
}) => (
  <SwitchField
    label={label}
    hint={locked && "Você não tem esta permissão."}
    disabled={locked}
    checked={checked}
    onCheckedChange={onChange}
  />
);
