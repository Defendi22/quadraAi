import { queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";
import { reservationChanged } from "./reservations";

export type Recurring = Schemas["RecurringOutput"];
export type RecurringDetail = Schemas["RecurringDetail"];

const root = (tenantId: string) => ["tenant", tenantId, "recurring"];

export const recurringListQuery = (tenantId: string) =>
  queryOptions({
    queryKey: [...root(tenantId), "list"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/recurring", {
          params: { path: { tenant_id: tenantId } },
          signal,
        }),
      ),
  });

export const recurringQuery = (tenantId: string, recurringId: string) =>
  queryOptions({
    queryKey: [...root(tenantId), "one", recurringId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/recurring/{recurring_id}", {
          params: { path: { tenant_id: tenantId, recurring_id: recurringId } },
          signal,
        }),
      ),
    staleTime: 0,
  });

/** As datas das primeiras semanas. Quem reserva nesse meio tempo muda a resposta. */
export const recurringPreviewQuery = (tenantId: string, body: Schemas["RecurringSlot"]) =>
  queryOptions({
    queryKey: [...root(tenantId), "preview", body],
    queryFn: ({ signal }) =>
      call(
        api.POST("/api/v1/tenants/{tenant_id}/recurring/preview", {
          params: { path: { tenant_id: tenantId } },
          body,
          signal,
        }),
      ),
    staleTime: 0,
  });

/** Os jogos são reservas comuns, então a agenda também muda. */
export async function recurringChanged(tenantId: string, saved?: RecurringDetail) {
  if (saved) queryClient.setQueryData(recurringQuery(tenantId, saved.id).queryKey, saved);
  await reservationChanged(tenantId);
}
