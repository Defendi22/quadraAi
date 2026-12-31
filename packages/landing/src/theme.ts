import type { CSSProperties } from "react";
import type { LandingPage } from "./types";

type Theme = LandingPage["theme"];

const fonts: Record<Theme["font_key"], string> = {
  "ibm-plex-sans": '"IBM Plex Sans Variable", system-ui, sans-serif',
  archivo: '"Archivo Variable", system-ui, sans-serif',
  barlow: '"Barlow", system-ui, sans-serif',
  manrope: '"Manrope Variable", system-ui, sans-serif',
  "source-serif": '"Source Serif 4 Variable", Georgia, serif',
};

/** As escolhas da arena em variáveis CSS. As cores já foram conferidas pela API. */
export const themeStyle = (theme: Theme) =>
  ({
    "--primary": theme.primary_color,
    "--on-primary": theme.primary_text_color,
    "--secondary": theme.secondary_color,
    "--on-secondary": theme.secondary_text_color,
    "--font": fonts[theme.font_key],
  }) as CSSProperties;
