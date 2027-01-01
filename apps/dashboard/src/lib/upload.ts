import type { Media } from "@/api/arena";
import { api, call, Problem, type Schemas } from "@/api/client";

export type ImageKind = Schemas["StartUploadInput"]["kind"];

const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
type ImageType = (typeof TYPES)[number];
const isImageType = (type: string): type is ImageType =>
  (TYPES as readonly string[]).includes(type);

/** O que impede o envio, antes de gastar a internet da pessoa. O worker confere de verdade. */
export function checkImage(file: File): string | undefined {
  if (!isImageType(file.type)) return "Escolha uma imagem em JPEG, PNG ou WebP.";
  if (file.size > MAX_BYTES) return "Esta imagem passa de 10 MB. Escolha uma menor.";
  if (file.size === 0) return "Este arquivo está vazio.";
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

const failed = (detail: string) => new Problem(0, "upload_failed", detail);

/** Envia direto ao armazenamento e espera o worker preparar a foto (ADR-022). */
export async function uploadPhoto({
  tenantId,
  kind,
  file,
  altText,
  signal,
  onSent,
}: {
  tenantId: string;
  kind: ImageKind;
  file: File;
  altText: string;
  signal: AbortSignal;
  onSent: () => void;
}): Promise<Media> {
  if (!isImageType(file.type)) throw failed("Escolha uma imagem em JPEG, PNG ou WebP.");
  const upload = await call(
    api.POST("/api/v1/tenants/{tenant_id}/media/uploads", {
      params: { path: { tenant_id: tenantId } },
      body: { kind, mime_type: file.type, size_bytes: file.size, alt_text: altText },
      signal,
    }),
  );
  // Sem o token do painel: quem autoriza este envio é a assinatura no endereço.
  const sent = await fetch(upload.upload_url, {
    method: "PUT",
    body: file,
    headers: upload.headers,
    signal,
  }).catch(() => null);
  signal.throwIfAborted();
  if (!sent?.ok)
    throw failed("A imagem não chegou até nós. Verifique sua conexão e envie de novo.");
  onSent();

  const params = { path: { tenant_id: tenantId, media_id: upload.media.id } };
  let media: Media = await call(
    api.POST("/api/v1/tenants/{tenant_id}/media/{media_id}/complete", { params, signal }),
  );
  for (let tries = 0; tries < 40; tries++) {
    if (media.status === "ready") return media;
    if (media.status === "rejected") {
      throw failed(media.rejection_reason ?? "Não conseguimos usar esta imagem. Escolha outra.");
    }
    await pause(tries < 5 ? 600 : 1500, signal);
    media = await call(api.GET("/api/v1/tenants/{tenant_id}/media/{media_id}", { params, signal }));
  }
  throw failed("A imagem está demorando mais que o normal. Tente de novo em alguns minutos.");
}
