import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Spinner } from "@quadraai/ui/components/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@quadraai/ui/components/table";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Schemas } from "@/api/client";
import { arenaCountsQuery, arenasQuery, type TenantStatus } from "@/api/queries";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { arenaHost, formatDate, plural } from "@/lib/format";
import { useTitle } from "@/lib/use-title";
import { ArenaStatus } from "./status";

type Counts = Schemas["TenantCounts"];
type Arena = Schemas["TenantListItem"];

const tabs: { label: string; value?: TenantStatus; count: (counts: Counts) => number }[] = [
  { label: "Todas", count: (c) => c.active + c.suspended + c.cancelled },
  { label: "Ativas", value: "active", count: (c) => c.active },
  { label: "Suspensas", value: "suspended", count: (c) => c.suspended },
  { label: "Canceladas", value: "cancelled", count: (c) => c.cancelled },
];

function finding(counts: Counts) {
  const running = `${plural(counts.active, "arena ativa", "arenas ativas")}.`;
  if (counts.without_owner === 0) return `${running} Todas têm proprietário.`;
  return `${running} ${plural(counts.without_owner, "ainda não tem", "ainda não têm")} proprietário.`;
}

export function ArenasPage() {
  useTitle("Arenas");
  const [params, setParams] = useSearchParams();
  const search = params.get("busca") ?? "";
  const status = tabs.find((tab) => tab.value && tab.value === params.get("situacao"))?.value;
  const counts = useQuery(arenaCountsQuery);
  const list = useInfiniteQuery({
    ...arenasQuery(search, status),
    placeholderData: keepPreviousData,
  });
  const arenas = list.data?.pages.flatMap((page) => page.items);
  const total = counts.data && tabs[0]?.count(counts.data);

  const setSearch = (value: string) =>
    setParams(
      (current) => {
        if (value) current.set("busca", value);
        else current.delete("busca");
        return current;
      },
      { replace: true },
    );

  return (
    <Page
      title="Arenas"
      summary={counts.data && total !== 0 && finding(counts.data)}
      actions={
        <Button asChild>
          <Link to="/platform/nova">
            <PlusIcon data-icon="inline-start" />
            Nova arena
          </Link>
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <nav aria-label="Filtrar por situação" className="flex gap-5 overflow-x-auto border-b">
          {tabs.map((tab) => {
            const active = tab.value === status;
            const next = new URLSearchParams(params);
            if (tab.value) next.set("situacao", tab.value);
            else next.delete("situacao");
            return (
              <Link
                key={tab.label}
                to={{ search: next.toString() }}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-2 text-sm max-sm:h-11",
                  active
                    ? "border-court font-medium"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
                {counts.data && (
                  <span className="text-muted-foreground tabular-nums">
                    {tab.count(counts.data)}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
        <SearchBox value={search} onChange={setSearch} />
        {list.error && !arenas ? (
          <LoadError error={list.error} onRetry={() => list.refetch()} />
        ) : !arenas ? (
          <ListSkeleton />
        ) : arenas.length === 0 ? (
          <NoResults
            search={search}
            filtered={status !== undefined}
            onClear={() => setParams({})}
          />
        ) : (
          <div className={cn("flex flex-col gap-4", list.isPlaceholderData && "opacity-60")}>
            <ArenaTable arenas={arenas} />
            <ArenaList arenas={arenas} />
            {list.hasNextPage && (
              <Button
                variant="outline"
                className="self-center"
                disabled={list.isFetchingNextPage}
                onClick={() => list.fetchNextPage()}
              >
                {list.isFetchingNextPage && <Spinner data-icon="inline-start" />}
                Carregar mais
              </Button>
            )}
          </div>
        )}
      </div>
    </Page>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  // Acompanha o endereço quando ele muda por fora (voltar, limpar busca).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (text.trim() !== value) setText(value);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: reage só ao que a pessoa digita
  useEffect(() => {
    const term = text.trim();
    if (term === value) return;
    const timer = setTimeout(() => onChange(term), 250);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <Input
      type="search"
      aria-label="Buscar arena"
      placeholder="Buscar por nome ou endereço"
      className="sm:max-w-xs"
      maxLength={80}
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

function ArenaTable({ arenas }: { arenas: Arena[] }) {
  return (
    <div className="-mx-3 max-sm:hidden">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Arena</TableHead>
            <TableHead>Situação</TableHead>
            <TableHead>Plano</TableHead>
            <TableHead className="text-right">Criada em</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {arenas.map((arena) => (
            <TableRow key={arena.id} className="relative">
              <TableCell className="max-w-72">
                {/* O link cobre a linha inteira, sem criar vários alvos de teclado. */}
                <Link
                  to={`/platform/${arena.id}`}
                  className="font-medium after:absolute after:inset-0"
                >
                  <span className="block truncate">{arena.name}</span>
                </Link>
                <span className="block truncate text-muted-foreground text-xs">
                  {arenaHost(arena.slug)}
                </span>
              </TableCell>
              <TableCell>
                <ArenaStatus status={arena.status} hasOwner={arena.has_owner} />
              </TableCell>
              <TableCell>{arena.plan_name ?? "Sem plano"}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatDate(arena.created_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ArenaList({ arenas }: { arenas: Arena[] }) {
  return (
    <ul className="sm:hidden">
      {arenas.map((arena) => (
        <li key={arena.id} className="border-rule border-b">
          <Link to={`/platform/${arena.id}`} className="flex flex-col gap-1 py-3 text-sm">
            <span className="flex items-center justify-between gap-3">
              <span className="truncate font-medium">{arena.name}</span>
              <ArenaStatus status={arena.status} hasOwner={arena.has_owner} />
            </span>
            <span className="truncate text-[13px] text-muted-foreground">
              {arenaHost(arena.slug)}, {arena.plan_name ?? "sem plano"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function NoResults({
  search,
  filtered,
  onClear,
}: {
  search: string;
  filtered: boolean;
  onClear: () => void;
}) {
  if (!search && !filtered) {
    return (
      <Message
        title="Nenhuma arena ainda"
        action={
          <Button asChild>
            <Link to="/platform/nova">Criar a primeira arena</Link>
          </Button>
        }
      >
        Ao criar uma arena, o endereço dela já funciona e o proprietário recebe o convite por
        e-mail.
      </Message>
    );
  }
  return (
    <Message
      title={search ? `Nada encontrado para "${search}"` : "Nenhuma arena nesta situação"}
      action={
        <Button variant="outline" onClick={onClear}>
          Ver todas
        </Button>
      }
    >
      {search
        ? "Busque por parte do nome ou do endereço."
        : "Escolha outra situação ou veja todas."}
    </Message>
  );
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <span className="sr-only">Carregando arenas</span>
      {[0, 1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-12 w-full" />
      ))}
    </div>
  );
}
