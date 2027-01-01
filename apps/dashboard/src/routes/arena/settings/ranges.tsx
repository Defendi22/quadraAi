import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { PlusIcon, XIcon } from "lucide-react";
import { clock, parseClock, rangeMinutes, type TimeRange } from "@/lib/week";

const MAX_RANGES = 10;

/** Horários abertos de um dia. Fechar antes de abrir quer dizer "no dia seguinte". */
export function RangesInput({
  day,
  value,
  onChange,
  disabled,
}: {
  /** O dia, para o nome de cada campo no leitor de tela. */
  day: string;
  value: TimeRange[];
  onChange: (next: TimeRange[]) => void;
  disabled: boolean;
}) {
  const change = (index: number, part: Partial<TimeRange>) =>
    onChange(value.map((item, at) => (at === index ? { ...item, ...part } : item)));
  const add = () => {
    const last = value.at(-1);
    if (!last) return onChange([{ open: "08:00", close: "22:00" }]);
    const start = rangeMinutes(last).close_minute + 60;
    onChange([...value, { open: clock(start), close: clock(start + 240) }]);
  };
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      {value.length === 0 && (
        <span className="flex min-h-9 items-center text-muted-foreground max-sm:min-h-11">
          Fechado
        </span>
      )}
      {value.map((range, index) => {
        const complete = parseClock(range.open) !== null && parseClock(range.close) !== null;
        const nextDay = complete && rangeMinutes(range).close_minute > 1440;
        const label = value.length > 1 ? `${day}, horário ${index + 1}` : day;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a faixa não tem identidade além da posição.
          <div key={index} className="flex flex-wrap items-center gap-2">
            <Input
              type="time"
              required
              className="w-28"
              aria-label={`${label}: abre`}
              aria-invalid={range.open === "" || undefined}
              value={range.open}
              disabled={disabled}
              onChange={(event) => change(index, { open: event.target.value })}
            />
            <span className="text-muted-foreground">às</span>
            <Input
              type="time"
              required
              className="w-28"
              aria-label={`${label}: fecha`}
              aria-invalid={range.close === "" || undefined}
              value={range.close}
              disabled={disabled}
              onChange={(event) => change(index, { close: event.target.value })}
            />
            {!disabled && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`${label}: remover`}
                onClick={() => onChange(value.filter((_, at) => at !== index))}
              >
                <XIcon />
              </Button>
            )}
            {nextDay && (
              <span className="text-[13px] text-muted-foreground">Fecha no dia seguinte</span>
            )}
          </div>
        );
      })}
      {!disabled && value.length < MAX_RANGES && (
        <Button type="button" variant="ghost" className="-ml-3 font-normal" onClick={add}>
          <PlusIcon data-icon="inline-start" />
          {value.length === 0 ? "Abrir neste dia" : "Outro horário"}
          <span className="sr-only">: {day}</span>
        </Button>
      )}
    </div>
  );
}

export const rangesFilled = (ranges: TimeRange[]) =>
  ranges.every((range) => parseClock(range.open) !== null && parseClock(range.close) !== null);
