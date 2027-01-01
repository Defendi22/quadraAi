import { type useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { pendingTotalsQuery } from "@/api/payments";
import { asProblem } from "@/api/problem";
import { FormAlert, SubmitButton } from "@/components/form";
import { Page } from "@/components/shell";
import { Tabs } from "@/components/tabs";
import { canSeeCash } from "@/lib/payments";
import type { Arena } from "../../tenant";

/** Quantas reservas têm sinal, cobrança ou devolução esperando alguém. */
export function usePendingCount(arena: Arena): number {
  const totals = useQuery({ ...pendingTotalsQuery(arena.tenant.id), enabled: canSeeCash(arena) });
  return totals.data?.reduce((sum, item) => sum + item.count, 0) ?? 0;
}

export function FinanceFrame({ arena, children }: { arena: Arena; children: ReactNode }) {
  const pending = usePendingCount(arena);
  return (
    <Page title="Financeiro">
      <Tabs
        label="Financeiro"
        base={`${arena.base}/financeiro`}
        items={[
          { path: "", label: "Caixa" },
          { path: "/pendencias", label: pending > 0 ? `Pendências, ${pending}` : "Pendências" },
        ]}
      />
      {children}
    </Page>
  );
}

type List = Pick<
  ReturnType<typeof useInfiniteQuery>,
  "error" | "hasNextPage" | "isFetchingNextPage" | "fetchNextPage" | "isPlaceholderData"
>;
/** O resto de uma lista em páginas, com o erro de quando a próxima não veio. */
export const More = ({ query, label }: { query: List; label: string }) => (
  <>
    <FormAlert>
      {query.error !== null && !query.isPlaceholderData && asProblem(query.error).detail}
    </FormAlert>
    {query.hasNextPage && (
      <SubmitButton
        type="button"
        variant="outline"
        className="w-fit"
        pending={query.isFetchingNextPage}
        onClick={() => query.fetchNextPage()}
      >
        {label}
      </SubmitButton>
    )}
  </>
);
