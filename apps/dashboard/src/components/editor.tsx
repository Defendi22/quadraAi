import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import { type ReactNode, useCallback, useRef, useState } from "react";
import type { FieldValues, UseFormReturn } from "react-hook-form";
import { useLocation } from "react-router";
import { FormAlert, SubmitButton } from "./form";
import { UnsavedGuard } from "./unsaved";

/** O que toda tela de edição precisa: versão lida, conflito, aviso de salvo e saída sem salvar. */
export function useEditor<V extends FieldValues, R extends { version: number }>({
  form,
  record,
  valuesOf,
  current,
  createdNotice = "",
}: {
  form: UseFormReturn<V>;
  record: R | undefined;
  valuesOf: (record: R) => V;
  /** Busca de novo o registro, para trocar o que a pessoa digitou pela versão atual. */
  current: () => Promise<R | undefined>;
  createdNotice?: string;
}) {
  // A versão que a pessoa está vendo. Uma mudança feita por outra não entra aqui sozinha.
  const version = useRef(record?.version ?? 0);
  const created: boolean = useLocation().state?.created ?? false;
  const [notice, setNotice] = useState(created ? createdNotice : "");
  const leaving = useRef(false);
  const dirty = useRef(false);
  dirty.current = form.formState.isDirty;
  const shouldAsk = useCallback(() => dirty.current && !leaving.current, []);
  const show = (next: R) => {
    version.current = next.version;
    form.reset(valuesOf(next));
  };
  return {
    version,
    notice,
    shouldAsk,
    saved: (next: R) => {
      show(next);
      setNotice("Salvo");
    },
    reload: async () => {
      const fresh = await current();
      if (fresh) show(fresh);
    },
    /** Antes de sair por vontade do próprio formulário. */
    leave: () => {
      leaving.current = true;
    },
  };
}

/** Barra presa embaixo, com a situação do formulário e o botão de salvar. */
export function SaveBar<V extends FieldValues>({
  form,
  editor,
  label,
}: {
  form: UseFormReturn<V>;
  editor: { notice: string; shouldAsk: () => boolean; reload: () => Promise<void> };
  label: string;
}) {
  const { errors, isSubmitting, isDirty } = form.formState;
  return (
    <div className="sticky bottom-0 z-2 -mx-4 flex flex-col gap-3 border-t bg-background px-4 py-3 sm:-mx-6 sm:px-6">
      <UnsavedGuard when={editor.shouldAsk} />
      <FormAlert>{errors.root?.message}</FormAlert>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span role="status" className="mr-auto text-muted-foreground text-sm">
          {isDirty ? "Alterações não salvas" : editor.notice}
        </span>
        {errors.root?.type === "version_conflict" && <ReloadButton onClick={editor.reload} />}
        <SubmitButton pending={isSubmitting}>{label}</SubmitButton>
      </div>
    </div>
  );
}

export const ReloadButton = ({ onClick }: { onClick: () => void }) => (
  <Button type="button" variant="outline" onClick={onClick}>
    Descartar e ver a versão atual
  </Button>
);

/** Título e explicação de um lado, campos do outro. No celular, um sobre o outro. */
export function Block({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-x-10 gap-y-4 border-rule py-7 first:pt-0 not-last:border-b lg:grid-cols-[240px_minmax(0,36rem)]">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-base">{title}</h2>
        <p className="text-muted-foreground text-sm">{text}</p>
      </div>
      <FieldGroup className="gap-5">{children}</FieldGroup>
    </section>
  );
}

/** Ação de efeito grande. Fica fora do formulário, no fim da tela. */
export function ActionBlock({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-x-10 gap-y-4 border-rule border-t pt-7 lg:grid-cols-[240px_minmax(0,36rem)]">
      <h2 className="font-semibold text-base">{title}</h2>
      <div className="flex flex-col items-start gap-4 text-sm">
        <p className="text-muted-foreground">{text}</p>
        {children}
      </div>
    </section>
  );
}
