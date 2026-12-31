import { Landing, type LandingPage, type SectionType } from "@quadraai/landing";
import styles from "@quadraai/landing/styles.css?url";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const shell = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><link rel="stylesheet" href="${styles}"></head><body></body></html>`;

export type Device = "phone" | "computer";
const widths: Record<Device, number> = { phone: 390, computer: 1280 };
const PHONE_HEIGHT = 844;

/**
 * A página de verdade, com os mesmos componentes do site, em um documento só dela. Assim o CSS do
 * painel não entra, e as larguras do celular e do computador valem como em um aparelho.
 */
export function PagePreview({
  page,
  device,
  focus,
}: {
  page: LandingPage;
  device: Device;
  /** Seção que está sendo editada. A prévia rola até ela. */
  focus: SectionType | undefined;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [document, setDocument] = useState<Document>();

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const present = page.sections.some((section) => section.type === focus);
  useEffect(() => {
    if (!document) return;
    if (focus && !present) return;
    const target = focus && focus !== "hero" ? document.getElementById(focus) : undefined;
    const root = document.documentElement;
    // scrollIntoView rolaria também o painel.
    root.scrollTop = target ? target.getBoundingClientRect().top + root.scrollTop - 12 : 0;
  }, [document, focus, present]);

  const width = widths[device];
  const scale = size.width ? Math.min(1, size.width / width) : 1;
  const room = size.height / scale;
  const height = device === "phone" ? Math.min(room, PHONE_HEIGHT) : room;
  return (
    <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
      <iframe
        title="Prévia da página pública"
        srcDoc={shell}
        // Sem scripts: o conteúdo é desenhado daqui, e o documento só precisa mostrar.
        sandbox="allow-same-origin"
        onLoad={(event) => {
          const loaded = event.currentTarget.contentDocument;
          if (!loaded?.body) return;
          loaded.addEventListener("click", stay);
          setDocument(loaded);
        }}
        className="absolute top-0 left-1/2 origin-top rounded-lg border bg-white"
        style={{ width, height, transform: `translateX(-50%) scale(${scale})` }}
      />
      {document && createPortal(<Landing page={page} />, document.body)}
    </div>
  );
}

/** Na prévia, os links do menu rolam a página e os outros não levam a lugar nenhum. */
function stay(event: MouseEvent) {
  const link = (event.target as Element).closest("a");
  if (!link) return;
  event.preventDefault();
  const id = /^#(.+)$/.exec(link.getAttribute("href") ?? "")?.[1];
  const root = link.ownerDocument.documentElement;
  const target = id && link.ownerDocument.getElementById(id);
  if (target) root.scrollTo({ top: target.getBoundingClientRect().top + root.scrollTop - 12 });
}
