import { Input } from "@quadraai/ui/components/input";
import { Switch } from "@quadraai/ui/components/switch";
import { useId } from "react";
import { FormField } from "@/components/form";

/** Um limite do plano ou de uma arena. Nulo é sem limite. */
export const limitLabels: Record<string, string> = {
  active_courts: "Quadras ativas",
  staff_users: "Pessoas na equipe",
};

/** Como se digita: o número em texto. `free` guarda o que estava escrito se a pessoa voltar atrás. */
export type LimitText = { value: string; free: boolean };

export const limitText = (limit: number | null | undefined): LimitText => ({
  value: limit ? String(limit) : "",
  free: limit === null,
});
export const limitValue = ({ value, free }: LimitText) => (free ? null : Number(value));
export const validLimit = ({ value, free }: LimitText) =>
  free || (/^\d{1,6}$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= 100_000);
export const limitMessage = "Use um número a partir de 1, ou marque sem limite.";

export function LimitField({
  label,
  subject = label,
  hint,
  error,
  value,
  onChange,
}: {
  label: string;
  /** O que está sendo limitado, quando o rótulo não diz. */
  subject?: string;
  hint?: string;
  error?: string;
  value: LimitText;
  onChange: (value: LimitText) => void;
}) {
  const id = useId();
  return (
    <FormField label={label} hint={hint} error={error}>
      {(control) => (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Input
            {...control}
            inputMode="numeric"
            autoComplete="off"
            className="w-24 tabular-nums"
            disabled={value.free}
            value={value.free ? "" : value.value}
            onChange={(event) => onChange({ value: event.target.value, free: false })}
          />
          <div className="flex min-h-9 items-center gap-2 text-sm max-sm:min-h-11">
            <Switch
              id={id}
              aria-label={`Sem limite de ${subject.toLowerCase()}`}
              checked={value.free}
              onCheckedChange={(free) => onChange({ ...value, free })}
            />
            <label htmlFor={id}>Sem limite</label>
          </div>
        </div>
      )}
    </FormField>
  );
}
