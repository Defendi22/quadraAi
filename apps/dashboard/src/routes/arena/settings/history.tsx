import { useInfiniteQuery } from "@tanstack/react-query";
import { asProblem } from "@/api/problem";
import type { HistoryPage as HistoryData } from "@/api/settings";
import { historyQuery } from "@/api/settings";
import { FormAlert, SubmitButton } from "@/components/form";
import { LoadError } from "@/components/states";
import { type Change, describe } from "@/lib/history";
import { useTitle } from "@/lib/use-title";
import { addDays, clockIn, dayMonth, todayIn, weekdayNames, weekdayOf } from "@/lib/week";
import { useArena } from "../../tenant";
import { SettingsLoading } from "./layout";

type Entry = HistoryData["items"][number];

export function HistoryPage() {
  useTitle("Histórico");
  const arena = useArena();
  const { timezone } = arena.context;
  const history = useInfiniteQuery(historyQuery(arena.tenant.id));
  if (!history.data) {
    if (!history.error) return <SettingsLoading />;
    return <LoadError error={history.error} onRetry={() => history.refetch()} />;
  }
  const names = Object.assign({}, ...history.data.pages.map((page) => page.names));
  const days = new Map<string, Entry[]>();
  for (const entry of history.data.pages.flatMap((page) => page.items)) {
    const day = todayIn(timezone, new Date(entry.created_at));
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  const today = todayIn(timezone);
  return (
    <div className="flex flex-col gap-8">
      <p className="text-muted-foreground text-sm">
        Quem mudou o quê nas configurações da arena. Este registro não pode ser alterado.
      </p>
      {[...days].map(([day, entries]) => (
        <section key={day} className="flex flex-col gap-3">
          <h2 className="font-semibold text-base">{dayTitle(day, today)}</h2>
          <ul className="border-rule border-b">
            {entries.map((entry) => (
              <Row key={entry.id} entry={entry} names={names} timezone={timezone} />
            ))}
          </ul>
        </section>
      ))}
      <FormAlert>
        {history.isFetchNextPageError && history.error && asProblem(history.error).detail}
      </FormAlert>
      {history.hasNextPage && (
        <div>
          <SubmitButton
            type="button"
            variant="outline"
            pending={history.isFetchingNextPage}
            onClick={() => history.fetchNextPage()}
          >
            Ver mais antigas
          </SubmitButton>
        </div>
      )}
    </div>
  );
}

function dayTitle(day: string, today: string) {
  if (day === today) return "Hoje";
  if (day === addDays(today, -1)) return "Ontem";
  const year = day.slice(0, 4);
  const date = dayMonth(day) + (year === today.slice(0, 4) ? "" : `/${year}`);
  return `${date}, ${weekdayNames[weekdayOf(day)]}`;
}

const SHOWN = 4;

function Row({
  entry,
  names,
  timezone,
}: {
  entry: Entry;
  names: Record<string, string>;
  timezone: string;
}) {
  const { actor, verb, subject, changes } = describe(entry, names);
  const rest = changes.slice(SHOWN);
  return (
    <li className="flex items-baseline gap-4 border-rule border-t py-3 text-sm sm:gap-6">
      <time
        dateTime={entry.created_at}
        className="w-10 shrink-0 text-[13px] text-muted-foreground tabular-nums"
      >
        {clockIn(timezone, entry.created_at)}
      </time>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="break-words">
          <span className="font-medium">{actor}</span> {verb}
          {subject && (
            <>
              {" "}
              <span className="font-medium">{subject}</span>
            </>
          )}
        </p>
        <Changes items={changes.slice(0, SHOWN)} />
        {rest.length > 0 && (
          <details>
            <summary className="w-fit cursor-pointer rounded-sm py-0.5 text-[13px] text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
              Mais {rest.length} {rest.length === 1 ? "mudança" : "mudanças"}
            </summary>
            <Changes items={rest} />
          </details>
        )}
      </div>
    </li>
  );
}

const Changes = ({ items }: { items: Change[] }) =>
  items.length > 0 && (
    <ul className="flex flex-col gap-0.5 text-[13px] text-muted-foreground leading-5">
      {items.map(({ label, before, after }) => (
        <li key={label} className="break-words">
          {label}
          {after === undefined
            ? " mudou"
            : before === undefined
              ? `: ${after}`
              : `: de ${before} para ${after}`}
        </li>
      ))}
    </ul>
  );
