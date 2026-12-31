import { cn } from "cn";

/**
 * Quadra de tênis vista de cima, em centímetros: 23,77 × 10,97 m, com as linhas
 * nas distâncias oficiais. É o elemento da marca e nunca recebe texto por cima.
 */
export function Court({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 2777 1497"
      className={cn("block bg-court text-court-line", className)}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <g transform="translate(200 200)" fill="none" stroke="currentColor" strokeWidth="9">
        <rect width="2377" height="1097" />
        <path d="M0 137H2377M0 960H2377" />
        <path d="M548.5 137V960M1828.5 137V960M548.5 548.5H1828.5" />
        <path d="M0 548.5H30M2347 548.5H2377" />
        <path d="M1188.5 -91V1188" strokeWidth="14" />
      </g>
    </svg>
  );
}

/** Versão mínima da mesma quadra, legível a 20 px. */
export function CourtMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 20" className={cn("h-5 w-7 shrink-0", className)} aria-hidden="true">
      <rect width="28" height="20" rx="3" className="fill-court" />
      <path
        d="M4 4.5H24V15.5H4ZM14 2.5V17.5M9 4.5V15.5M19 4.5V15.5M9 10H19"
        className="stroke-court-line"
        strokeWidth="1.2"
        fill="none"
      />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold text-base", className)}>
      <CourtMark />
      QuadraAI
    </span>
  );
}
