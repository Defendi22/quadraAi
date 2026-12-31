import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { FormAlert, SubmitButton } from "@/components/form";

/** Filtro que mora no endereço, em `situacao`. O valor vazio é "todos". */
export function FilterTabs({
  label,
  items,
}: {
  label: string;
  items: { value: string; label: string; count?: number }[];
}) {
  const [params] = useSearchParams();
  const wanted = params.get("situacao") ?? "";
  const current = items.some((item) => item.value === wanted) ? wanted : "";
  return (
    <nav aria-label={label} className="flex gap-5 overflow-x-auto border-b">
      {items.map((item) => {
        const active = item.value === current;
        const next = new URLSearchParams(params);
        if (item.value) next.set("situacao", item.value);
        else next.delete("situacao");
        return (
          <Link
            key={item.value}
            to={{ search: next.toString() }}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-2 text-sm max-sm:h-11",
              active
                ? "border-court font-medium"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
            {item.count !== undefined && (
              <span className="text-muted-foreground tabular-nums">{item.count}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

/** Busca que mora no endereço, em `busca`. Espera a pessoa parar de digitar. */
export function SearchBox({ label, placeholder }: { label: string; placeholder: string }) {
  const [params, setParams] = useSearchParams();
  const value = params.get("busca") ?? "";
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
    const timer = setTimeout(
      () =>
        setParams(
          (current) => {
            if (term) current.set("busca", term);
            else current.delete("busca");
            return current;
          },
          { replace: true },
        ),
      250,
    );
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <Input
      type="search"
      aria-label={label}
      placeholder={placeholder}
      className="sm:max-w-xs"
      maxLength={80}
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

export function MoreButton({
  list,
}: {
  list: {
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    isFetchNextPageError: boolean;
    fetchNextPage: () => unknown;
  };
}) {
  if (!list.hasNextPage) return null;
  return (
    <div className="flex flex-col items-center gap-3">
      <FormAlert>{list.isFetchNextPageError && "Não foi possível carregar mais."}</FormAlert>
      <SubmitButton
        type="button"
        variant="outline"
        pending={list.isFetchingNextPage}
        onClick={() => list.fetchNextPage()}
      >
        Carregar mais
      </SubmitButton>
    </div>
  );
}

export const ClearFilters = () => {
  const [, setParams] = useSearchParams();
  return (
    <Button variant="outline" onClick={() => setParams({})}>
      Ver todos
    </Button>
  );
};

export function ListSkeleton({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <span className="sr-only">{label}</span>
      {[0, 1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-12 w-full" />
      ))}
    </div>
  );
}
