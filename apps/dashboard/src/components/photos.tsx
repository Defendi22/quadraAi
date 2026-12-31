import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@quadraai/ui/components/dialog";
import { FieldGroup } from "@quadraai/ui/components/field";
import { cn } from "cn";
import { ImagePlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { type Media, mediaQuery } from "@/api/arena";
import { queryClient } from "@/api/queries";
import { applyProblem, FormAlert, SubmitButton, TextField } from "@/components/form";
import { Photo } from "@/components/photo";
import { checkImage, type ImageKind, uploadPhoto } from "@/lib/upload";

const nouns: Record<ImageKind, string> = { photo: "foto", logo: "logotipo", favicon: "ícone" };

/** Fotos em ordem. A primeira é a capa. Só entra aqui foto já pronta. */
export function Photos({
  tenantId,
  kind = "photo",
  value,
  onChange,
  disabled,
  max = 10,
  cover = true,
  placeholder = "",
}: {
  tenantId: string;
  kind?: ImageKind;
  value: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
  max?: number;
  /** A primeira tem destaque. */
  cover?: boolean;
  /** Exemplo de descrição, conforme o que se fotografa nesta tela. */
  placeholder?: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [refusal, setRefusal] = useState<string>();

  const pick = (chosen: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!chosen) return;
    const problem = checkImage(chosen);
    setRefusal(problem);
    if (!problem) setFile(chosen);
  };

  return (
    <div className="flex flex-col gap-3">
      {value.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {value.map((mediaId, index) => (
            <li key={mediaId} className="flex min-w-0 flex-col gap-1">
              <Photo
                tenantId={tenantId}
                mediaId={mediaId}
                sizes="(min-width: 640px) 220px, 45vw"
                className={cn(
                  "aspect-4/3 w-full rounded-lg",
                  kind !== "photo" && "p-4 [&_img]:object-contain",
                )}
              />
              <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2 text-[13px]">
                {index === 0 ? (
                  max > 1 && cover && <span className="text-muted-foreground">Capa</span>
                ) : (
                  <button
                    type="button"
                    disabled={disabled}
                    className="rounded-sm py-1 underline-offset-4 hover:underline max-sm:py-3"
                    onClick={() => onChange([mediaId, ...value.filter((item) => item !== mediaId)])}
                  >
                    {cover ? "Usar como capa" : "Pôr no início"}
                    <span className="sr-only"> a foto {index + 1}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={disabled}
                  className="rounded-sm py-1 text-muted-foreground underline-offset-4 hover:underline max-sm:py-3"
                  onClick={() => onChange(value.filter((item) => item !== mediaId))}
                >
                  Remover
                  <span className="sr-only">
                    {kind === "photo" ? ` a foto ${index + 1}` : ` o ${nouns[kind]}`}
                  </span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        id={id}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-label={`Escolher ${nouns[kind]}`}
        onChange={(event) => pick(event.target.files?.[0])}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || value.length >= max}
          onClick={() => input.current?.click()}
        >
          <ImagePlusIcon data-icon="inline-start" />
          Adicionar {nouns[kind]}
        </Button>
        <span className="text-[13px] text-muted-foreground">
          {max > 1 && `${value.length} de ${max}. `}JPEG, PNG ou WebP, até 10 MB.
        </span>
      </div>
      <FormAlert>{refusal}</FormAlert>
      {file && (
        <UploadDialog
          tenantId={tenantId}
          kind={kind}
          file={file}
          placeholder={placeholder}
          onClose={() => setFile(undefined)}
          onReady={(media) => {
            queryClient.setQueryData(mediaQuery(tenantId, media.id).queryKey, media);
            onChange([...value, media.id]);
            setFile(undefined);
          }}
        />
      )}
    </div>
  );
}

const described = z.object({
  alt_text: z.string().trim().min(1, "Descreva a foto em poucas palavras.").max(200),
});
/** O texto do logotipo é sempre o nome da arena. */
const plain = z.object({ alt_text: z.string() });

function UploadDialog({
  tenantId,
  kind,
  file,
  placeholder,
  onClose,
  onReady,
}: {
  tenantId: string;
  kind: ImageKind;
  file: File;
  placeholder: string;
  onClose: () => void;
  onReady: (media: Media) => void;
}) {
  const [preview, setPreview] = useState<string>();
  const [step, setStep] = useState<"sending" | "preparing">("sending");
  const abort = useRef(new AbortController());
  const form = useForm({
    resolver: zodResolver(kind === "photo" ? described : plain),
    defaultValues: { alt_text: "" },
  });
  const { errors, isSubmitting } = form.formState;

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const submit = form.handleSubmit(async ({ alt_text }) => {
    setStep("sending");
    try {
      const media = await uploadPhoto({
        tenantId,
        kind,
        file,
        altText: alt_text,
        signal: abort.current.signal,
        onSent: () => setStep("preparing"),
      });
      onReady(media);
    } catch (error) {
      if (abort.current.signal.aborted) return;
      applyProblem(error, form.setError, ["alt_text"]);
    }
  });
  const close = () => {
    abort.current.abort();
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Adicionar {nouns[kind]}</DialogTitle>
          <DialogDescription>
            {kind === "photo"
              ? "A descrição é lida em voz alta para quem não enxerga a tela."
              : "Um arquivo com fundo transparente fica melhor sobre as cores da página."}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            // O diálogo fica dentro do formulário da tela, que não deve ser enviado junto.
            event.stopPropagation();
            submit(event);
          }}
          noValidate
        >
          <FieldGroup className="gap-5">
            <FormAlert>{errors.root?.message}</FormAlert>
            {preview && (
              <img
                src={preview}
                alt={`Prévia do arquivo: ${nouns[kind]}`}
                className="aspect-4/3 w-full rounded-lg bg-muted object-contain"
              />
            )}
            {kind === "photo" && (
              <TextField
                label="O que a foto mostra"
                placeholder={placeholder}
                autoComplete="off"
                maxLength={200}
                field={form.register("alt_text")}
                error={errors.alt_text?.message}
              />
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancelar
              </Button>
              <SubmitButton pending={isSubmitting}>
                {isSubmitting
                  ? step === "sending"
                    ? "Enviando"
                    : "Preparando a imagem"
                  : `Enviar ${nouns[kind]}`}
              </SubmitButton>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
