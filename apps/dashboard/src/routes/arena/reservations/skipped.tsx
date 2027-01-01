import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { recurringListQuery } from "@/api/recurring";
import { plural } from "@/lib/format";
import { skippedAlone } from "@/lib/reservations";
import type { Arena } from "../../tenant";

/** Datas à frente em que um horário fixo ficou sem jogo e a equipe ainda pode avisar o cliente. */
export function useSkippedCount(arena: Arena): number {
  const list = useQuery(recurringListQuery(arena.tenant.id));
  return list.data?.reduce((total, item) => total + skippedAlone(item).length, 0) ?? 0;
}

export function SkippedLink({ arena, className }: { arena: Arena; className: string }) {
  const count = useSkippedCount(arena);
  if (count === 0) return null;
  return (
    <>
      {" "}
      <Link to={`${arena.base}/reservas/fixos`} className={className}>
        {plural(
          count,
          "data de horário fixo ficou sem jogo",
          "datas de horário fixo ficaram sem jogo",
        )}
      </Link>
      .
    </>
  );
}
