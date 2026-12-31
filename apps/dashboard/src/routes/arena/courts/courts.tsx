import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@quadraai/ui/components/dropdown-menu";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon, EllipsisVerticalIcon, PlusIcon } from "lucide-react";
import { Link } from "react-router";
import { type Court, courtsQuery, type Modality, modalitiesQuery } from "@/api/arena";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { FormAlert } from "@/components/form";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { Photo } from "./photo";

/** Vagas de quadra ativa no plano. Sem limite, sempre cabe mais uma. */
export function courtRoom(arena: Arena) {
  const found = arena.context.limits.find((item) => item.key === "active_courts");
  const limit = found?.limit ?? null;
  const used = found?.used ?? 0;
  return { limit, used, full: limit !== null && used >= limit };
}

export const statusLabels: Record<Court["status"], string> = {
  active: "Ativa",
  maintenance: "Em manutenção",
  inactive: "Desativada",
};

export function CourtsPage() {
  useTitle("Quadras");
  const arena = useArena();
  const courts = useQuery(courtsQuery(arena.tenant.id));
  const modalities = useQuery(modalitiesQuery(arena.tenant.id));
  const add = !arena.readOnly && (
    <Button asChild>
      <Link to="nova">
        <PlusIcon data-icon="inline-start" />
        Nova quadra
      </Link>
    </Button>
  );

  if (courts.error && !courts.data) {
    return <LoadError error={courts.error} onRetry={() => courts.refetch()} />;
  }
  if (courts.data?.length === 0) {
    return (
      <Page title="Quadras">
        <Message title="Cadastre a primeira quadra" action={add}>
          Basta o nome para começar. Modalidades, preço e fotos podem vir depois.
        </Message>
      </Page>
    );
  }
  return (
    <Page title="Quadras" summary={<RoomSummary arena={arena} />} actions={add}>
      {courts.data ? (
        <CourtList arena={arena} courts={courts.data} modalities={modalities.data} />
      ) : (
        <div className="flex flex-col gap-px" aria-busy="true">
          <span className="sr-only">Carregando as quadras</span>
          {["a", "b", "c"].map((key) => (
            <div key={key} className="flex items-center gap-4 border-rule border-t py-3">
              <Skeleton className="h-12 w-16" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-48" />
              </div>
              <Skeleton className="h-4 w-20" />
            </div>
          ))}
        </div>
      )}
    </Page>
  );
}

function RoomSummary({ arena }: { arena: Arena }) {
  const { limit, used, full } = courtRoom(arena);
  if (limit === null) return plural(used, "quadra ativa", "quadras ativas");
  const usage = `${used} de ${plural(limit, "quadra ativa", "quadras ativas")} no plano.`;
  if (used > limit)
    return `${usage} As quadras continuam funcionando, mas nenhuma pode ser ativada.`;
  return full ? `${usage} Para ativar outra, desative uma ou mude de plano.` : usage;
}

function CourtList({
  arena,
  courts,
  modalities,
}: {
  arena: Arena;
  courts: Court[];
  modalities: Modality[] | undefined;
}) {
  const client = useQueryClient();
  const { queryKey } = courtsQuery(arena.tenant.id);
  const move = useMutation({
    mutationFn: (ids: string[]) =>
      call(
        api.PUT("/api/v1/tenants/{tenant_id}/courts/order", {
          params: { path: { tenant_id: arena.tenant.id } },
          body: { ids },
        }),
      ),
    onSuccess: (saved) => client.setQueryData(queryKey, saved),
    onError: () => client.invalidateQueries({ queryKey }),
  });
  const swap = (index: number, other: number) => {
    const ids = courts.map((court) => court.id);
    [ids[index], ids[other]] = [ids[other] as string, ids[index] as string];
    move.mutate(ids);
  };

  return (
    <div className="flex flex-col gap-3">
      <FormAlert>{move.error && asProblem(move.error).detail}</FormAlert>
      <ul className="border-rule border-b">
        {courts.map((court, index) => (
          <li
            key={court.id}
            className="relative flex items-center gap-3 border-rule border-t py-3 hover:bg-muted/60 sm:gap-4"
          >
            <Photo
              tenantId={arena.tenant.id}
              mediaId={court.media_ids[0]}
              sizes="64px"
              decorative
              className="h-12 w-16 rounded-lg"
            />
            <div className="min-w-0 flex-1 text-sm">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {/* A linha inteira abre a quadra, com um só link para quem usa leitor de tela. */}
                <Link
                  to={court.id}
                  className="min-w-0 truncate rounded-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
                >
                  {court.name}
                </Link>
                {court.status !== "active" && (
                  <Badge variant={court.status === "maintenance" ? "warning" : "neutral"}>
                    {statusLabels[court.status]}
                  </Badge>
                )}
              </div>
              <CourtDetails court={court} modalities={modalities} />
            </div>
            <div className="shrink-0 text-right text-sm tabular-nums">
              {court.base_price_cents > 0 ? (
                <>
                  {formatMoney(court.base_price_cents)}
                  <span className="block text-[13px] text-muted-foreground">por hora</span>
                </>
              ) : (
                <span className="text-warning-ink">Sem preço base</span>
              )}
            </div>
            {courts.length > 1 && !arena.readOnly && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="z-1"
                    aria-label={`Ordem de ${court.name}`}
                  >
                    <EllipsisVerticalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      disabled={index === 0 || move.isPending}
                      onSelect={() => swap(index, index - 1)}
                      className="max-sm:h-11"
                    >
                      <ArrowUpIcon />
                      Mover para cima
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={index === courts.length - 1 || move.isPending}
                      onSelect={() => swap(index, index + 1)}
                      className="max-sm:h-11"
                    >
                      <ArrowDownIcon />
                      Mover para baixo
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </li>
        ))}
      </ul>
      {courts.length > 1 && (
        <p className="text-muted-foreground text-sm">
          Esta também é a ordem das quadras na agenda e na página pública.
        </p>
      )}
    </div>
  );
}

function CourtDetails({ court, modalities }: { court: Court; modalities: Modality[] | undefined }) {
  const names = modalities?.filter((m) => court.modality_ids.includes(m.id)).map((m) => m.name);
  const features = [
    court.is_covered && "Coberta",
    court.has_lighting && "Iluminação",
    court.capacity && plural(court.capacity, "pessoa", "pessoas"),
  ].filter(Boolean);
  return (
    <p className="text-[13px] text-muted-foreground leading-5">
      {names &&
        (names.length > 0 ? (
          names.join(", ")
        ) : (
          <span className="text-warning-ink">Sem modalidade</span>
        ))}
      {features.length > 0 && (
        <span className="max-sm:hidden">
          {names && " · "}
          {features.join(" · ")}
        </span>
      )}
    </p>
  );
}
