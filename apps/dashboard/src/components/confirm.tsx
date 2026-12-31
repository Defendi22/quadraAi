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

/** Botão de uma ação sem volta, que pede confirmação e mostra a recusa no próprio aviso. */
export function ConfirmButton({
  label,
  title,
  text,
  confirm,
  run,
}: {
  label: string;
  title: string;
  text: ReactNode;
  confirm: string;
  run: () => Promise<unknown>;
}) {
  const action = useMutation({ mutationFn: run });
  return (
    <AlertDialog onOpenChange={() => action.reset()}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" className="text-destructive hover:text-destructive">
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <FormAlert>{action.error && asProblem(action.error).detail}</FormAlert>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <SubmitButton
            type="button"
            variant="destructive"
            pending={action.isPending}
            onClick={() => action.mutate()}
          >
            {confirm}
          </SubmitButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
