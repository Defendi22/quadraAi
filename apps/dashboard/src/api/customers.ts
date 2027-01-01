import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

export type Customer = Schemas["CustomerOutput"];
export type CustomerSummary = Schemas["CustomerSummary"];

export const customersQuery = (tenantId: string, search: string, blocked: boolean) =>
  infiniteQueryOptions({
    queryKey: ["tenant", tenantId, "customers", "list", search, blocked],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/customers", {
          params: {
            path: { tenant_id: tenantId },
            query: {
              ...(search && { search }),
              ...(blocked && { blocked }),
              ...(pageParam && { cursor: pageParam }),
            },
          },
          signal,
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor,
    // A lista anterior fica na tela enquanto a pessoa digita.
    placeholderData: keepPreviousData,
  });

export const customerQuery = (tenantId: string, customerId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "customers", "one", customerId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/customers/{customer_id}", {
          params: { path: { tenant_id: tenantId, customer_id: customerId } },
          signal,
        }),
      ),
  });

/** Mostra já a resposta da API e busca as listas de novo. */
export function customerChanged(tenantId: string, customer: Customer) {
  queryClient.setQueryData(customerQuery(tenantId, customer.id).queryKey, customer);
  return queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, "customers", "list"] });
}
