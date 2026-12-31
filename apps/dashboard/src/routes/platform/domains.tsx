import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Link, useSearchParams } from "react-router";
import { type DomainFilter, domainsQuery } from "@/api/console";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { AddressRow } from "./addresses";
import { ClearFilters, FilterTabs, ListSkeleton, MoreButton, SearchBox } from "./filters";

const filters: { value: string; label: string; filter: DomainFilter; none: string }[] = [
  { value: "", label: "Todos", filter: {}, none: "Nenhum endereço ainda" },
  {
    value: "proprios",
    label: "Domínios próprios",
    filter: { kind: "custom" },
    none: "Nenhuma arena usa domínio próprio ainda",
  },
  {
    value: "desativados",
    label: "Desativados",
    filter: { status: "disabled" },
    none: "Nenhum endereço desativado",
  },
];

export function DomainsPage() {
  useTitle("Domínios");
  const [params] = useSearchParams();
  const search = params.get("busca") ?? "";
  const chosen = filters.find((item) => item.value === params.get("situacao")) ?? filters[0];
  const list = useInfiniteQuery({
    ...domainsQuery(search, chosen?.filter ?? {}),
    placeholderData: keepPreviousData,
  });
  const domains = list.data?.pages.flatMap((page) => page.items);
  return (
    <Page title="Domínios" summary="Todos os endereços que levam à página de uma arena.">
      <div className="flex flex-col gap-4">
        <FilterTabs label="Filtrar endereços" items={filters} />
        <SearchBox label="Buscar endereço" placeholder="Buscar por endereço ou arena" />
        {list.error && !domains ? (
          <LoadError error={list.error} onRetry={() => list.refetch()} />
        ) : !domains ? (
          <ListSkeleton label="Carregando endereços" />
        ) : domains.length === 0 ? (
          <Message
            title={search ? `Nada encontrado para "${search}"` : (chosen?.none ?? "")}
            action={(search || chosen?.value) && <ClearFilters />}
          >
            {search
              ? "Busque por parte do endereço ou do nome da arena."
              : "O endereço na plataforma nasce junto com cada arena."}
          </Message>
        ) : (
          <div className={cn("flex flex-col gap-4", list.isPlaceholderData && "opacity-60")}>
            <ul className="border-rule border-b">
              {domains.map((domain) => (
                <AddressRow
                  key={domain.id}
                  domain={domain}
                  details={
                    <Link
                      to={`/platform/${domain.tenant_id}`}
                      className="w-fit max-w-full truncate rounded-sm text-[13px] text-muted-foreground underline-offset-4 hover:underline max-sm:py-1.5"
                    >
                      {domain.tenant_name}
                    </Link>
                  }
                />
              ))}
            </ul>
            <MoreButton list={list} />
          </div>
        )}
      </div>
    </Page>
  );
}
