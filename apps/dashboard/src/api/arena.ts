import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

/** Dados de uma arena. Toda chave começa pelo ID dela, como em `tenantContextQuery`. */
export type Court = Schemas["CourtOutput"];
export type Modality = Schemas["ModalityOutput"];
export type PricingRule = Schemas["PricingRuleOutput"];
export type PriceDay = Schemas["PriceDayOutput"];
export type Media = Schemas["MediaOutput"];

const at = (tenantId: string) => ({ path: { tenant_id: tenantId } });

export const courtsQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "courts"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/courts", { params: at(tenantId), signal })),
  });

export const modalitiesQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "modalities"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/modalities", { params: at(tenantId), signal })),
  });

export const modalityCatalogQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "modality-catalog"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/modalities/catalog", { params: at(tenantId), signal }),
      ),
    staleTime: 60 * 60_000,
  });

export const mediaQuery = (tenantId: string, mediaId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "media", mediaId],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/media/{media_id}", {
          params: { path: { tenant_id: tenantId, media_id: mediaId } },
          signal,
        }),
      ),
    staleTime: 60 * 60_000,
  });

export const pricingRulesQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "prices", "rules"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/pricing-rules", { params: at(tenantId), signal })),
  });

export type PriceTarget = { courtId: string; modalityId: string | undefined };

export const priceWeekQuery = (tenantId: string, target: PriceTarget, start: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "prices", "week", target, start],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/pricing-rules/week", {
          params: {
            ...at(tenantId),
            query: { court_id: target.courtId, modality_id: target.modalityId, start },
          },
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
  });

export const simulationQuery = (tenantId: string, body: Schemas["SimulatePriceInput"]) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "prices", "simulation", body],
    queryFn: ({ signal }) =>
      call(
        api.POST("/api/v1/tenants/{tenant_id}/pricing-rules/simulate", {
          params: at(tenantId),
          body,
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
  });

/** Uma quadra muda também o uso do plano e os preços calculados. */
export const refreshCourts = (tenantId: string) =>
  Promise.all(
    ["courts", "context", "prices"].map((name) =>
      queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, name] }),
    ),
  );

export const refreshPrices = (tenantId: string) =>
  queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, "prices"] });
