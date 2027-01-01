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
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Outlet, useOutletContext, useParams } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type ArenaDetail, arenaQuery, planModulesQuery, storeArena } from "@/api/console";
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
import { Tabs } from "@/components/tabs";
import { formatDate, formatDateTime, plural } from "@/lib/format";
import { timezoneLabel } from "@/lib/labels";
import { useTitle } from "@/lib/use-title";
import { AddressRow, reasonSchema } from "./addresses";
import { describe } from "./history";
import { ArenaStatus } from "./status";

type Arena = ArenaDetail;

/** Cabeçalho e abas de uma arena. Cada aba recebe a arena já carregada. */
export function ArenaLayout() {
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
  const live = data.domains.find((domain) => domain.is_primary && domain.status !== "disabled");
  return (
    <Page
      title={data.name}
      badge={<ArenaStatus status={data.status} hasOwner={data.has_owner} />}
      back={{ to: "/platform", label: "Arenas" }}
      actions={
        live && (
          <Button variant="outline" asChild>
            <a href={live.url} target="_blank" rel="noreferrer">
              Abrir página pública
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </Button>
        )
      }
    >
      <Tabs
        label="Seções da arena"
        base={`/platform/${data.id}`}
        items={[
          { path: "", label: "Resumo" },
          { path: "/contrato", label: "Contrato e módulos" },
        ]}
      />
      <Outlet context={data} />
    </Page>
  );
}

export function ArenaPage() {
  const data = useOutletContext<Arena>();
  return (
    <>
      <Facts
        items={[
          [
            "Página pública",
            data.published_at ? `Publicada em ${formatDate(data.published_at)}` : "Provisória",
          ],
          ["Plano", data.plan_name ?? "Sem plano"],
          ["Criada em", formatDate(data.created_at)],
          ["Fuso horário", timezoneLabel(data.timezone)],
        ]}
      />
      <Owner arena={data} />
      <Section title="Endereços">
        <ul className="border-rule border-b">
          {data.domains.map((domain) => (
            <AddressRow key={domain.id} domain={domain} />
          ))}
        </ul>
      </Section>
      <History items={data.history} />
      {data.status === "active" && <Suspend arena={data} />}
      {data.status === "suspended" && <Reactivate arena={data} />}
    </>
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

const inviteSchema = z.object({
  email: z.email("Informe um e-mail válido."),
  password: z.string().min(1, "Informe sua senha."),
});

function InviteOwner({ arena, label }: { arena: Arena; label: string }) {
  const [open, setOpen] = useState(false);
  const form = useForm({
    resolver: zodResolver(inviteSchema),
    values: { email: arena.owner_invitation?.email ?? "", password: "" },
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
      applyProblem(error, form.setError, ["email", "password"]);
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
            Quem aceitar verá todos os dados da arena, e os proprietários atuais serão avisados por
            e-mail. O link vale por 7 dias e substitui um convite aberto para a mesma pessoa.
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
              <SubmitButton pending={isSubmitting}>Enviar convite</SubmitButton>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function History({ items }: { items: Arena["history"] }) {
  const modules = useQuery(planModulesQuery);
  return (
    <Section title="Histórico">
      <ul className="text-sm">
        {items.map((item) => {
          const { title, details } = describe(item, modules.data);
          return (
            <li
              key={item.id}
              className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-rule border-t py-3"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span>{title}</span>
                {[...details, item.reason].map(
                  (text) =>
                    text && (
                      <span key={text} className="break-words text-muted-foreground">
                        {text}
                      </span>
                    ),
                )}
              </div>
              <time dateTime={item.created_at} className="text-muted-foreground tabular-nums">
                {formatDateTime(item.created_at)}
              </time>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const suspendSchema = z.object({
  reason: reasonSchema,
  password: z.string().min(1, "Informe sua senha."),
});

function Suspend({ arena }: { arena: Arena }) {
  const [open, setOpen] = useState(false);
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
  const form = useForm({
    resolver: zodResolver(z.object({ reason: reasonSchema })),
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
