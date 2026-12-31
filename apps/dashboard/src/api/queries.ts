import { infiniteQueryOptions, QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { api, call, Problem } from "./client";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (failures, error) =>
        failures < 2 && !(error instanceof Problem && error.status >= 400 && error.status < 500),
    },
  },
});

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: ({ signal }) => call(api.GET("/api/v1/me", { signal })),
  staleTime: 5 * 60_000,
});

export const useMe = () => useQuery(meQuery);

/** Toda chave de dados de arena começa pelo ID dela: trocar de arena nunca mostra dados da outra. */
export const tenantContextQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "context"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/context", {
          params: { path: { tenant_id: tenantId } },
          signal,
        }),
      ),
  });

export type TenantStatus = "active" | "suspended" | "cancelled";

export const arenasQuery = (search: string, status: TenantStatus | undefined) =>
  infiniteQueryOptions({
    queryKey: ["platform", "arenas", "list", { search, status }],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/platform/tenants", {
          params: {
            query: { search: search || undefined, status, cursor: pageParam, limit: 50 },
          },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });

export const arenaCountsQuery = queryOptions({
  queryKey: ["platform", "arenas", "counts"],
  queryFn: ({ signal }) => call(api.GET("/api/platform/tenants/counts", { signal })),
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

export const plansQuery = queryOptions({
  queryKey: ["platform", "plans"],
  queryFn: ({ signal }) => call(api.GET("/api/platform/plans", { signal })),
  staleTime: 60 * 60_000,
});
