import { Alert, AlertDescription, AlertTitle } from "@quadraai/ui/components/alert";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon, LayoutDashboardIcon, TriangleAlertIcon } from "lucide-react";
import { Link, useParams } from "react-router";
import type { Schemas } from "@/api/client";
import { tenantContextQuery } from "@/api/queries";
import { Facts, Page, Section, Shell } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { formatDate } from "@/lib/format";
import { permissionAreas, timezoneLabel } from "@/lib/labels";
import { useTitle } from "@/lib/use-title";
import { useCurrentUser } from "./home";

/** O endereço escolhe a arena entre as da pessoa. Quem autoriza é sempre a API. */
export function TenantArea() {
  const me = useCurrentUser();
  const { slug } = useParams();
  const tenant = me.tenants.find((item) => item.slug === slug);
  const base = `/t/${slug}`;
  return (
    <Shell
      me={me}
      current={base}
      nav={tenant ? [{ to: base, label: "Visão geral", icon: LayoutDashboardIcon, end: true }] : []}
    >
      {tenant ? <Overview key={tenant.id} tenant={tenant} /> : <NoAccess />}
    </Shell>
  );
}

function NoAccess() {
  useTitle("Arena não encontrada");
  return (
    <Message
      title="Você não tem acesso a esta arena"
      action={
        <Button variant="outline" asChild>
          <Link to="/">Ver suas arenas</Link>
        </Button>
      }
    >
      Confira o endereço ou peça um convite a quem administra a arena.
    </Message>
  );
}

function Overview({ tenant }: { tenant: Schemas["TenantSummary"] }) {
  useTitle(tenant.name);
  const context = useQuery(tenantContextQuery(tenant.id));
  const data = context.data;

  if (context.error && !data) {
    return <LoadError error={context.error} onRetry={() => context.refetch()} />;
  }
  return (
    <Page
      title={tenant.name}
      badge={data?.tenant.status === "suspended" && <Badge variant="negative">Suspensa</Badge>}
      summary={
        data &&
        (data.published_at
          ? "A página pública está no ar."
          : "O endereço já funciona. Quem abrir vê só o nome da arena.")
      }
      actions={
        data?.public_url && (
          <Button variant="outline" asChild>
            <a href={data.public_url} target="_blank" rel="noreferrer">
              Abrir página pública
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </Button>
        )
      }
    >
      {data ? <OverviewContent data={data} /> : <OverviewSkeleton />}
    </Page>
  );
}

function OverviewContent({ data }: { data: Schemas["TenantContextOutput"] }) {
  const allowed = new Set(data.permissions);
  return (
    <>
      {data.tenant.status === "suspended" && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>Esta arena está suspensa</AlertTitle>
          <AlertDescription>
            Você consegue consultar os dados, mas não alterar. Fale com o suporte do QuadraAI.
          </AlertDescription>
        </Alert>
      )}
      <Facts
        items={[
          [
            "Endereço na internet",
            data.public_url ? new URL(data.public_url).host : "Ainda sem endereço",
          ],
          [
            "Página pública",
            data.published_at ? `Publicada em ${formatDate(data.published_at)}` : "Provisória",
          ],
          ["Sua função", data.role.name],
          ["Fuso horário", timezoneLabel(data.timezone)],
        ]}
      />
      <Section title="O que você pode fazer aqui">
        <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
          {permissionAreas.map(([area, items]) => {
            const granted = items.filter(([key]) => allowed.has(key));
            if (granted.length === 0) return null;
            return (
              <div key={area} className="flex flex-col gap-1.5">
                <h3 className="font-medium text-sm">{area}</h3>
                <ul className="flex flex-col gap-1 text-muted-foreground text-sm">
                  {granted.map(([key, label]) => (
                    <li key={key}>{label}</li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
        <p className="text-muted-foreground text-sm">
          As telas de agenda, reservas e clientes ainda não foram liberadas.
        </p>
      </Section>
    </>
  );
}

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only">Carregando a arena</span>
      <Skeleton className="h-36 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}
