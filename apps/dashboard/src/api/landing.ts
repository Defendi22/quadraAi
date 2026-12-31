import { queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

export type LandingSection = Schemas["SectionOutput"];
export type SectionType = LandingSection["type"];
export type Sections = Schemas["SectionsOutput"];
export type Branding = Schemas["BrandingOutput"];
export type BrandingDraft = Schemas["BrandingFields"];
export type Seo = Schemas["SeoOutput"];
export type Preview = Schemas["PreviewOutput"];
/** O que está sendo editado e ainda não foi salvo. */
export type Draft = Schemas["PreviewInput"];

const at = (tenantId: string) => ({ path: { tenant_id: tenantId } });

export const sectionsQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "landing", "sections"],
    queryFn: ({ signal }) =>
      call(
        api.GET("/api/v1/tenants/{tenant_id}/landing/sections", { params: at(tenantId), signal }),
      ),
  });

export const brandingQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "landing", "branding"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/branding", { params: at(tenantId), signal })),
  });

export const seoQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "landing", "seo"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/landing/seo", { params: at(tenantId), signal })),
    // Divide a versão com os dados da arena, que mudam em outra tela.
    staleTime: 0,
  });

/** A página montada pela API, com o rascunho. Depende de quadras, preços e do resto da arena. */
export const previewQuery = (tenantId: string, draft: Draft) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "landing", "preview", draft],
    queryFn: ({ signal }) =>
      call(
        api.POST("/api/v1/tenants/{tenant_id}/landing/preview", {
          params: at(tenantId),
          body: draft,
          signal,
        }),
      ),
    staleTime: 0,
    gcTime: 60_000,
  });

export const refreshPreview = (tenantId: string) =>
  queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, "landing", "preview"] });

/** Troca uma seção na lista já carregada. */
export function putSection(tenantId: string, saved: LandingSection) {
  queryClient.setQueryData(sectionsQuery(tenantId).queryKey, (current) =>
    current
      ? { ...current, items: current.items.map((item) => (item.id === saved.id ? saved : item)) }
      : current,
  );
  return refreshPreview(tenantId);
}
