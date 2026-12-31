import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Button } from "@quadraai/ui/components/button";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Spinner } from "@quadraai/ui/components/spinner";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { Outlet, useLocation, useOutletContext } from "react-router";
import { type Draft, type Preview, previewQuery } from "@/api/landing";
import { asProblem } from "@/api/problem";
import { LoadError } from "@/components/states";
import { Tabs } from "@/components/tabs";
import { type Arena, useArena } from "../../tenant";
import { typeOf } from "./info";
import { type Device, PagePreview } from "./preview";

type Editor = Arena & {
  /** O último resultado bom: a página, o que ficou fora dela e os avisos de cor. */
  preview: Preview | undefined;
  setDraft: (draft: Draft) => void;
};
export const usePageEditor = () => useOutletContext<Editor>();

/** Mostra na prévia o que a tela está editando. Ao sair dela, a prévia volta ao que está salvo. */
export function useDraft(draft: Draft | undefined) {
  const { setDraft } = usePageEditor();
  const text = draft && JSON.stringify(draft);
  useEffect(() => {
    // Enquanto há um campo inválido, a prévia fica com a última versão boa.
    if (text) setDraft(JSON.parse(text));
  }, [text, setDraft]);
  useEffect(() => () => setDraft({}), [setDraft]);
}

function useDebounced<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

const tabs = [
  { path: "", label: "Seções" },
  { path: "/identidade", label: "Identidade" },
  { path: "/busca", label: "Busca" },
];

export function PageEditorLayout() {
  const arena = useArena();
  const base = `${arena.base}/pagina`;
  const { pathname } = useLocation();
  const editing = typeOf(pathname.split("/secao/")[1]?.replace(/\/$/, ""));
  const [draft, setDraft] = useState<Draft>({});
  const [device, setDevice] = useState<Device>("phone");
  // Em telas estreitas, a edição e a prévia se revezam.
  const [view, setView] = useState<"edit" | "page">("edit");
  const query = useQuery({
    ...previewQuery(arena.tenant.id, useDebounced(draft, 300)),
    placeholderData: keepPreviousData,
  });
  const [preview, setPreview] = useState<Preview>();
  if (query.data && query.data !== preview) setPreview(query.data);

  return (
    <div className="lg:grid lg:grid-cols-[minmax(22rem,26rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-6 px-4 pt-6 sm:px-6">
        <div className="flex flex-col gap-2">
          <h1 className="font-semibold text-[22px] leading-tight">Página pública</h1>
          {!arena.context.published_at && (
            <p className="text-muted-foreground text-sm">
              Ela ainda não está no ar. Monte com calma: só a sua equipe vê a prévia.
            </p>
          )}
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          value={view}
          onValueChange={(value) => value && setView(value as typeof view)}
          aria-label="O que mostrar"
          className="w-full lg:hidden"
        >
          <ToggleGroupItem value="edit" className="flex-1">
            Editar
          </ToggleGroupItem>
          <ToggleGroupItem value="page" className="flex-1">
            Ver a página
          </ToggleGroupItem>
        </ToggleGroup>
        <div className={cn("flex flex-col gap-6", view === "page" && "max-lg:hidden")}>
          {!editing && <Tabs label="Página pública" base={base} items={tabs} />}
          <Outlet context={{ ...arena, preview, setDraft } satisfies Editor} />
        </div>
      </div>
      <section
        aria-label="Prévia"
        className={cn(
          "flex flex-col gap-3 bg-frame p-4 max-lg:mt-4 max-lg:h-[calc(100dvh-4rem)] lg:sticky lg:top-0 lg:h-[calc(100dvh-3.625rem)] lg:border-l",
          view === "edit" && "max-lg:hidden",
        )}
      >
        <div className="flex min-h-9 flex-wrap items-center gap-3">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={device}
            onValueChange={(value) => value && setDevice(value as Device)}
            aria-label="Largura da prévia"
            className="bg-background"
          >
            <ToggleGroupItem value="phone" className="max-sm:h-11">
              Celular
            </ToggleGroupItem>
            <ToggleGroupItem value="computer" className="max-sm:h-11">
              Computador
            </ToggleGroupItem>
          </ToggleGroup>
          {query.isFetching && preview && <Spinner className="text-muted-foreground" />}
        </div>
        {query.error && preview && <PreviewError error={query.error} onRetry={query.refetch} />}
        {preview ? (
          <PagePreview page={preview.page} device={device} focus={editing} />
        ) : query.error ? (
          <LoadError error={query.error} onRetry={() => query.refetch()} />
        ) : (
          <div aria-busy="true" className="mx-auto min-h-0 w-full max-w-[390px] flex-1">
            <span className="sr-only">Carregando a prévia</span>
            <Skeleton className="size-full" />
          </div>
        )}
      </section>
    </div>
  );
}

function PreviewError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const problem = asProblem(error);
  const reason = Object.values(problem.fields)[0] ?? problem.detail;
  return (
    <Alert variant="warning">
      <AlertDescription className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>A prévia mostra a versão anterior. {reason}</span>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Tentar de novo
        </Button>
      </AlertDescription>
    </Alert>
  );
}
