import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import type { Schemas } from "@/api/client";
import { setupQuery } from "@/api/settings";
import { ItemsLoading } from "@/components/items";
import { Facts, Page, Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { formatDate } from "@/lib/format";
import { permissionAreas, timezoneLabel } from "@/lib/labels";
import { useTitle } from "@/lib/use-title";
import { useArena } from "../tenant";
import { SetupChecklist } from "./setup";
import { Today } from "./today";

export function OverviewPage() {
  const { tenant, context: data } = useArena();
  useTitle(tenant.name);
  return (
    <Page
      title={tenant.name}
      badge={data.tenant.status === "suspended" && <Badge variant="negative">Suspensa</Badge>}
      summary={
        data.published_at
          ? "A página pública está no ar."
          : "O endereço já funciona. Quem abrir vê só o nome da arena."
      }
      actions={
        data.public_url && (
          <Button variant="outline" asChild>
            <a href={data.public_url} target="_blank" rel="noreferrer">
              Abrir página pública
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </Button>
        )
      }
    >
      <OverviewContent data={data} />
    </Page>
  );
}

function OverviewContent({ data }: { data: Schemas["TenantContextOutput"] }) {
  const arena = useArena();
  const allowed = new Set(data.permissions);
  const seesDay = arena.can("schedule.read");
  const setup = useQuery({ ...setupQuery(data.tenant.id), enabled: !data.published_at });
  if (setup.isLoading) return <ItemsLoading label="Carregando a visão geral" />;
  return (
    <>
      {setup.error && <LoadError error={setup.error} onRetry={() => setup.refetch()} />}
      {!data.published_at && setup.data && setup.data.length > 0 && (
        <SetupChecklist steps={setup.data} />
      )}
      {seesDay && <Today arena={arena} />}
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
      {!seesDay && (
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
        </Section>
      )}
    </>
  );
}
