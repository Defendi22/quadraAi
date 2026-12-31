import { cn } from "cn";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BlockedPeriod, Reservation, Schedule } from "@/api/reservations";
import { statusLabels } from "@/lib/reservations";
import { clock, clockIn, instantIn } from "@/lib/week";

/** Uma quadra em um dia. No dia, cada coluna é uma quadra. Na semana, um dia. */
export type Column = {
  key: string;
  title: string;
  detail?: string;
  courtId: string;
  date: string;
  /** Fora de uso ou já passou: mostra, mas não oferece reservar. */
  closed?: boolean;
};

const HOUR = 56;
/** A mesma largura mínima do modelo de colunas, em pixels. */
const LANE = 144;
const px = (minutes: number) => (minutes / 60) * HOUR;
const STEP = 30;

export const hatch: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, transparent 0 5px, var(--input) 5px 6px)",
};

/** Cada tipo de ocupação tem a própria marca. Só o que espera decisão tem cor de aviso. */
const looks = {
  confirmed: "border-price-3 bg-price-1 text-foreground",
  pending: "border-warning-ink border-dashed bg-warning-soft text-warning-ink",
  completed: "border-transparent bg-accent text-neutral-ink",
  no_show: "border-input bg-background text-negative-ink",
  block: "border-input bg-muted text-neutral-ink",
};
type Look = keyof typeof looks;
const lookNames: Record<Look, string> = {
  confirmed: "Confirmada",
  pending: "Esperando resposta",
  completed: "Concluída",
  no_show: "Não apareceu",
  block: "Bloqueio",
};
const lookOf = (status: Reservation["status"]): Look =>
  status === "completed" || status === "no_show" || status === "confirmed" ? status : "pending";

/** O minuto do dia no relógio da arena. Passa de 1440 no que termina no dia seguinte. */
const minuteOf = (timezone: string, date: string, iso: string) =>
  Math.round((Date.parse(iso) - Date.parse(instantIn(timezone, date, 0))) / 60_000);

export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Horas cheias que cobrem tudo que abre ou acontece nos dias mostrados. */
export function hoursOf(columns: Column[], data: Schedule): { start: number; end: number } {
  const edges = columns.flatMap((column) =>
    [...data.open, ...data.reservations, ...data.blocks]
      .filter((item) => item.court_id === column.courtId)
      .map((item) => [
        minuteOf(data.timezone, column.date, item.starts_at),
        minuteOf(data.timezone, column.date, item.ends_at),
      ])
      .filter(([start = 0, end = 0]) => end > 0 && start < 1440),
  );
  if (edges.length === 0) return { start: 480, end: 1320 };
  const first = Math.min(...edges.map(([start = 0]) => start));
  const last = Math.max(...edges.map(([, end = 0]) => end));
  return {
    start: Math.floor(Math.max(first, 0) / 60) * 60,
    end: Math.ceil(Math.min(last, 1440) / 60) * 60,
  };
}

export function TimeGrid({
  label,
  columns,
  focus,
  data,
  onPick,
  onReservation,
  onBlock,
}: {
  label: string;
  columns: Column[];
  /** O dia que precisa estar à vista. */
  focus: string;
  data: Schedule;
  /** Sem ação, a agenda só mostra. O minuto falta quando a pessoa veio pelo teclado. */
  onPick?: (column: Column, minute: number | undefined) => void;
  onReservation: (id: string) => void;
  onBlock: (block: BlockedPeriod) => void;
}) {
  const now = useNow();
  const { start, end } = hoursOf(columns, data);
  const hours = Array.from({ length: (end - start) / 60 }, (_, index) => start + index * 60);
  const box = useRef<HTMLElement>(null);
  const days = columns.map((column) => column.date).join();
  // Abre perto da hora atual, ou no começo do dia.
  // biome-ignore lint/correctness/useExhaustiveDependencies: só ao trocar de dia.
  useLayoutEffect(() => {
    const minutes = columns
      .map((column) => minuteOf(data.timezone, column.date, now.toISOString()))
      .find((minute) => minute >= start && minute < end);
    if (!box.current) return;
    box.current.scrollTop = minutes ? px(minutes - start) - 2 * HOUR : 0;
    // No celular a semana não cabe inteira: o dia escolhido vem primeiro.
    box.current.scrollLeft = columns.findIndex((column) => column.date === focus) * LANE;
  }, [days, focus]);

  return (
    <section
      ref={box}
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a área rola, então precisa receber foco.
      tabIndex={0}
      className="relative max-h-[max(24rem,calc(100dvh-13.5rem))] overflow-auto overscroll-x-contain rounded-lg border outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <div
        className="grid min-w-fit"
        style={{ gridTemplateColumns: `3.25rem repeat(${columns.length}, minmax(${LANE}px, 1fr))` }}
      >
        <div className="sticky top-0 left-0 z-4 border-b bg-background" />
        {columns.map((column) => (
          <h2
            key={column.key}
            className="sticky top-0 z-3 flex min-w-0 items-baseline gap-1.5 border-b border-l bg-background px-2.5 py-2 text-sm"
          >
            <span className="truncate font-medium">{column.title}</span>
            {column.detail && (
              <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">
                {column.detail}
              </span>
            )}
          </h2>
        ))}
        <div
          aria-hidden="true"
          className="sticky left-0 z-2 bg-background text-muted-foreground text-xs tabular-nums"
          style={{ height: px(end - start) }}
        >
          {hours.map((minute, index) => (
            <span
              key={minute}
              className={cn("absolute right-2", index > 0 ? "-translate-y-1/2" : "pt-1")}
              style={{ top: px(minute - start) }}
            >
              {clock(minute)}
            </span>
          ))}
        </div>
        {columns.map((column) => (
          <Lane
            key={column.key}
            column={column}
            data={data}
            hours={hours}
            start={start}
            end={end}
            now={minuteOf(data.timezone, column.date, now.toISOString())}
            onPick={column.closed ? undefined : onPick}
            onReservation={onReservation}
            onBlock={onBlock}
          />
        ))}
      </div>
    </section>
  );
}

function Lane({
  column,
  data,
  hours,
  start,
  end,
  now,
  onPick,
  onReservation,
  onBlock,
}: {
  column: Column;
  data: Schedule;
  hours: number[];
  start: number;
  end: number;
  now: number;
  onPick: ((column: Column, minute: number | undefined) => void) | undefined;
  onReservation: (id: string) => void;
  onBlock: (block: BlockedPeriod) => void;
}) {
  const [hover, setHover] = useState<number>();
  /** Posição de um período na coluna, ou nada se ele for de outro dia. */
  const place = (item: { starts_at: string; ends_at: string }) => {
    const from = Math.max(minuteOf(data.timezone, column.date, item.starts_at), start);
    const until = Math.min(minuteOf(data.timezone, column.date, item.ends_at), end);
    return until > from ? { top: px(from - start), height: px(until - from) } : undefined;
  };
  const mine = <T extends { court_id: string; starts_at: string; ends_at: string }>(items: T[]) =>
    items.flatMap((item) => {
      const style = item.court_id === column.courtId && place(item);
      return style ? [{ item, style }] : [];
    });
  const minuteAt = (offset: number) => start + Math.floor((offset / HOUR) * (60 / STEP)) * STEP;

  return (
    <div className="relative border-l bg-muted" style={{ height: px(end - start) }}>
      {mine(data.open).map(({ item, style }) => (
        <div key={item.starts_at} className="absolute inset-x-0 bg-background" style={style} />
      ))}
      {hours.slice(1).map((minute) => (
        <div
          key={minute}
          className="absolute inset-x-0 border-border/70 border-t"
          style={{ top: px(minute - start) }}
        />
      ))}
      {onPick && (
        <button
          type="button"
          aria-label={`Reservar: ${column.title}${column.detail ? `, ${column.detail}` : ""}`}
          className="absolute inset-0 w-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
          onPointerMove={(event) =>
            event.pointerType === "mouse" && setHover(minuteAt(event.nativeEvent.offsetY))
          }
          onPointerLeave={() => setHover(undefined)}
          onClick={(event) =>
            onPick(column, event.detail ? minuteAt(event.nativeEvent.offsetY) : undefined)
          }
        >
          {hover !== undefined && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-1 flex items-start rounded-md border border-input border-dashed bg-background/80 px-2 py-0.5 text-left text-muted-foreground text-xs tabular-nums"
              style={{ top: px(hover - start) + 1, height: px(STEP) - 2 }}
            >
              {clock(hover)}, reservar
            </span>
          )}
        </button>
      )}
      {mine(data.blocks).map(({ item, style }) => (
        <Item
          key={item.id}
          look="block"
          style={style}
          time={`${clockIn(data.timezone, item.starts_at)} às ${clockIn(data.timezone, item.ends_at)}`}
          name={item.reason}
          status="Bloqueio"
          onClick={() => onBlock(item)}
        />
      ))}
      {mine(data.reservations).map(({ item, style }) => (
        <Item
          key={item.id}
          look={lookOf(item.status)}
          style={style}
          time={`${clockIn(data.timezone, item.starts_at)} às ${clockIn(data.timezone, item.ends_at)}`}
          name={item.customer.name}
          extra={item.modality_name}
          status={statusLabels[item.status]}
          onClick={() => onReservation(item.id)}
        />
      ))}
      {now >= start && now < end && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 z-1 border-court border-t-2"
          style={{ top: px(now - start) }}
        />
      )}
    </div>
  );
}

function Item({
  look,
  style,
  time,
  name,
  extra,
  status,
  onClick,
}: {
  look: Look;
  style: { top: number; height: number };
  time: string;
  name: string;
  extra?: string;
  status: string;
  onClick: () => void;
}) {
  const short = style.height < 44;
  const roomy = style.height >= 70;
  const block = look === "block";
  // O que ainda pede atenção mostra a situação. O resto, a modalidade.
  const [shown, spoken] = look === "confirmed" ? [extra, status] : [status, extra];
  const [from = "", until = ""] = time.split(" às ");
  return (
    <button
      type="button"
      onClick={onClick}
      title={[time, name, extra, status].filter(Boolean).join(", ")}
      className={cn(
        "absolute inset-x-1 flex min-w-0 overflow-hidden rounded-md border px-2 text-left text-[13px] leading-[1.3] outline-none hover:brightness-97 focus-visible:z-1 focus-visible:ring-[3px] focus-visible:ring-ring/60",
        short ? "items-center gap-1.5" : "flex-col pt-1",
        looks[look],
      )}
      style={{ top: style.top + 1, height: style.height - 2, ...(block && hatch) }}
    >
      <span
        className={cn(
          "max-w-full shrink-0 truncate text-xs tabular-nums",
          block && "self-start rounded-sm bg-muted pr-1",
        )}
      >
        {from}
        <span className={short ? "sr-only" : undefined}> às {until}</span>
      </span>
      <span
        className={cn(
          "max-w-full truncate font-medium",
          block && "self-start rounded-sm bg-muted pr-1",
        )}
      >
        {name}
      </span>
      {shown && !block && (
        <span className={roomy ? "max-w-full truncate text-xs" : "sr-only"}>{shown}</span>
      )}
      <span className="sr-only">{block ? status : spoken}</span>
    </button>
  );
}

/** Só as marcas que estão na tela. */
export function Legend({ data, className }: { data: Schedule; className?: string }) {
  const used = new Set<Look>(data.reservations.map((item) => lookOf(item.status)));
  if (data.blocks.length > 0) used.add("block");
  if (used.size < 2) return null;
  return (
    <ul className={cn("flex-wrap gap-x-4 gap-y-1.5 text-[13px] text-muted-foreground", className)}>
      {(Object.keys(looks) as Look[])
        .filter((look) => used.has(look))
        .map((look) => (
          <li key={look} className="flex items-center gap-2">
            <span
              className={cn("size-3.5 rounded-sm border", looks[look])}
              style={look === "block" ? hatch : undefined}
            />
            {lookNames[look]}
          </li>
        ))}
    </ul>
  );
}
