import { cn } from "cn";
import type { CSSProperties, ReactNode } from "react";
import type { PriceDay } from "@/api/arena";
import { formatMoney, shortMoney } from "@/lib/money";
import { clock, dayMonth, shortDay, weekdayNames, weekdayOf } from "@/lib/week";

type Segment = PriceDay["segments"][number];

const steps = [
  "bg-price-1 text-foreground",
  "bg-price-2 text-foreground",
  "bg-price-3 text-foreground",
  "bg-price-4 text-white",
  "bg-price-5 text-white",
];
const unpriced = "bg-warning-soft text-warning-ink";

/** Uma cor por preço, do mais barato ao mais caro. Com muitos preços, os vizinhos dividem o tom. */
export function priceScale(days: PriceDay[]): (cents: number) => string {
  const prices = [...new Set(days.flatMap((day) => day.segments.map((s) => s.price_cents)))]
    .filter((cents) => cents > 0)
    .sort((a, b) => a - b);
  // Poucos preços usam as pontas da escala, para a diferença aparecer.
  const last = Math.max(prices.length - 1, 1);
  return (cents) =>
    cents === 0
      ? unpriced
      : (steps[Math.round((prices.indexOf(cents) / last) * (steps.length - 1))] ?? unpriced);
}

/** Primeira e última hora cheia da semana, para todos os dias dividirem o mesmo eixo. */
export function axisOf(days: PriceDay[]): { start: number; end: number } {
  const all = days.flatMap((day) => day.segments);
  if (all.length === 0) return { start: 480, end: 1320 };
  return {
    start: Math.floor(Math.min(...all.map((s) => s.start_minute)) / 60) * 60,
    end: Math.ceil(Math.max(...all.map((s) => s.end_minute)) / 60) * 60,
  };
}

/** A semana da quadra pintada pelo preço por hora. Cada trecho abre a regra que o definiu. */
export function PriceMap({
  days,
  today,
  onOpenRule,
}: {
  days: PriceDay[];
  today: string;
  onOpenRule: (ruleId: string) => void;
}) {
  const colorOf = priceScale(days);
  const { start, end } = axisOf(days);
  const at = (minute: number) => `${((minute - start) / (end - start)) * 100}%`;
  const hours = (end - start) / 60;
  const every = hours > 16 ? 4 : hours > 8 ? 2 : 1;
  const ticks = Array.from(
    { length: Math.floor(hours / every) + 1 },
    (_, i) => start + i * every * 60,
  );

  return (
    <div className="grid grid-cols-[3rem_1fr] gap-x-2 sm:grid-cols-[5.5rem_1fr] sm:gap-x-3">
      <div aria-hidden="true" />
      <div aria-hidden="true" className="relative h-6 text-muted-foreground text-xs tabular-nums">
        {ticks.map((minute, index) => (
          <span
            key={minute}
            style={{ left: at(minute) }}
            className={cn(
              "absolute top-0",
              index > 0 && (minute === end ? "-translate-x-full" : "-translate-x-1/2"),
              index % 2 === 1 && "max-sm:hidden",
            )}
          >
            {clock(minute).slice(0, 2)}h
          </span>
        ))}
      </div>
      {days.map((day) => (
        <Row key={day.date} day={day} isToday={day.date === today}>
          <div className="relative h-11 rounded-md bg-muted sm:h-9">
            {day.segments.length === 0 && (
              <span className="flex h-full items-center px-3 text-[13px] text-muted-foreground">
                Fechada
              </span>
            )}
            {day.segments.map((segment) => (
              <Block
                key={segment.start_minute}
                day={day}
                segment={segment}
                color={colorOf(segment.price_cents)}
                style={{
                  left: at(segment.start_minute),
                  width: `calc(${at(segment.end_minute - segment.start_minute + start)} - 2px)`,
                }}
                onOpenRule={onOpenRule}
              />
            ))}
          </div>
        </Row>
      ))}
    </div>
  );
}

function Row({ day, isToday, children }: { day: PriceDay; isToday: boolean; children: ReactNode }) {
  return (
    <>
      <h3
        className={cn(
          "flex items-center gap-1.5 text-sm max-sm:flex-col max-sm:items-start max-sm:justify-center max-sm:gap-0",
          isToday ? "font-semibold" : "font-normal",
        )}
      >
        <span className="capitalize">{shortDay(weekdayOf(day.date))}</span>
        <span className="text-[13px] text-muted-foreground tabular-nums">{dayMonth(day.date)}</span>
        {isToday && <span className="sr-only">hoje</span>}
      </h3>
      <div className="py-0.5">{children}</div>
    </>
  );
}

function Block({
  day,
  segment,
  color,
  style,
  onOpenRule,
}: {
  day: PriceDay;
  segment: Segment;
  color: string;
  style: CSSProperties;
  onOpenRule: (ruleId: string) => void;
}) {
  const period = `das ${clock(segment.start_minute)} às ${clock(segment.end_minute)}`;
  const price =
    segment.price_cents > 0 ? `${formatMoney(segment.price_cents)} por hora` : "sem preço";
  const label = `${weekdayNames[weekdayOf(day.date)]}, ${period}: ${price}. ${segment.name}`;
  const look = cn(
    "@container absolute inset-y-0 flex items-center justify-center rounded-md font-medium text-[13px] tabular-nums",
    color,
  );
  // O preço só aparece dentro do trecho quando cabe. O resto fica na dica e no leitor de tela.
  const text = (
    <span aria-hidden="true" className="hidden truncate px-1 @min-[3rem]:inline">
      {segment.price_cents > 0 ? shortMoney(segment.price_cents) : "Sem preço"}
    </span>
  );
  const { rule_id } = segment;
  if (!rule_id) {
    return (
      <div className={look} style={style} title={label}>
        <span className="sr-only">{label}</span>
        {text}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={cn(
        look,
        "outline-none hover:brightness-95 focus-visible:z-1 focus-visible:ring-[3px] focus-visible:ring-ring/60",
      )}
      style={style}
      title={label}
      aria-label={`${label}. Abrir a regra`}
      onClick={() => onOpenRule(rule_id)}
    >
      {text}
    </button>
  );
}

/** Um item por preço em uso, com os nomes de onde ele vem. */
export function PriceLegend({ days }: { days: PriceDay[] }) {
  const colorOf = priceScale(days);
  const names = new Map<number, Set<string>>();
  for (const { price_cents, name } of days.flatMap((day) => day.segments)) {
    names.set(price_cents, (names.get(price_cents) ?? new Set()).add(name));
  }
  if (names.size === 0) return null;
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
      {[...names]
        .sort(([a], [b]) => a - b)
        .map(([cents, sources]) => (
          <li key={cents} className="flex items-center gap-2">
            <span className={cn("size-3.5 shrink-0 rounded-sm", colorOf(cents))} />
            <span className="font-medium tabular-nums">
              {cents > 0 ? shortMoney(cents) : "Sem preço"}
            </span>
            <span className="text-muted-foreground">{[...sources].join(", ")}</span>
          </li>
        ))}
    </ul>
  );
}
