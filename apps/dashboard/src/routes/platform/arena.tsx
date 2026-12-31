import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@quadraai/ui/components/dialog";
import { FieldGroup } from "@quadraai/ui/components/field";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useParams } from "react-router";
import { z } from "zod";
import { api, call, type Schemas } from "@/api/client";
import { arenaQuery } from "@/api/queries";
import {
  applyProblem,
  FormAlert,
  FormField,
  PasswordField,
  SubmitButton,
  TextField,
} from "@/components/form";
import { Facts, Page, Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { formatDate, formatDateTime, plural } from "@/lib/format";
import { historyLabels, timezoneLabel } from "@/lib/labels";
import { useTitle } from "@/lib/use-title";
import { ArenaStatus } from "./status";

type Arena = Schemas["TenantDetail"];

/** Guarda o detalhe devolvido pela ação e atualiza listas e contagens. */
function useStoreArena() {
  const client = useQueryClient();
  return (arena: Arena) => {
    client.setQueryData(arenaQuery(arena.id).queryKey, arena);
    client.invalidateQueries({ queryKey: ["platform", "arenas", "list"] });
    client.invalidateQueries({ queryKey: ["platform", "arenas", "counts"] });
  };
}

export function ArenaPage() {
  const { id = "" } = useParams();
  const arena = useQuery(arenaQuery(id));
  useTitle(arena.data?.name ?? "Arena");

  if (arena.error && !arena.data) {
    return <LoadError error={arena.error} onRetry={() => arena.refetch()} />;
  }
  if (!arena.data) {
    return (
      <Page title="Arena" back={{ to: "/platform", label: "Arenas" }}>
        <div className="flex flex-col gap-6" aria-busy="true">
          <span className="sr-only">Carregando a arena</span>
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </Page>
    );
  }
  const data = arena.data;
  const primary = data.domains.find((domain) => domain.is_primary);
  return (
    <Page
      title={data.name}
      badge={<ArenaStatus status={data.status} hasOwner={data.has_owner} />}
      back={{ to: "/platform", label: "Arenas" }}
      actions={
        primary && (
          <Button variant="outline" asChild>
            <a href={primary.url} target="_blank" rel="noreferrer">
              Abrir página pública
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </Button>
        )
      }
    >
      <Facts
        items={[
          ["Endereço", primary ? new URL(primary.url).host : "Sem endereço ativo"],
          [
            "Página pública",
            data.published_at ? `Publicada em ${formatDate(data.published_at)}` : "Provisória",
          ],
          ["Plano", data.plan_name ?? "Sem plano"],
          ["Fuso horário", timezoneLabel(data.timezone)],
        ]}
      />
      <Owner arena={data} />
      <History items={data.history} />
      {data.status === "active" && <Suspend arena={data} />}
      {data.status === "suspended" && <Reactivate arena={data} />}
    </Page>
  );
}

function Owner({ arena }: { arena: Arena }) {
  const invitation = arena.owner_invitation;
  const expired = invitation && new Date(invitation.expires_at) < new Date();
  return (
    <Section title="Proprietário">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex flex-col gap-1">
          {arena.owners_active > 0 && (
            <p>{plural(arena.owners_active, "proprietário ativo", "proprietários ativos")}.</p>
          )}
          {invitation ? (
            <p className="break-words">
              {expired
                ? `O convite de ${invitation.email} venceu em ${formatDateTime(invitation.expires_at)}.`
                : `Convite enviado para ${invitation.email}. Vale até ${formatDateTime(invitation.expires_at)}.`}
            </p>
          ) : (
            arena.owners_active === 0 && <p>Ninguém foi convidado ainda.</p>
          )}
        </div>
        {arena.status === "active" && (
          <InviteOwner
            arena={arena}
            label={invitation ? "Enviar outro convite" : "Convidar proprietário"}
          />
        )}
      </div>
    </Section>
  );
}

const inviteSchema = z.object({ email: z.email("Informe um e-mail válido.") });

function InviteOwner({ arena, label }: { arena: Arena; label: string }) {
  const [open, setOpen] = useState(false);
  const storeArena = useStoreArena();
  const form = useForm({
    resolver: zodResolver(inviteSchema),
    values: { email: arena.owner_invitation?.email ?? "" },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      storeArena(
        await call(
          api.POST("/api/platform/tenants/{tenant_id}/owner-invitation", {
            params: { path: { tenant_id: arena.id } },
            body,
          }),
        ),
      );
      setOpen(false);
    } catch (error) {
      applyProblem(error, form.setError, ["email"]);
    }
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        form.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">{label}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Convidar proprietário de {arena.name}</DialogTitle>
          <DialogDescription>
            O link vale por 7 dias. Se já existe um convite aberto para esta pessoa, ele deixa de
            valer.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate>
          <FieldGroup className="gap-5">
            <FormAlert>{errors.root?.message}</FormAlert>
            <TextField
              label="E-mail"
              type="email"
              autoComplete="off"
              field={form.register("email")}
              error={errors.email?.message}
            />
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">Cancelar</Button>
              </DialogClose>
              <SubmitButton pending={isSubmitting}>Enviar convite</SubmitButton>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function History({ items }: { items: Arena["history"] }) {
  return (
    <Section title="Histórico">
      <ul className="text-sm">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-rule border-t py-3"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>{historyLabels[item.action] ?? item.action}</span>
              {item.reason && (
                <span className="break-words text-muted-foreground">{item.reason}</span>
              )}
            </span>
            <time dateTime={item.created_at} className="text-muted-foreground tabular-nums">
              {formatDateTime(item.created_at)}
            </time>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const reason = z.string().trim().min(3, "Escreva o motivo.").max(300, "Use até 300 caracteres.");
const suspendSchema = z.object({ reason, password: z.string().min(1, "Informe sua senha.") });

function Suspend({ arena }: { arena: Arena }) {
  const [open, setOpen] = useState(false);
  const storeArena = useStoreArena();
  const form = useForm({
    resolver: zodResolver(suspendSchema),
    defaultValues: { reason: "", password: "" },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      storeArena(
        await call(
          api.POST("/api/platform/tenants/{tenant_id}/suspend", {
            params: { path: { tenant_id: arena.id } },
            body,
          }),
        ),
      );
    } catch (error) {
      applyProblem(error, form.setError, ["reason", "password"]);
    }
  });
  return (
    <Section title="Suspender">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted-foreground text-sm">
          A página pública sai do ar e a equipe só consegue consultar. Nenhum dado é apagado, e você
          pode reativar quando quiser.
        </p>
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            form.reset();
          }}
        >
          <DialogTrigger asChild>
            <Button variant="outline" className="text-destructive hover:text-destructive">
              Suspender arena
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Suspender {arena.name}?</DialogTitle>
              <DialogDescription>
                A página pública sai do ar agora e a equipe perde a permissão de alterar dados.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submit} noValidate>
              <FieldGroup className="gap-5">
                <FormAlert>{errors.root?.message}</FormAlert>
                <FormField
                  label="Motivo"
                  hint="Fica no histórico. A arena não vê este texto."
                  error={errors.reason?.message}
                >
                  {(control) => <Textarea {...form.register("reason")} {...control} />}
                </FormField>
                <PasswordField
                  label="Sua senha"
                  autoComplete="current-password"
                  field={form.register("password")}
                  error={errors.password?.message}
                />
                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="outline">Cancelar</Button>
                  </DialogClose>
                  <SubmitButton pending={isSubmitting} variant="destructive">
                    Suspender {arena.name}
                  </SubmitButton>
                </DialogFooter>
              </FieldGroup>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </Section>
  );
}

function Reactivate({ arena }: { arena: Arena }) {
  const storeArena = useStoreArena();
  const form = useForm({
    resolver: zodResolver(z.object({ reason })),
    defaultValues: { reason: "" },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      storeArena(
        await call(
          api.POST("/api/platform/tenants/{tenant_id}/reactivate", {
            params: { path: { tenant_id: arena.id } },
            body,
          }),
        ),
      );
    } catch (error) {
      applyProblem(error, form.setError, ["reason"]);
    }
  });
  return (
    <Section title="Reativar">
      <form onSubmit={submit} noValidate className="max-w-lg">
        <FieldGroup className="gap-5">
          <p className="text-muted-foreground text-sm">
            A página pública volta ao ar e a equipe recupera o acesso, com todos os dados como
            estavam.
          </p>
          <FormAlert>{errors.root?.message}</FormAlert>
          <FormField label="Motivo" hint="Fica no histórico." error={errors.reason?.message}>
            {(control) => <Textarea {...form.register("reason")} {...control} />}
          </FormField>
          <SubmitButton pending={isSubmitting} className="self-start">
            Reativar arena
          </SubmitButton>
        </FieldGroup>
      </form>
    </Section>
  );
}
