import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";
import { reservationChanged } from "./reservations";

export type Account = Schemas["AccountOutput"];
export type Entry = Schemas["PaymentOutput"];
export type Method = Entry["method"];
export type Due = Schemas["DueTotalOutput"]["due"];
export type Period = { from: string; to: string };

// Dentro das reservas: cancelar ou reagendar um jogo muda também o que falta receber.
const root = (tenantId: string) => ["tenant", tenantId, "reservations", "payments"];
const at = (tenantId: string) => ({ tenant_id: tenantId });

/** O que foi pago e devolvido por uma reserva, e o que falta. */
export const accountQuery = (tenantId: string, reservationId: string) =>
  queryOptions({
    queryKey: [...root(tenantId), "account", reservationId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/reservations/{reservation_id}/payments", {
          params: { path: { tenant_id: tenantId, reservation_id: reservationId } },
          signal,
        }),
      ),
    staleTime: 0,
  });

export const cashTotalsQuery = (tenantId: string, period: Period) =>
  queryOptions({
    queryKey: [...root(tenantId), "totals", period],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/payments/totals", {
          params: { path: at(tenantId), query: period },
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
  });

export const cashQuery = (tenantId: string, period: Period) =>
  infiniteQueryOptions({
    queryKey: [...root(tenantId), "entries", period],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/payments", {
          params: {
            path: at(tenantId),
            query: { ...period, ...(pageParam && { cursor: pageParam }) },
          },
          signal,
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor,
    placeholderData: keepPreviousData,
  });

export const pendingTotalsQuery = (tenantId: string) =>
  queryOptions({
    queryKey: [...root(tenantId), "pending-totals"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/payments/pending/totals", {
          params: { path: at(tenantId) },
          signal,
        }),
      ),
  });

export const pendingQuery = (tenantId: string, due: Due) =>
  infiniteQueryOptions({
    queryKey: [...root(tenantId), "pending", due],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/payments/pending", {
          params: {
            path: at(tenantId),
            query: { due, ...(pageParam && { cursor: pageParam }) },
          },
          signal,
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor,
  });

/** Toda mudança devolve a conta atual, que já entra na tela enquanto as listas se atualizam. */
export async function accountChanged(tenantId: string, saved: Account) {
  queryClient.setQueryData(accountQuery(tenantId, saved.reservation_id).queryKey, saved);
  await reservationChanged(tenantId);
}
