import { Fragment, type ReactNode } from "react";

/**
 * Markdown restrito: parágrafos, listas, negrito, itálico e links https. Todo o resto é texto.
 * O React escapa o que sai daqui, então nada que a arena escreve vira HTML.
 */
const inline =
  /\*\*(?!\s)(.+?)(?<!\s)\*\*|\*(?!\s)(.+?)(?<!\s)\*|\b_(.+?)_\b|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/;

function spans(text: string): ReactNode[] {
  const found: ReactNode[] = [];
  let rest = text;
  for (let match = inline.exec(rest); match; match = inline.exec(rest)) {
    const [all, bold, star, underline, label, href] = match;
    if (match.index > 0) found.push(rest.slice(0, match.index));
    if (bold) found.push(<strong key={found.length}>{spans(bold)}</strong>);
    else if (href) {
      found.push(
        <a key={found.length} href={href} rel="noopener">
          {label}
        </a>,
      );
    } else found.push(<em key={found.length}>{spans(star ?? underline ?? "")}</em>);
    rest = rest.slice(match.index + all.length);
  }
  if (rest) found.push(rest);
  return found;
}

type Block = { kind: "p" | "ul" | "ol"; lines: string[] };

function blocks(text: string): Block[] {
  const found: Block[] = [];
  let open: Block | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      open = undefined;
      continue;
    }
    const item = /^(?:([-*+])|\d{1,3}[.)])\s+(.+)$/.exec(line);
    const kind = !item ? "p" : item[1] ? "ul" : "ol";
    if (open?.kind !== kind) {
      open = { kind, lines: [] };
      found.push(open);
    }
    open.lines.push(item?.[2] ?? line);
  }
  return found;
}

export function Markdown({ text }: { text: string }) {
  return blocks(text).map(({ kind: Tag, lines }, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: o texto é redesenhado inteiro.
    <Tag key={index}>
      {lines.map((line, position) =>
        Tag === "p" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: idem.
          <Fragment key={position}>
            {position > 0 && <br />}
            {spans(line)}
          </Fragment>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: idem.
          <li key={position}>{spans(line)}</li>
        ),
      )}
    </Tag>
  ));
}
