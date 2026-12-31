import { CourtMark } from "@quadraai/ui/brand/court";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { mediaQuery } from "@/api/arena";

/** Foto já publicada. Sem foto, mostra a marca da quadra no mesmo tamanho. */
export function Photo({
  tenantId,
  mediaId,
  sizes,
  decorative,
  className,
}: {
  tenantId: string;
  mediaId: string | undefined;
  sizes: string;
  decorative?: boolean;
  className?: string;
}) {
  const media = useQuery({ ...mediaQuery(tenantId, mediaId ?? ""), enabled: !!mediaId });
  const variants = media.data?.variants ?? [];
  const smallest = variants[0];
  return (
    <span className={cn("grid shrink-0 place-items-center overflow-hidden bg-muted", className)}>
      {smallest ? (
        <img
          src={smallest.url}
          srcSet={variants.map((item) => `${item.url} ${item.width}w`).join(", ")}
          sizes={sizes}
          alt={decorative ? "" : media.data?.alt_text}
          className="size-full object-cover"
          loading="lazy"
        />
      ) : (
        !mediaId && <CourtMark className="opacity-40 grayscale" />
      )}
    </span>
  );
}
