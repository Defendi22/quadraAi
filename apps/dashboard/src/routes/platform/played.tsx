import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { playedQuery } from "@/api/console";
import { LoadError } from "@/components/states";
import { list, plural } from "@/lib/format";
import { Headline } from "./headline";

const periods = [7, 30, 90];
const number = new Intl.NumberFormat("pt-BR");

/** O quanto as arenas estão usando o sistema, e se isso cresce. */
export function Played() {
  const [days, setDays] = useState(30);
  const query = useQuery(playedQuery(days));
  const data = query.data;
  if (query.error && !data) {
    return <LoadError error={query.error} onRetry={() => query.refetch()} />;
  }
  if (!data) return null;
  const change = data.total - data.previous;
  const sources = [
    data.online > 0 && `${number.format(data.online)} pela página`,
    data.staff > 0 && `${number.format(data.staff)} pela equipe`,
    data.recurring > 0 && `${number.format(data.recurring)} de horário fixo`,
  ].filter((text) => text !== false);
  return (
    <div aria-busy={query.isPlaceholderData}>
      <Headline
        label="Jogos no período"
        value={number.format(data.total)}
        unit={`${data.total === 1 ? "jogo" : "jogos"} nos últimos ${days} dias`}
        notes={[
          data.total > 0 && `Em ${plural(data.arenas, "arena", "arenas")}: ${list(sources)}.`,
          change === 0
            ? `O mesmo que nos ${days} dias anteriores.`
            : `${number.format(Math.abs(change))} a ${change > 0 ? "mais" : "menos"} que nos ${days} dias anteriores.`,
        ]}
        action={
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={1}
            aria-label="Período"
            value={String(days)}
            onValueChange={(next) => next && setDays(Number(next))}
          >
            {periods.map((period) => (
              <ToggleGroupItem key={period} value={String(period)}>
                {period} dias
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        }
      />
    </div>
  );
}
