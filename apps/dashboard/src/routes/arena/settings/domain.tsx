import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, AlertDescription, AlertTitle } from "@quadraai/ui/components/alert";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Spinner } from "@quadraai/ui/components/spinner";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import {
  type ArenaDomain,
  type ArenaDomains,
  type DomainRecord,
  domainsQuery,
  storeDomains,
} from "@/api/settings";
import { ConfirmDialog } from "@/components/confirm";
import { DomainStatus } from "@/components/domain-status";
import { applyProblem, FormAlert, SubmitButton, TextField } from "@/components/form";
import { Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { formatDate, formatDateTime } from "@/lib/format";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { SettingsLoading } from "./layout";

const at = (arena: Arena, id: string) => ({
  params: { path: { tenant_id: arena.tenant.id, domain_id: id } },
});

export function DomainPage() {
  useTitle("Domínio");
  const arena = useArena();
  const domains = useQuery(domainsQuery(arena.tenant.id));
  if (domains.error && !domains.data) {
    return <LoadError error={domains.error} onRetry={() => domains.refetch()} />;
  }
  if (!domains.data) return <SettingsLoading />;
  const { items } = domains.data;
  const platform = items.find((item) => item.kind === "platform");
  return (
    <div className="flex flex-col gap-10">
      <Section title="Endereços da página">
        <p className="max-w-2xl text-muted-foreground text-sm">
          Todos abrem a mesma página. Quem entra por outro endereço é levado ao principal.
        </p>
        <ul className="border-rule border-b">
          {items.map((item) => (
            <Address key={item.id} arena={arena} item={item} fallback={platform?.hostname} />
          ))}
        </ul>
      </Section>
      <Section title="Usar um domínio próprio">
        <AddDomain arena={arena} state={domains.data} />
      </Section>
    </div>
  );
}

function AddDomain({ arena, state }: { arena: Arena; state: ArenaDomains }) {
  const form = useForm({
    resolver: zodResolver(z.object({ hostname: z.string().trim().min(1, "Informe o domínio.") })),
    defaultValues: { hostname: "" },
  });
  if (!state.module_available) {
    return (
      <Note>Domínio próprio não faz parte do seu plano. O endereço do QuadraAI continua.</Note>
    );
  }
  if (!state.module_enabled) {
    return (
      <Note>
        O recurso está desligado.{" "}
        {arena.can("modules.manage") ? (
          <Link
            to={`${arena.base}/configuracoes/modulos`}
            className="text-foreground underline underline-offset-4"
          >
            Ligar em Módulos
          </Link>
        ) : (
          "Peça a quem administra a arena para ligar em Módulos."
        )}
      </Note>
    );
  }
  if (arena.readOnly) return null;
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      await storeDomains(
        arena.tenant.id,
        call(
          api.POST("/api/v1/tenants/{tenant_id}/domains", {
            params: { path: { tenant_id: arena.tenant.id } },
            body,
          }),
        ),
      );
      form.reset();
    } catch (error) {
      applyProblem(error, form.setError, ["hostname"]);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="flex max-w-xl flex-col gap-4">
      <FormAlert>{errors.root?.message}</FormAlert>
      <TextField
        label="Domínio da arena"
        hint="Um que a arena já tenha comprado, com ou sem www. Mostramos em seguida o que criar no DNS."
        placeholder="suaarena.com.br"
        inputMode="url"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.hostname?.message}
        field={form.register("hostname")}
      />
      <SubmitButton pending={isSubmitting} className="self-start">
        Adicionar domínio
      </SubmitButton>
    </form>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="max-w-2xl text-muted-foreground text-sm">{children}</p>
);

function Address({
  arena,
  item,
  fallback,
}: {
  arena: Arena;
  item: ArenaDomain;
  /** O endereço do QuadraAI, que funciona sempre. */
  fallback: string | undefined;
}) {
  const own = item.kind === "custom";
  const live = item.status === "active" || item.status === "degraded";
  const blocked = item.reason === "blocked" && item.status === "disabled";
  return (
    <li className="flex flex-col gap-4 border-rule border-t py-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {live ? (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-w-0 items-center gap-1.5 break-all rounded-sm font-medium underline-offset-4 hover:underline"
              >
                {item.hostname}
                <ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
              </a>
            ) : (
              <span className="min-w-0 break-all font-medium">{item.hostname}</span>
            )}
            <DomainStatus status={item.status} />
            {item.is_primary && <Badge variant="neutral">Principal</Badge>}
          </h3>
          <p className="max-w-2xl text-muted-foreground">
            {own ? situation(item) : "Vem com o QuadraAI e não depende de configuração."}
          </p>
        </div>
        {!arena.readOnly && (
          <div className="flex flex-wrap gap-2 empty:hidden">
            {item.can_be_primary && <MakePrimary arena={arena} item={item} />}
            {own && !blocked && <Remove arena={arena} item={item} />}
          </div>
        )}
      </div>
      {item.status === "degraded" && item.deadline && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>O domínio parou de funcionar</AlertTitle>
          <AlertDescription>
            Corrija o registro indicado até {formatDate(item.deadline)}, ou ele sai do ar.
            {fallback && ` Enquanto isso, divulgue ${fallback}.`}
          </AlertDescription>
        </Alert>
      )}
      {own &&
        !blocked &&
        (item.status === "active" ? (
          <details className="group">
            <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground underline-offset-4 hover:underline">
              Ver registros do DNS
            </summary>
            <p className="pt-3 text-muted-foreground">
              Não apague estes registros: o endereço depende deles.
            </p>
            <Records item={item} />
          </details>
        ) : (
          <div>
            <Records item={item} />
            {!arena.readOnly && <Check arena={arena} item={item} />}
          </div>
        ))}
    </li>
  );
}

/** O que está acontecendo e o que se espera da arena. */
function situation(item: ArenaDomain): string {
  const root = item.root_hostname ? ` ${item.root_hostname}, sem www, leva ao mesmo lugar.` : "";
  switch (item.status) {
    case "pending_verification":
      return `Crie os registros abaixo onde o domínio foi comprado, como Registro.br, GoDaddy ou Hostinger. Conferimos sozinhos a cada poucos minutos${item.deadline ? `, até ${formatDate(item.deadline)}` : ""}.`;
    case "verified":
      return "Já sabemos que o domínio é da arena. Falta apontar para cá.";
    case "provisioning":
      return "O DNS está certo. Agora sai o certificado de segurança, em geral em até 30 minutos. Não precisa fazer nada.";
    case "active":
      return `Funcionando.${root}`;
    case "degraded":
      return "O registro mudou no DNS do domínio.";
    case "failed":
      return item.reason === "certificate_missing"
        ? "O certificado de segurança não saiu. Confira de novo e, se repetir, fale com o suporte do QuadraAI."
        : "Os registros não apareceram em 7 dias. Depois de criá-los, confira de novo.";
    case "disabled":
      if (item.reason === "transferred") {
        return "Outra arena comprovou que este domínio agora é dela. Remova-o, ou comprove de novo se foi engano.";
      }
      if (item.reason === "not_pointing") {
        return "Saiu do ar depois de 14 dias sem apontar para cá. Para voltar, confira de novo.";
      }
      return "O QuadraAI tirou este domínio do ar. Fale com o suporte.";
  }
}

const states = {
  ok: ["Certo", "positive"],
  waiting: ["Falta", "neutral"],
  wrong: ["Corrigir", "warning"],
} as const;

function Records({ item }: { item: ArenaDomain }) {
  return (
    <ul className="mt-4 rounded-lg border" aria-label={`Registros do DNS de ${item.hostname}`}>
      {item.records.map((record) => (
        <Record key={record.type} record={record} />
      ))}
    </ul>
  );
}

function Record({ record }: { record: DomainRecord }) {
  const [label, variant] = states[record.state];
  return (
    <li className="flex flex-col gap-3 border-rule p-4 not-first:border-t">
      <div className="flex items-start justify-between gap-4">
        <p className="font-medium">
          {record.purpose}
          {record.optional && <span className="text-muted-foreground"> (opcional)</span>}
        </p>
        <Badge variant={variant}>{label}</Badge>
      </div>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[4rem_minmax(0,2fr)_minmax(0,5fr)]">
        <Part name="Tipo" value={record.type} />
        <Part name="Nome" value={record.name} copy={`Copiar nome do registro ${record.type}`} />
        <Part name="Valor" value={record.value} copy={`Copiar valor do registro ${record.type}`} />
      </dl>
      {record.message && (
        <p className={record.state === "wrong" ? "text-foreground" : "text-muted-foreground"}>
          {record.message}
        </p>
      )}
    </li>
  );
}

function Part({ name, value, copy }: { name: string; value: string; copy?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-[13px] text-muted-foreground">{name}</dt>
      <dd className="flex min-h-8 min-w-0 items-center gap-1">
        <span className="min-w-0 break-all">{value}</span>
        {copy && <CopyButton label={copy} value={value} />}
      </dd>
    </div>
  );
}

function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      return; // O texto continua selecionável.
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  };
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0 max-sm:size-11"
        aria-label={label}
        onClick={copy}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
      <span className="sr-only" aria-live="polite">
        {copied && "Copiado"}
      </span>
    </>
  );
}

function Check({ arena, item }: { arena: Arena; item: ArenaDomain }) {
  const check = useMutation({
    mutationFn: () =>
      storeDomains(
        arena.tenant.id,
        call(
          api.POST("/api/v1/tenants/{tenant_id}/domains/{domain_id}/verify", at(arena, item.id)),
        ),
      ),
  });
  const busy = check.isPending || item.checking;
  return (
    <div className="flex flex-col gap-3 pt-4">
      <FormAlert>{check.error && asProblem(check.error).detail}</FormAlert>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => check.mutate()}>
          {busy && <Spinner data-icon="inline-start" />}
          Conferir agora
        </Button>
        <p className="text-muted-foreground" aria-live="polite">
          {busy
            ? "Consultando o DNS"
            : item.last_checked_at
              ? `Última conferência: ${formatDateTime(item.last_checked_at)}`
              : "Um registro novo pode levar algumas horas para aparecer."}
        </p>
      </div>
    </div>
  );
}

function MakePrimary({ arena, item }: { arena: Arena; item: ArenaDomain }) {
  return (
    <ConfirmDialog
      title="Mudar o endereço principal?"
      text={`A página passa a abrir em ${item.hostname}. Os outros endereços continuam funcionando e levam até ele.`}
      confirm="Usar como principal"
      positive
      run={() =>
        storeDomains(
          arena.tenant.id,
          call(
            api.POST(
              "/api/v1/tenants/{tenant_id}/domains/{domain_id}/make-primary",
              at(arena, item.id),
            ),
          ),
        )
      }
      trigger={
        <Button type="button" variant="outline" size="sm" className="max-sm:h-11">
          Usar como principal
        </Button>
      }
    />
  );
}

function Remove({ arena, item }: { arena: Arena; item: ArenaDomain }) {
  return (
    <ConfirmDialog
      title={`Remover ${item.hostname}?`}
      text={
        item.is_primary
          ? "Ele para de abrir a página, e o endereço do QuadraAI volta a ser o principal. O domínio continua sendo seu."
          : "Ele para de abrir a página. O domínio continua sendo seu, e para voltar é preciso comprovar de novo."
      }
      confirm="Remover domínio"
      run={() =>
        storeDomains(
          arena.tenant.id,
          call(api.DELETE("/api/v1/tenants/{tenant_id}/domains/{domain_id}", at(arena, item.id))),
        )
      }
      trigger={
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-sm:h-11"
          aria-label={`Remover ${item.hostname}`}
        >
          Remover
        </Button>
      }
    />
  );
}
