import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@quadraai/ui/components/alert-dialog";
import { Button } from "@quadraai/ui/components/button";
import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { asProblem } from "@/api/problem";
import { FormAlert, SubmitButton } from "./form";

type Question = {
  title: string;
  text: ReactNode;
  confirm: string;
  run: () => Promise<unknown>;
  /** Para uma ação importante que não apaga nem tira nada. */
  positive?: boolean;
  /** O que a pessoa ainda precisa responder antes de confirmar. */
  children?: ReactNode;
  disabled?: boolean;
};

/** Pergunta antes de uma ação de efeito grande e mostra a recusa no próprio aviso. */
export function ConfirmDialog({
  title,
  text,
  confirm,
  run,
  positive,
  children,
  disabled,
  trigger,
  open,
  onOpenChange,
}: Question & {
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const action = useMutation({ mutationFn: run });
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        action.reset();
        onOpenChange?.(next);
      }}
    >
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <FormAlert>{action.error && asProblem(action.error).detail}</FormAlert>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <SubmitButton
            type="button"
            variant={positive ? "default" : "destructive"}
            pending={action.isPending}
            aria-disabled={disabled}
            onClick={() => !disabled && action.mutate()}
          >
            {confirm}
          </SubmitButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Botão de uma ação sem volta. */
export const ConfirmButton = ({ label, ...question }: Question & { label: string }) => (
  <ConfirmDialog
    {...question}
    trigger={
      <Button type="button" variant="outline" className="text-destructive hover:text-destructive">
        {label}
      </Button>
    }
  />
);
