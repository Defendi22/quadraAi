import { Switch } from "@quadraai/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api, call } from "@/api/client";
import { type LandingSection, putSection, refreshPreview, sectionsQuery } from "@/api/landing";
import { asProblem } from "@/api/problem";
import { FormAlert } from "@/components/form";
import { ItemRow, ItemsLoading } from "@/components/items";
import { useOrder } from "@/components/order";
import { LoadError } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { sectionInfo } from "./info";
import { usePageEditor } from "./layout";

export function SectionsPage() {
  useTitle("Página pública");
  const { tenant } = usePageEditor();
  const sections = useQuery(sectionsQuery(tenant.id));
  if (sections.data) return <SectionList sections={sections.data.items} />;
  if (sections.error) {
    return <LoadError error={sections.error} onRetry={() => sections.refetch()} />;
  }
  return <ItemsLoading label="Carregando as seções" />;
}

function SectionList({ sections }: { sections: LandingSection[] }) {
  const { tenant, base, readOnly, preview } = usePageEditor();
  const navigate = useNavigate();
  const client = useQueryClient();
  const params = { path: { tenant_id: tenant.id } };
  const { queryKey } = sectionsQuery(tenant.id);

  const order = useOrder(
    sections.map((section) => ({ ...section, name: sectionInfo[section.type].label })),
    queryKey,
    async (ids) => {
      const items = await call(
        api.PUT("/api/v1/tenants/{tenant_id}/landing/sections/order", { params, body: { ids } }),
      );
      refreshPreview(tenant.id);
      const current = client.getQueryData(queryKey);
      return current && { ...current, items };
    },
  );
  const toggle = useMutation({
    mutationFn: ({ id, version, enabled }: LandingSection) =>
      call(
        api.PATCH("/api/v1/tenants/{tenant_id}/landing/sections/{section_id}", {
          params: { path: { tenant_id: tenant.id, section_id: id } },
          body: { version, enabled: !enabled },
        }),
      ),
    onSuccess: (saved) => putSection(tenant.id, saved),
    onError: () => client.invalidateQueries({ queryKey }),
  });

  return (
    <div className="flex flex-col gap-4 pb-6">
      <p className="text-muted-foreground text-sm">
        Abra uma seção para editar. O que você liga, desliga ou muda de lugar vale na hora.
      </p>
      <FormAlert>{(toggle.error && asProblem(toggle.error).detail) || order.error}</FormAlert>
      <ul className="flex flex-col border-rule border-b">
        {sections.map((section, index) => {
          const info = sectionInfo[section.type];
          const reason = preview?.hidden.find((item) => item.id === section.id)?.reason;
          const empty = section.enabled && reason === "empty";
          return (
            <ItemRow
              key={section.id}
              name={info.label}
              onOpen={() => navigate(`${base}/pagina/secao/${info.slug}`)}
              details={
                !section.enabled ? (
                  "Desligada"
                ) : empty ? (
                  <span className="text-warning-ink">{info.missing}</span>
                ) : (
                  "Na página"
                )
              }
              menu={
                !readOnly && (
                  <span className="z-1 flex items-center gap-1">
                    <Switch
                      aria-label={`Mostrar ${info.label}`}
                      checked={section.enabled}
                      disabled={toggle.isPending}
                      onCheckedChange={() => toggle.mutate(section)}
                    />
                    {order.menu({ ...section, name: info.label }, index)}
                  </span>
                )
              }
            />
          );
        })}
      </ul>
    </div>
  );
}
