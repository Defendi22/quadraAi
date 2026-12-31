import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { NavLink, Outlet, useSearchParams } from "react-router";
import { type Court, courtsQuery } from "@/api/arena";
import { FormField } from "@/components/form";
import { Page } from "@/components/shell";
import { type Arena, useArena } from "../../tenant";

const tabs: [path: string, label: string][] = [
  ["", "Dados"],
  ["/horarios", "Horários"],
  ["/reservas", "Reservas"],
  ["/pagamentos", "Pagamentos"],
];

export function SettingsLayout() {
  const arena = useArena();
  return (
    <Page title="Configurações">
      <nav
        aria-label="Configurações"
        className="-mx-4 overflow-x-auto border-b px-4 sm:mx-0 sm:px-0"
      >
        <ul className="flex gap-6">
          {tabs.map(([path, label]) => (
            <li key={path}>
              <NavLink
                to={`${arena.base}/configuracoes${path}`}
                end
                className={({ isActive }) =>
                  cn(
                    "-mb-px flex h-10 items-center rounded-sm border-transparent border-b-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-sm:h-11",
                    isActive
                      ? "border-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground",
                  )
                }
              >
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet context={arena} />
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
