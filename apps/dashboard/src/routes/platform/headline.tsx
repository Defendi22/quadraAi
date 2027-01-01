import type { ReactNode } from "react";

/** Um número que resume a tela, com o que ele conta e o que fica de fora. */
export function Headline({
  label,
  value,
  unit,
  notes,
  action,
}: {
  label: string;
  value: string;
  unit: string;
  notes: (string | false)[];
  action?: ReactNode;
}) {
  return (
    <section aria-label={label} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold text-3xl tabular-nums tracking-tight">{value}</span>
          <span className="text-muted-foreground text-sm">{unit}</span>
        </p>
        {action}
      </div>
      <p className="text-muted-foreground text-sm">{notes.filter(Boolean).join(" ")}</p>
    </section>
  );
}
