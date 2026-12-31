import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

export type ArenaSettings = Schemas["SettingsOutput"];
export type Hours = Schemas["OperatingHoursOutput"];
export type SpecialDate = Schemas["SpecialDateOutput"];
export type BookingRules = Schemas["BookingRulesOutput"];
export type PaymentPolicy = Schemas["PaymentSettingsOutput"];
export type ArenaModule = Schemas["ModuleOutput"];
export type ArenaDomains = Schemas["ArenaDomainsOutput"];
export type ArenaDomain = Schemas["ArenaDomainOutput"];
export type DomainRecord = Schemas["DomainRecordOutput"];
export type HistoryPage = Schemas["AuditLogPage"];
export type PaymentMethods = Schemas["PaymentMethodsOutput"];

const at = (tenantId: string) => ({ path: { tenant_id: tenantId } });

export const settingsQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "settings"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/settings", { params: at(tenantId), signal })),
  });

export const hoursQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "hours", "week"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/operating-hours", { params: at(tenantId), signal }),
      ),
  });

export const specialDatesQuery = (tenantId: string, year: number) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "hours", "dates", year],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/special-dates", {
          params: { ...at(tenantId), query: { year } },
          signal,
        }),
      ),
  });

export const holidaysQuery = (tenantId: string, year: number) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "holidays", year],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/special-dates/holidays", {
          params: { ...at(tenantId), query: { year } },
          signal,
        }),
      ),
    staleTime: Number.POSITIVE_INFINITY,
  });

export const bookingRulesQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "booking-rules"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/booking-rules", { params: at(tenantId), signal })),
  });

export const paymentPolicyQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "payments", "policy"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/payment-settings", { params: at(tenantId), signal }),
      ),
  });

export const paymentMethodsQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "payments", "methods"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/payment-methods", { params: at(tenantId), signal }),
      ),
  });

export const modulesQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "modules"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/modules", { params: at(tenantId), signal })),
  });

const settled = new Set(["active", "failed", "disabled"]);

/** O DNS é conferido pelo servidor. A tela acompanha enquanto há algo em andamento. */
export const domainsQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "domains"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/domains", { params: at(tenantId), signal })),
    staleTime: 0,
    refetchInterval: ({ state }) => {
      const items = state.data?.items ?? [];
      if (items.some((item) => item.checking)) return 2_000;
      return items.some((item) => !settled.has(item.status)) && 30_000;
    },
  });

/** Toda alteração de domínio responde a lista inteira, já atualizada. */
export async function storeDomains(tenantId: string, answer: Promise<ArenaDomains>) {
  queryClient.setQueryData(domainsQuery(tenantId).queryKey, await answer);
  // O endereço oficial aparece em outras telas.
  await refresh(tenantId, ["context"]);
}

export const historyQuery = (tenantId: string) =>
  infiniteQueryOptions({
    queryKey: ["tenant", tenantId, "history"],
    queryFn: ({ signal, pageParam }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/audit-logs", {
          params: { ...at(tenantId), query: pageParam ? { cursor: pageParam } : {} },
          signal,
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor,
    // Quem abre o histórico quer ver o que acabou de acontecer.
    staleTime: 0,
  });

export type SetupStep = Schemas["SetupStepOutput"];

/** Checklist inicial. Quase toda tela muda um passo, então é lido de novo ao abrir. */
export const setupQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "setup"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/setup", { params: at(tenantId), signal })),
    staleTime: 0,
  });

const refresh = (tenantId: string, names: string[]) =>
  Promise.all(
    names.map((name) => queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, name] })),
  );

/** O nome da arena aparece no menu, e o fuso muda o que é "hoje". */
export const refreshSettings = (tenantId: string) =>
  Promise.all([
    refresh(tenantId, ["settings", "context"]),
    queryClient.invalidateQueries({ queryKey: ["me"] }),
  ]);
/**
 * Um módulo muda o menu, o que a equipe pode fazer e o que a página mostra. O interruptor responde
 * antes da API, então a pessoa pode já ter aberto uma dessas telas com o estado antigo.
 */
export const refreshModules = (tenantId: string) =>
  refresh(tenantId, ["modules", "context", "domains", "setup", "landing"]);
/** O mapa de preços só mostra o que está aberto. */
export const refreshHours = (tenantId: string) => refresh(tenantId, ["hours", "prices"]);
export const refreshBookingRules = (tenantId: string) => refresh(tenantId, ["booking-rules"]);
export const refreshPayments = (tenantId: string) => refresh(tenantId, ["payments"]);
