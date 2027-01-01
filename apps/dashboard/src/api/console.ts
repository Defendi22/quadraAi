import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

export type ArenaDetail = Schemas["TenantDetail"];
export type Plan = Schemas["PlanOutput"];
export type PlanModule = Schemas["PlanModuleOutput"];
export type Contract = Schemas["SubscriptionDetail"];
export type ContractItem = Schemas["SubscriptionItem"];
export type Entitlements = Schemas["EntitlementsOutput"];
export type Domain = Schemas["DomainOutput"];
export type DomainItem = Schemas["DomainItem"];
export type ContractGroup = "current" | "overdue" | "trialing";
export type DomainFilter = { kind?: "custom"; status?: "disabled" };

export const plansQuery = queryOptions({
  queryKey: ["platform", "plans"],
  queryFn: ({ signal }) => call(api.GET("/api/platform/plans", { signal })),
});

/** O catálogo de módulos só muda com uma versão nova do sistema. */
export const planModulesQuery = queryOptions({
  queryKey: ["platform", "modules"],
  queryFn: ({ signal }) => call(api.GET("/api/platform/modules", { signal })),
  staleTime: Number.POSITIVE_INFINITY,
});

export const metricsQuery = queryOptions({
  queryKey: ["platform", "contracts", "metrics"],
  queryFn: ({ signal }) => call(api.GET("/api/platform/metrics", { signal })),
});

/** Jogos que já aconteceram, somando todas as arenas. */
export const playedQuery = (days: number) =>
  queryOptions({
    queryKey: ["platform", "played", days],
    queryFn: ({ signal }) =>
      call(api.GET("/api/platform/metrics/reservations", { params: { query: { days } }, signal })),
    placeholderData: keepPreviousData,
  });

export const contractsQuery = (situation: ContractGroup | undefined) =>
  infiniteQueryOptions({
    queryKey: ["platform", "contracts", "list", { situation }],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/platform/subscriptions", {
          params: { query: { situation, offset: pageParam, limit: 50 } },
          signal,
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (page) => page.next_offset ?? undefined,
  });

export const domainsQuery = (search: string, filter: DomainFilter) =>
  infiniteQueryOptions({
    queryKey: ["platform", "domains", { search, ...filter }],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/platform/domains", {
          params: {
            query: { search: search || undefined, ...filter, cursor: pageParam, limit: 50 },
          },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });

export const arenaQuery = (id: string) =>
  queryOptions({
    queryKey: ["platform", "arenas", "detail", id],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/platform/tenants/{tenant_id}", {
          params: { path: { tenant_id: id } },
          signal,
        }),
      ),
  });

export const entitlementsQuery = (id: string) =>
  queryOptions({
    queryKey: ["platform", "arenas", "detail", id, "entitlements"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/platform/tenants/{tenant_id}/entitlements", {
          params: { path: { tenant_id: id } },
          signal,
        }),
      ),
  });

/** Guarda o detalhe devolvido pela ação. As listas do console podem ter mudado junto. */
export function storeArena(arena: ArenaDetail) {
  const { queryKey } = arenaQuery(arena.id);
  queryClient.setQueryData(queryKey, arena);
  return queryClient.invalidateQueries({
    queryKey: ["platform"],
    predicate: (query) =>
      query.queryKey[1] !== "modules" && query.queryKey.join() !== queryKey.join(),
  });
}

/** Um plano mudou: a lista, os contratos e os direitos de cada arena dependem dele. */
export function storePlan(plan: Plan) {
  queryClient.setQueryData(plansQuery.queryKey, (plans) =>
    plans?.some((item) => item.id === plan.id)
      ? plans.map((item) => (item.id === plan.id ? plan : item))
      : [...(plans ?? []), plan],
  );
  return queryClient.invalidateQueries({
    queryKey: ["platform"],
    predicate: (query) => query.queryKey[1] !== "modules",
  });
}
