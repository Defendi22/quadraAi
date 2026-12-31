import { Button } from "@quadraai/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@quadraai/ui/components/dropdown-menu";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Spinner } from "@quadraai/ui/components/spinner";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type Modality, missingFrom, modalitiesQuery, modalityCatalogQuery } from "@/api/arena";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { FormAlert } from "@/components/form";
import type { Arena } from "../../tenant";

/** Marca as modalidades da quadra e permite trazer outra do catálogo sem sair do cadastro. */
export function Modalities({
  arena,
  value,
  onChange,
}: {
  arena: Arena;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const tenantId = arena.tenant.id;
  const modalities = useQuery(modalitiesQuery(tenantId));
  if (modalities.error && !modalities.data) {
    return <FormAlert>{asProblem(modalities.error).detail}</FormAlert>;
  }
  if (!modalities.data) return <Skeleton className="h-9 w-64" />;
  // Uma modalidade desativada só aparece se a quadra ainda a usa.
  const options = modalities.data.filter((item) => item.is_active || value.includes(item.id));
  return (
    <div className="flex flex-col items-start gap-3">
      {options.length > 0 ? (
        <ToggleGroup
          type="multiple"
          variant="outline"
          spacing={1}
          className="flex-wrap gap-2"
          aria-label="Modalidades da quadra"
          value={value}
          onValueChange={onChange}
        >
          {options.map((item) => (
            <ToggleGroupItem key={item.id} value={item.id}>
              {item.name}
              {!item.is_active && " (desativada)"}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : (
        <p className="text-muted-foreground text-sm">A arena ainda não tem modalidades.</p>
      )}
      {arena.can("catalog.manage") && (
        <AddFromCatalog
          tenantId={tenantId}
          current={modalities.data}
          onAdded={(modality) => onChange([...value, modality.id])}
        />
      )}
    </div>
  );
}

function AddFromCatalog({
  tenantId,
  current,
  onAdded,
}: {
  tenantId: string;
  current: Modality[];
  onAdded: (modality: Modality) => void;
}) {
  const catalog = useQuery(modalityCatalogQuery(tenantId));
  const add = useMutation({
    mutationFn: (catalog_id: string) =>
      call(
        api.POST("/api/v1/tenants/{tenant_id}/modalities", {
          params: { path: { tenant_id: tenantId } },
          body: { catalog_id },
        }),
      ),
    onSuccess: (modality) => {
      queryClient.setQueryData(modalitiesQuery(tenantId).queryKey, (list = []) => [
        ...list,
        modality,
      ]);
      onAdded(modality);
    },
    // Outra pessoa pode ter trazido a mesma. A lista atual mostra a dela.
    onError: () => queryClient.invalidateQueries(modalitiesQuery(tenantId)),
  });
  const missing = missingFrom(catalog.data ?? [], current);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            disabled={add.isPending || missing.length === 0}
            className="border-dashed"
          >
            {add.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <PlusIcon data-icon="inline-start" />
            )}
            Trazer do catálogo
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-72 w-56">
          <DropdownMenuGroup>
            {missing.map((item) => (
              <DropdownMenuItem
                key={item.id}
                className="max-sm:h-11"
                onSelect={() => add.mutate(item.id)}
              >
                {item.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <FormAlert>{add.error && asProblem(add.error).detail}</FormAlert>
    </>
  );
}
