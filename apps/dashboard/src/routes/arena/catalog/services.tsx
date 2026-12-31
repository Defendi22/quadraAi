import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { Link } from "react-router";
import { type Service, servicesQuery } from "@/api/arena";
import { api, call } from "@/api/client";
import { FormAlert } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { useOrder } from "@/components/order";
import { Photo } from "@/components/photo";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { formatMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";

export const kindLabels: Record<Service["kind"], string> = {
  class: "Aula",
  rental: "Aluguel",
  event: "Evento",
  tournament: "Torneio",
  package: "Pacote",
  other: "Outro",
};
export const priceLabels: Record<Service["price_mode"], string> = {
  fixed: "Valor fixo",
  from: "A partir de",
  on_request: "Sob consulta",
  free: "Gratuito",
};

export function ServicesPage() {
  useTitle("Serviços");
  const arena = useArena();
  const services = useQuery(servicesQuery(arena.tenant.id));
  const add = !arena.readOnly && (
    <Button asChild>
      <Link to="novo">
        <PlusIcon data-icon="inline-start" />
        Novo serviço
      </Link>
    </Button>
  );
  if (services.error && !services.data) {
    return <LoadError error={services.error} onRetry={() => services.refetch()} />;
  }
  if (services.data?.length === 0) {
    return (
      <Page title="Serviços">
        <Message title="Divulgue o que mais a arena oferece" action={add}>
          Aulas, aluguel de material, festas e torneios. O cliente vê na página pública e fala com
          você para contratar.
        </Message>
      </Page>
    );
  }
  return (
    <Page
      title="Serviços"
      summary="Uma vitrine na página pública. O cliente fala com a arena para contratar."
      actions={add}
    >
      {services.data ? (
        <ServiceList arena={arena} services={services.data} />
      ) : (
        <ItemsLoading label="Carregando os serviços" />
      )}
    </Page>
  );
}

function ServiceList({ arena, services }: { arena: Arena; services: Service[] }) {
  const order = useOrder(services, servicesQuery(arena.tenant.id).queryKey, (ids) =>
    call(
      api.PUT("/api/v1/tenants/{tenant_id}/services/order", {
        params: { path: { tenant_id: arena.tenant.id } },
        body: { ids },
      }),
    ),
  );
  const withPhotos = services.some((service) => service.media_ids.length > 0);
  return (
    <div className="flex flex-col gap-3">
      <FormAlert>{order.error}</FormAlert>
      <ul className="border-rule border-b">
        {services.map((service, index) => (
          <li
            key={service.id}
            className="relative flex min-h-16 items-center gap-3 border-rule border-t py-3 hover:bg-muted/60 sm:gap-4"
          >
            {withPhotos && (
              <Photo
                tenantId={arena.tenant.id}
                mediaId={service.media_ids[0]}
                sizes="64px"
                decorative
                className="h-12 w-16 rounded-lg"
              />
            )}
            <div className="min-w-0 flex-1 text-sm">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Link
                  to={service.id}
                  className="min-w-0 break-words rounded-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
                >
                  {service.name}
                </Link>
                {!service.is_active && <Badge variant="neutral">Fora da página</Badge>}
              </div>
              <p className="text-[13px] text-muted-foreground leading-5">
                {[kindLabels[service.kind], service.availability.summary]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <Price service={service} />
            {!arena.readOnly && order.menu(service, index)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Price({ service }: { service: Service }) {
  const { price_mode: mode, price_cents: cents } = service;
  return (
    <div className="shrink-0 text-right text-sm tabular-nums">
      {mode === "from" && (
        <span className="block text-[13px] text-muted-foreground">{priceLabels.from}</span>
      )}
      {cents === null ? priceLabels[mode] : formatMoney(cents)}
    </div>
  );
}
