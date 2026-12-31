import { Alert, AlertDescription } from "@quadraai/ui/components/alert";
import { Button } from "@quadraai/ui/components/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@quadraai/ui/components/field";
import { Input } from "@quadraai/ui/components/input";
import { Spinner } from "@quadraai/ui/components/spinner";
import { Switch } from "@quadraai/ui/components/switch";
import { cn } from "cn";
import { CircleAlertIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import type { FieldValues, Path, UseFormRegisterReturn, UseFormSetError } from "react-hook-form";
import { asProblem } from "@/api/problem";

type Control = {
  id: string;
  "aria-invalid": boolean | undefined;
  "aria-describedby": string | undefined;
};

/** Rótulo, ajuda e erro ligados ao controle para leitores de tela. */
export function FormField({
  label,
  hint,
  error,
  action,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  action?: ReactNode;
  children: (control: Control) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <Field data-invalid={error ? true : undefined} className="gap-2">
      <div className="flex items-baseline justify-between gap-4">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {action}
      </div>
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": describedBy || undefined,
      })}
      {hint && (
        <FieldDescription id={`${id}-hint`} className="nth-last-2:mt-0">
          {hint}
        </FieldDescription>
      )}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

export function TextField({
  label,
  hint,
  error,
  field,
  ...props
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  field: UseFormRegisterReturn;
} & ComponentProps<"input">) {
  return (
    <FormField label={label} hint={hint} error={error}>
      {(control) => <Input {...props} {...field} {...control} />}
    </FormField>
  );
}

/** Valor em reais. O texto vira centavos em `parseMoney`. */
export function MoneyField({
  label,
  hint,
  error,
  field,
  suffix,
  ...props
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  field: UseFormRegisterReturn;
  suffix?: string;
} & ComponentProps<"input">) {
  return (
    <FormField label={label} hint={hint} error={error}>
      {(control) => (
        <div className="relative w-full max-w-48">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground text-sm"
          >
            R$
          </span>
          <Input
            inputMode="decimal"
            autoComplete="off"
            {...props}
            {...field}
            {...control}
            className={cn("pl-9 tabular-nums", suffix && "pr-20")}
          />
          {suffix && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted-foreground text-sm"
            >
              {suffix}
            </span>
          )}
        </div>
      )}
    </FormField>
  );
}

export function SwitchField({
  label,
  hint,
  ...props
}: { label: string; hint?: ReactNode } & ComponentProps<typeof Switch>) {
  const id = useId();
  return (
    <Field orientation="horizontal" className="min-h-9 max-sm:min-h-11">
      <FieldContent>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {hint && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
      </FieldContent>
      <Switch id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
    </Field>
  );
}

/** Rótulo e ajuda de um grupo de opções. */
export function Choice({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (ids: {
    "aria-labelledby": string;
    "aria-describedby": string | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <span id={`${id}-label`} className="font-medium leading-snug">
        {label}
      </span>
      {children({
        "aria-labelledby": `${id}-label`,
        "aria-describedby": note ? `${id}-hint` : undefined,
      })}
      {note && (
        <span id={`${id}-hint`} className={error ? "text-destructive" : "text-muted-foreground"}>
          {note}
        </span>
      )}
    </div>
  );
}

export function PasswordField({
  label,
  hint,
  error,
  field,
  ...props
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  field: UseFormRegisterReturn;
} & ComponentProps<"input">) {
  const [visible, setVisible] = useState(false);
  return (
    <FormField
      label={label}
      hint={hint}
      error={error}
      action={
        <button
          type="button"
          className="rounded-sm text-muted-foreground text-sm underline-offset-4 hover:underline"
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          {visible ? "Ocultar" : "Mostrar"}
          <span className="sr-only"> {label.toLowerCase()}</span>
        </button>
      }
    >
      {(control) => (
        <Input {...props} {...field} {...control} type={visible ? "text" : "password"} />
      )}
    </FormField>
  );
}

export function FormAlert({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function SubmitButton({
  pending,
  children,
  ...props
}: { pending: boolean } & ComponentProps<typeof Button>) {
  return (
    <Button type="submit" disabled={pending} {...props}>
      {pending && <Spinner data-icon="inline-start" />}
      {children}
    </Button>
  );
}

/** Leva os erros do servidor aos campos. O que não tem campo vira mensagem geral. */
export function applyProblem<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: Path<T>[],
) {
  const problem = asProblem(error);
  let placed = false;
  for (const name of fields) {
    const message = problem.fields[name];
    if (!message) continue;
    setError(name, { message }, { shouldFocus: !placed });
    placed = true;
  }
  if (placed) return;
  // Um erro de campo que esta tela não mostra ainda diz mais que "confira os campos".
  const message = Object.values(problem.fields)[0] ?? problem.detail;
  setError("root", { type: problem.code, message });
}
