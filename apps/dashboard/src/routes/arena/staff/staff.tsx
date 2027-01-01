import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Controller, type UseFormRegisterReturn, useForm } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import {
  type Invitation,
  type Member,
  type Role,
  refreshStaff,
  rolesQuery,
  staffQuery,
} from "@/api/staff";
import { ConfirmButton } from "@/components/confirm";
import {
  applyProblem,
  FormAlert,
  FormField,
  SubmitButton,
  SwitchField,
  TextField,
} from "@/components/form";
import { ItemRow, ItemsLoading } from "@/components/items";
import { SheetForm } from "@/components/sheet-form";
import { Page, Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { formatDate, plural } from "@/lib/format";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { Roles, within } from "./roles";

export function StaffPage() {
  useTitle("Equipe");
  const arena = useArena();
  const staff = useQuery(staffQuery(arena.tenant.id));
  const roles = useQuery(rolesQuery(arena.tenant.id));
  const [editing, setEditing] = useState<Member | "convite">();
  const failed = [staff, roles].find((query) => query.error && !query.data);
  if (failed) return <LoadError error={failed.error} onRetry={() => failed.refetch()} />;

  const room = arena.context.limits.find((item) => item.key === "staff_users");
  const full = room?.limit != null && room.used >= room.limit;
  const usage =
    room &&
    (room.limit === null
      ? plural(room.used, "pessoa com acesso.", "pessoas com acesso.")
      : `${room.used} de ${plural(room.limit, "vaga usada", "vagas usadas")} no plano, contando convites em aberto.`);
  return (
    <Page
      title="Equipe"
      summary={
        usage && (full ? `${usage} Para convidar, libere uma vaga ou mude de plano.` : usage)
      }
      actions={
        !arena.readOnly &&
        roles.data && (
          <Button disabled={full} onClick={() => setEditing("convite")}>
            <PlusIcon data-icon="inline-start" />
            Convidar pessoa
          </Button>
        )
      }
    >
      {staff.data && roles.data ? (
        <div className="flex flex-col gap-10">
          <ul className="border-rule border-b">
            {staff.data.members.map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                onOpen={canManage(arena, member, roles.data) ? () => setEditing(member) : undefined}
              />
            ))}
          </ul>
          {staff.data.invitations.length > 0 && (
            <Section title="Convites em aberto">
              <ul className="border-rule border-b">
                {staff.data.invitations.map((invitation) => (
                  <InvitationRow
                    key={invitation.id}
                    arena={arena}
                    invitation={invitation}
                    role={roles.data.find((role) => role.id === invitation.role_id)}
                  />
                ))}
              </ul>
            </Section>
          )}
          <Roles arena={arena} roles={roles.data} members={staff.data.members} />
        </div>
      ) : (
        <ItemsLoading label="Carregando a equipe" />
      )}
      {editing === "convite" && (
        <InviteSheet arena={arena} roles={roles.data ?? []} onClose={() => setEditing(undefined)} />
      )}
      {editing && editing !== "convite" && (
        <MemberSheet
          key={editing.id}
          arena={arena}
          member={editing}
          roles={roles.data ?? []}
          onClose={() => setEditing(undefined)}
        />
      )}
    </Page>
  );
}

/** Ninguém muda o próprio acesso nem o de quem pode mais. A API recusa os dois casos. */
function canManage(arena: Arena, member: Member, roles: Role[]) {
  const role = roles.find((item) => item.id === member.role.id);
  return !arena.readOnly && !member.is_you && !!role && within(role, arena);
}

function MemberRow({ member, onOpen }: { member: Member; onOpen: (() => void) | undefined }) {
  return (
    <ItemRow
      name={member.name}
      badge={
        <>
          {member.is_you && <Badge variant="neutral">Você</Badge>}
          {member.status !== "active" && <Badge variant="warning">Sem acesso</Badge>}
        </>
      }
      details={member.email}
      menu={<span className="shrink-0 text-right text-sm">{member.role.name}</span>}
      onOpen={onOpen}
    />
  );
}

function InvitationRow({
  arena,
  invitation,
  role,
}: {
  arena: Arena;
  invitation: Invitation;
  role: Role | undefined;
}) {
  const path = { tenant_id: arena.tenant.id };
  const expired = Date.parse(invitation.expires_at) < Date.now();
  const resend = useMutation({
    mutationFn: async () => {
      await call(
        api.POST("/api/v1/tenants/{tenant_id}/staff/invitations", {
          params: { path },
          body: { email: invitation.email, role_id: invitation.role_id },
        }),
      );
      await refreshStaff(arena.tenant.id);
    },
  });
  const reachable = role && within(role, arena);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-rule border-t py-3 text-sm">
      <div className="min-w-0">
        <p className="break-words font-medium">{invitation.email}</p>
        <p className="text-[13px] text-muted-foreground leading-5">
          {role?.name}
          {" · "}
          {expired ? (
            <span className="text-warning-ink">Expirou em {formatDate(invitation.expires_at)}</span>
          ) : (
            `Vale até ${formatDate(invitation.expires_at)}`
          )}
        </p>
      </div>
      {!arena.readOnly && (
        <div className="flex flex-wrap gap-2">
          {reachable && (
            <SubmitButton
              type="button"
              variant="outline"
              pending={resend.isPending}
              onClick={() => resend.mutate()}
            >
              Reenviar
              <span className="sr-only"> o convite de {invitation.email}</span>
            </SubmitButton>
          )}
          <ConfirmButton
            label="Cancelar convite"
            title={`Cancelar o convite de ${invitation.email}?`}
            text="O link que a pessoa recebeu deixa de funcionar."
            confirm="Cancelar o convite"
            run={async () => {
              await call(
                api.DELETE("/api/v1/tenants/{tenant_id}/staff/invitations/{invitation_id}", {
                  params: { path: { ...path, invitation_id: invitation.id } },
                }),
              );
              await refreshStaff(arena.tenant.id);
            }}
          />
        </div>
      )}
      <div className="w-full empty:hidden">
        <FormAlert>{resend.error && asProblem(resend.error).detail}</FormAlert>
      </div>
    </li>
  );
}

function RoleField({
  arena,
  roles,
  field,
  error,
}: {
  arena: Arena;
  roles: Role[];
  field: UseFormRegisterReturn;
  error: string | undefined;
}) {
  return (
    <FormField label="Função" error={error} hint="Define o que a pessoa vê e pode fazer.">
      {(control) => (
        <NativeSelect {...field} {...control}>
          <NativeSelectOption value="" disabled>
            Escolha
          </NativeSelectOption>
          {roles
            .filter((role) => within(role, arena))
            .map((role) => (
              <NativeSelectOption key={role.id} value={role.id}>
                {role.name}
              </NativeSelectOption>
            ))}
        </NativeSelect>
      )}
    </FormField>
  );
}

const inviteSchema = z.object({
  email: z.email("Informe um e-mail válido."),
  role_id: z.string().min(1, "Escolha a função."),
});

function InviteSheet({
  arena,
  roles,
  onClose,
}: {
  arena: Arena;
  roles: Role[];
  onClose: () => void;
}) {
  const form = useForm({
    resolver: zodResolver(inviteSchema),
    defaultValues: { email: "", role_id: "" },
  });
  const { errors } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      await call(
        api.POST("/api/v1/tenants/{tenant_id}/staff/invitations", {
          params: { path: { tenant_id: arena.tenant.id } },
          body,
        }),
      );
      await refreshStaff(arena.tenant.id);
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["email", "role_id"]);
    }
  });
  return (
    <SheetForm
      form={form}
      title="Convidar pessoa"
      description="Ela recebe por e-mail um link para entrar, que vale por 7 dias."
      submitLabel="Enviar convite"
      readOnly={false}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextField
        label="E-mail"
        type="email"
        autoComplete="off"
        field={form.register("email")}
        error={errors.email?.message}
      />
      <RoleField
        arena={arena}
        roles={roles}
        field={form.register("role_id")}
        error={errors.role_id?.message}
      />
    </SheetForm>
  );
}

const memberSchema = z.object({ role_id: z.string(), active: z.boolean() });

function MemberSheet({
  arena,
  member,
  roles,
  onClose,
}: {
  arena: Arena;
  member: Member;
  roles: Role[];
  onClose: () => void;
}) {
  const form = useForm({
    resolver: zodResolver(memberSchema),
    defaultValues: { role_id: member.role.id, active: member.status === "active" },
  });
  const { errors } = form.formState;
  const submit = form.handleSubmit(async ({ role_id, active }) => {
    try {
      await call(
        api.PATCH("/api/v1/tenants/{tenant_id}/staff/{staff_id}", {
          params: { path: { tenant_id: arena.tenant.id, staff_id: member.id } },
          body: { role_id, status: active ? "active" : "disabled" },
        }),
      );
      await refreshStaff(arena.tenant.id);
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["role_id"]);
    }
  });
  return (
    <SheetForm
      form={form}
      title={member.name}
      description={member.email}
      submitLabel="Salvar"
      readOnly={false}
      onSubmit={submit}
      onClose={onClose}
    >
      <RoleField
        arena={arena}
        roles={roles}
        field={form.register("role_id")}
        error={errors.role_id?.message}
      />
      <Controller
        control={form.control}
        name="active"
        render={({ field }) => (
          <SwitchField
            label="Acesso ao painel"
            hint="Sem acesso, a pessoa sai na hora e libera uma vaga no plano. O que ela fez continua no histórico."
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
    </SheetForm>
  );
}
