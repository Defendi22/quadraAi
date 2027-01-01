import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { Navigate, Outlet, useLocation, useSearchParams } from "react-router";
import { type Court, courtsQuery } from "@/api/arena";
import { FormField } from "@/components/form";
import { Page } from "@/components/shell";
import { Tabs } from "@/components/tabs";
import { type Arena, Denied, useArena } from "../../tenant";

type Tab = { path: string; label: string; permission: string };
const tabs: Tab[] = [
  { path: "", label: "Dados", permission: "settings.manage" },
  { path: "/horarios", label: "Horários", permission: "settings.manage" },
  { path: "/reservas", label: "Reservas", permission: "settings.manage" },
  { path: "/pagamentos", label: "Pagamentos", permission: "settings.manage" },
  { path: "/avisos", label: "Avisos", permission: "settings.manage" },
  { path: "/dominio", label: "Domínio", permission: "domains.manage" },
  { path: "/modulos", label: "Módulos", permission: "modules.manage" },
  { path: "/historico", label: "Histórico", permission: "audit.read" },
];

/** Cada aba tem a sua permissão. Quem chega sem a de "Dados" abre na primeira que pode ver. */
export function SettingsLayout() {
  const arena = useArena();
  const base = `${arena.base}/configuracoes`;
  const { pathname } = useLocation();
  const allowed = tabs.filter((tab) => arena.can(tab.permission));
  const first = allowed[0];
  const current = pathname.replace(/\/$/, "").slice(base.length);
  if (!first) return <Denied arena={arena} />;
  if (current === "" && first.path) return <Navigate to={base + first.path} replace />;
  return (
    <Page title="Configurações">
      <Tabs label="Configurações" base={base} items={allowed} />
      {allowed.some((tab) => tab.path === current) ? (
        <Outlet context={arena} />
      ) : (
        <Denied arena={arena} />
      )}
    </Page>
  );
}

/** A quadra escolhida fica no endereço. Sem quadra, a tela trata da arena inteira. */
export function useCourtScope(arena: Arena) {
  const [params, setParams] = useSearchParams();
  // Quem cuida só das configurações pode não enxergar as quadras.
  const allowed = arena.can("courts.manage") || arena.can("schedule.read");
  const courts = useQuery({ ...courtsQuery(arena.tenant.id), enabled: allowed });
  const court = courts.data?.find((item) => item.id === params.get("quadra"));
  return {
    courts: courts.data ?? [],
    court,
    /** O endereço pede uma quadra que ainda não chegou. */
    waiting: allowed && courts.isPending && params.has("quadra"),
    choose: (id: string) => setParams(id ? { quadra: id } : {}, { replace: true }),
  };
}

export function CourtScope({
  label,
  courts,
  court,
  custom,
  onChoose,
}: {
  label: string;
  courts: Court[];
  court: Court | undefined;
  /** Quadras que já não seguem a arena. */
  custom: Set<string>;
  onChoose: (id: string) => void;
}) {
  if (courts.length === 0) return null;
  return (
    <div className="w-full max-w-72">
      <FormField label={label}>
        {(control) => (
          <NativeSelect
            {...control}
            value={court?.id ?? ""}
            onChange={(event) => onChoose(event.target.value)}
          >
            <NativeSelectOption value="">Toda a arena</NativeSelectOption>
            {courts.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.name}
                {custom.has(item.id) && " (próprio)"}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
    </div>
  );
}

export function SettingsLoading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only">Carregando as configurações</span>
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}
