import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@quadraai/ui/components/sheet";
import type { FormEventHandler, ReactNode } from "react";
import type { FieldValues, UseFormReturn } from "react-hook-form";
import { ReloadButton } from "./editor";
import { FormAlert, SubmitButton } from "./form";

/** Edição de um item curto ao lado da lista. Itens com muitos campos ganham tela própria. */
export function SheetForm<V extends FieldValues>({
  form,
  title,
  description,
  submitLabel,
  readOnly,
  danger,
  onSubmit,
  onClose,
  onReload,
  children,
}: {
  form: UseFormReturn<V>;
  title: string;
  description: string;
  submitLabel: string;
  readOnly: boolean;
  /** Ação destrutiva do item. Ocupa o lugar de "Cancelar". */
  danger?: ReactNode;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onClose: () => void;
  /** Em conflito, troca o que foi digitado pela versão atual. */
  onReload?: () => void;
  children: ReactNode;
}) {
  const { errors, isSubmitting } = form.formState;
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-rule border-b">
          <SheetTitle className="pr-8 break-words">{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <fieldset disabled={readOnly} className="min-h-0 flex-1 overflow-y-auto p-4">
            <FieldGroup className="gap-5">{children}</FieldGroup>
          </fieldset>
          <div className="flex flex-col gap-3 border-t p-4">
            <FormAlert>{errors.root?.message}</FormAlert>
            {errors.root?.type === "version_conflict" && onReload && (
              <ReloadButton onClick={onReload} />
            )}
            <div className="flex items-center justify-between gap-3">
              {(!readOnly && danger) || (
                <Button type="button" variant="outline" onClick={onClose}>
                  {readOnly ? "Fechar" : "Cancelar"}
                </Button>
              )}
              {!readOnly && <SubmitButton pending={isSubmitting}>{submitLabel}</SubmitButton>}
            </div>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
