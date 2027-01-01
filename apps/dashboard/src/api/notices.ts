import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

export type Notice = Schemas["NotificationOutput"];
export type NoticeSettings = Schemas["NotificationSettingsOutput"];
export type NoticeOption = NoticeSettings["options"][number];
export type Messages = Schemas["MessagesOutput"];
export type NoticeEvent = Notice["event"];

const at = (tenantId: string) => ({ path: { tenant_id: tenantId } });

/** Quantos avisos novos a pessoa tem. Fica no topo de todas as telas. */
export const unreadQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "notices", "unread"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/notifications/unread", {
          params: at(tenantId),
          signal,
        }),
      ),
    refetchInterval: 60_000,
  });

export const noticesQuery = (tenantId: string) =>
  infiniteQueryOptions({
    queryKey: ["tenant", tenantId, "notices", "list"],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/notifications", {
          params: { ...at(tenantId), query: pageParam ? { cursor: pageParam } : {} },
          signal,
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor,
    // Cada abertura é lida do zero. Com a lista aberta nada muda, para os novos seguirem marcados.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });

export async function markRead(tenantId: string, until: string) {
  const answer = await call(
    api.POST("/api/v1/tenants/{tenant_id}/notifications/read", {
      params: at(tenantId),
      body: { until },
    }),
  );
  queryClient.setQueryData(unreadQuery(tenantId).queryKey, answer);
}

export const noticeSettingsQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "notices", "settings"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/notification-settings", {
          params: at(tenantId),
          signal,
        }),
      ),
    // O plano, o módulo e o e-mail da arena mudam em outras telas.
    staleTime: 0,
  });

/** O worker envia alguns segundos depois. */
const whileSending = ({ state }: { state: { data?: Messages } }) =>
  state.data?.items.some((item) => item.status === "queued" || item.status === "retrying")
    ? 3_000
    : 30_000;

/** Os e-mails para o cliente de uma reserva, e quais ainda sairiam. Muda junto com ela. */
export const messagesQuery = (tenantId: string, reservationId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "reservations", "messages", reservationId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/reservations/{reservation_id}/messages", {
          params: { path: { tenant_id: tenantId, reservation_id: reservationId } },
          signal,
        }),
      ),
    staleTime: 0,
    refetchInterval: whileSending,
  });

export const recurringMessagesQuery = (tenantId: string, recurringId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "recurring", "messages", recurringId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/recurring/{recurring_id}/messages", {
          params: { path: { tenant_id: tenantId, recurring_id: recurringId } },
          signal,
        }),
      ),
    staleTime: 0,
  });
