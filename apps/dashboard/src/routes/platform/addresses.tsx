import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@quadraai/ui/components/dialog";
import { FieldGroup } from "@quadraai/ui/components/field";
import { Textarea } from "@quadraai/ui/components/textarea";
import type { ReactNode } from "react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type Domain, storeArena } from "@/api/console";
import { DomainStatus } from "@/components/domain-status";
import { applyProblem, FormAlert, FormField, SubmitButton } from "@/components/form";

export const reasonSchema = z
  .string()
  .trim()
  .min(3, "Escreva o motivo.")
  .max(300, "Use até 300 caracteres.");

/** Um endereço, com a ação de tirar do ar ou devolver. */
export function AddressRow({ domain, details }: { domain: Domain; details?: ReactNode }) {
  const off = domain.status === "disabled";
  return (
    <li className="flex items-center justify-between gap-4 border-rule border-t py-3 text-sm">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-all font-medium">{domain.hostname}</span>
          <DomainStatus status={domain.status} />
          {domain.is_primary && !off && <Badge variant="neutral">Principal</Badge>}
        </div>
        {details}
      </div>
      <ChangeAddress key={domain.status} domain={domain} off={off} />
    </li>
  );
}

function ChangeAddress({ domain, off }: { domain: Domain; off: boolean }) {
  const [open, setOpen] = useState(false);
  const form = useForm({
    resolver: zodResolver(z.object({ reason: reasonSchema })),
    defaultValues: { reason: "" },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    const request = { params: { path: { domain_id: domain.id } }, body };
    try {
      const arena = await call(
        off
          ? api.POST("/api/platform/domains/{domain_id}/activate", request)
          : api.POST("/api/platform/domains/{domain_id}/disable", request),
      );
      setOpen(false);
      await storeArena(arena);
    } catch (error) {
      applyProblem(error, form.setError, ["reason"]);
    }
  });
  const verb = off ? "Reativar" : "Desativar";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        form.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-sm:h-11"
          aria-label={`${verb} ${domain.hostname}`}
        >
          {verb}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-words">
            {verb} {domain.hostname}?
          </DialogTitle>
          <DialogDescription>
            {off
              ? "O endereço volta a responder. Um domínio próprio que nunca foi verificado volta para a verificação."
              : "Quem abrir este endereço não encontra a página. Se a arena tiver outro no ar, ele vira o principal."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate>
          <FieldGroup className="gap-5">
            <FormAlert>{errors.root?.message}</FormAlert>
            <FormField
              label="Motivo"
              hint="Fica no histórico. A arena não vê este texto."
              error={errors.reason?.message}
            >
              {(control) => <Textarea {...form.register("reason")} {...control} />}
            </FormField>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">Cancelar</Button>
              </DialogClose>
              <SubmitButton pending={isSubmitting} variant={off ? "default" : "destructive"}>
                {verb} endereço
              </SubmitButton>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
