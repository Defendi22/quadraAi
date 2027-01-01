import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

/** Dados de uma arena. Toda chave começa pelo ID dela, como em `tenantContextQuery`. */
export type Court = Schemas["CourtOutput"];
export type Modality = Schemas["ModalityOutput"];
export type Facility = Schemas["FacilityOutput"];
export type Service = Schemas["ServiceOutput"];
export type CatalogItem = Schemas["CatalogItemOutput"];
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

export const modalityImpactQuery = (tenantId: string, modalityId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "modalities", modalityId, "impact"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/modalities/{modality_id}/impact", {
          params: { path: { tenant_id: tenantId, modality_id: modalityId } },
          signal,
        }),
      ),
    staleTime: 0,
  });

export const facilitiesQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "facilities"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/facilities", { params: at(tenantId), signal })),
  });

export const facilityCatalogQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "facility-catalog"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/facilities/catalog", { params: at(tenantId), signal }),
      ),
    staleTime: 60 * 60_000,
  });

export const servicesQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "services"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/services", { params: at(tenantId), signal })),
  });

/** O que há no catálogo e a arena ainda não tem, mesmo que ela tenha trocado o nome. */
export function missingFrom(
  catalog: CatalogItem[],
  current: { catalog_id: string | null; name: string }[],
) {
  const ids = new Set(current.map((item) => item.catalog_id));
  const names = new Set(current.map((item) => item.name.toLowerCase()));
  return catalog.filter((item) => !ids.has(item.id) && !names.has(item.name.toLowerCase()));
}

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

/** Uma modalidade muda também o que vale no preço de cada horário. */
export const refreshModalities = (tenantId: string) =>
  Promise.all(
    ["modalities", "prices"].map((name) =>
      queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, name] }),
    ),
  );

export const refreshFacilities = (tenantId: string) =>
  queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, "facilities"] });

export const refreshServices = (tenantId: string) =>
  queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, "services"] });
