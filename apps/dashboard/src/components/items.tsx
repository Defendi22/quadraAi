import { Button } from "@quadraai/ui/components/button";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Spinner } from "@quadraai/ui/components/spinner";
import { useMutation } from "@tanstack/react-query";
import { cn } from "cn";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { asProblem } from "@/api/problem";
import { FormAlert } from "@/components/form";

/** Linha que abre o item inteiro, com um só botão para quem usa leitor de tela. */
export function ItemRow({
  name,
  badge,
  media,
  details,
  menu,
  onOpen,
}: {
  name: string;
  badge?: ReactNode;
  media?: ReactNode;
  details?: ReactNode;
  menu?: ReactNode;
  /** Sem ação, a linha só informa. */
  onOpen?: () => void;
}) {
  return (
    <li
      className={cn(
        "relative flex min-h-16 items-center gap-3 border-rule border-t py-3 sm:gap-4",
        onOpen && "hover:bg-muted/60",
      )}
    >
      {media}
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {onOpen ? (
            <button
              type="button"
              onClick={onOpen}
              className="min-w-0 truncate rounded-sm text-left font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
            >
              {name}
            </button>
          ) : (
            <span className="min-w-0 truncate font-medium">{name}</span>
          )}
          {badge}
        </div>
        {details && (
          <p className="truncate text-[13px] text-muted-foreground leading-5">{details}</p>
        )}
      </div>
      {menu}
    </li>
  );
}

type Option = { id: string; name: string };

/** O que ainda falta na lista. Um toque acrescenta, sem abrir nada. */
export function QuickAdd<T extends Option>({
  title,
  text,
  missing,
  add,
  refresh,
  children,
}: {
  title: string;
  text: string;
  missing: T[] | undefined;
  add: (item: T) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  children?: ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const used = useRef<{ id: string; index: number }>(undefined);
  const [added, setAdded] = useState("");
  const action = useMutation({
    mutationFn: async (item: T) => {
      const index = missing?.indexOf(item) ?? 0;
      try {
        await add(item);
      } finally {
        // Também na recusa: outra pessoa pode ter trazido o mesmo item.
        await refresh();
      }
      return index;
    },
    onSuccess: (index, item) => {
      used.current = { id: item.id, index };
      setAdded(`${item.name}: na lista.`);
    },
  });
  // O botão usado some. O foco passa para o próximo, para quem segue pelo teclado.
  useEffect(() => {
    const gone = used.current;
    if (!gone || !missing || missing.some((item) => item.id === gone.id)) return;
    used.current = undefined;
    const buttons = list.current?.querySelectorAll("button") ?? [];
    (buttons[gone.index] ?? buttons[buttons.length - 1])?.focus({ preventScroll: true });
  });
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-base">{title}</h2>
        <p className="text-muted-foreground text-sm">{text}</p>
      </div>
      <FormAlert>{action.error && asProblem(action.error).detail}</FormAlert>
      {missing === undefined ? (
        <Skeleton className="h-28 w-full" />
      ) : (
        missing.length > 0 && (
          <ul ref={list} className="flex flex-wrap gap-2">
            {missing.map((item) => (
              <li key={item.id}>
                <Button
                  type="button"
                  variant="outline"
                  className="font-normal"
                  aria-disabled={action.isPending}
                  onClick={() => !action.isPending && action.mutate(item)}
                >
                  {action.isPending && action.variables.id === item.id ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <PlusIcon data-icon="inline-start" className="text-muted-foreground" />
                  )}
                  {item.name}
                </Button>
              </li>
            ))}
          </ul>
        )
      )}
      <span role="status" className="sr-only">
        {added}
      </span>
      {children && <div className="text-sm">{children}</div>}
    </section>
  );
}

/** Lista à esquerda e catálogo à direita. No celular, o catálogo vem depois. */
export const ItemColumns = ({ children }: { children: ReactNode }) => (
  <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
    {children}
  </div>
);

export function ItemsLoading({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-px" aria-busy="true">
      <span className="sr-only">{label}</span>
      {["a", "b", "c", "d"].map((key) => (
        <div key={key} className="flex min-h-16 flex-col justify-center gap-2 border-rule border-t">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  );
}
