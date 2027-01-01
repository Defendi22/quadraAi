import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

export type Reservation = Schemas["ReservationOutput"];
export type ReservationDetail = Schemas["ReservationDetail"];
export type Schedule = Schemas["ScheduleOutput"];
export type BlockedPeriod = Schemas["BlockOutput"];
export type Status = Reservation["status"];

const root = (tenantId: string) => ["tenant", tenantId, "reservations"];
const at = (tenantId: string) => ({ tenant_id: tenantId });

/** Tudo que ocupa as quadras entre dois dias. A agenda aberta se atualiza sozinha. */
export const scheduleQuery = (tenantId: string, from: string, to: string, courtId?: string) =>
  queryOptions({
    queryKey: [...root(tenantId), "schedule", from, to, courtId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/schedule", {
          params: { path: at(tenantId), query: { from, to, court_id: courtId } },
          signal,
        }),
      ),
    refetchInterval: 60_000,
  });

/** Quantas reservas cada dia tem e quanto do tempo à venda elas ocupam. */
export const occupancyQuery = (tenantId: string, from: string, to: string) =>
  queryOptions({
    queryKey: [...root(tenantId), "occupancy", from, to],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/occupancy", {
          params: { path: at(tenantId), query: { from, to } },
          signal,
        }),
      ),
    refetchInterval: 60_000,
  });

type Search = { date: string; modalityId: string; courtId: string; duration?: number };

export const availabilityQuery = (tenantId: string, search: Search) =>
  queryOptions({
    queryKey: [...root(tenantId), "availability", search],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/availability", {
          params: {
            path: at(tenantId),
            query: {
              date: search.date,
              modality_id: search.modalityId,
              court_id: search.courtId,
              duration: search.duration,
            },
          },
          signal,
        }),
      ),
    staleTime: 0,
    placeholderData: keepPreviousData,
  });

export const quoteQuery = (tenantId: string, body: Schemas["QuoteInput"]) =>
  queryOptions({
    queryKey: [...root(tenantId), "quote", body],
    queryFn: ({ signal }) =>
      call(
        api.POST("/api/v1/tenants/{tenant_id}/reservations/quote", {
          params: { path: at(tenantId) },
          body,
          signal,
        }),
      ),
    staleTime: 0,
  });

export const reservationQuery = (tenantId: string, reservationId: string) =>
  queryOptions({
    queryKey: [...root(tenantId), "one", reservationId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/reservations/{reservation_id}", {
          params: { path: { tenant_id: tenantId, reservation_id: reservationId } },
          signal,
        }),
      ),
    // O que dá para fazer com a reserva muda com o relógio.
    staleTime: 0,
  });

export type ReservationFilters = {
  status?: Status[];
  customer_id?: string;
  search?: string;
  from?: string;
  soonest?: boolean;
};

/** Os pedidos que esperam a equipe ou o pagamento, do jogo mais próximo ao mais distante. */
export const waitingFilters: ReservationFilters = {
  status: ["pending_approval", "awaiting_payment"],
  soonest: true,
};

export const reservationsQuery = (tenantId: string, filters: ReservationFilters) =>
  infiniteQueryOptions({
    queryKey: [...root(tenantId), "list", filters],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/reservations", {
          params: {
            path: at(tenantId),
            query: { ...filters, ...(pageParam && { cursor: pageParam }) },
          },
          signal,
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor,
    placeholderData: keepPreviousData,
  });

/** Uma mudança na agenda altera listas, horários livres e preços já consultados. */
export async function reservationChanged(tenantId: string, saved?: ReservationDetail) {
  if (saved) queryClient.setQueryData(reservationQuery(tenantId, saved.id).queryKey, saved);
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: root(tenantId) }),
    // Cancelar ou mover um jogo muda também o horário fixo de onde ele veio.
    queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, "recurring"] }),
  ]);
}
