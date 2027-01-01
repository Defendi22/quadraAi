import { type LandingPage, themeStyle } from "@quadraai/landing";
import type { ReactNode } from "react";
import { isRouteErrorResponse } from "react-router";

/** Para quando não há arena, ou quando ela ainda não escolheu as cores. */
export const neutral: LandingPage["theme"] = {
  primary_color: "#20241f",
  primary_text_color: "#ffffff",
  secondary_color: "#e6e8e3",
  secondary_text_color: "#000000",
  font_key: "ibm-plex-sans",
  logo: null,
  favicon: null,
};

/** Uma tela com um recado só: erros e a página que ainda não foi publicada. */
export function Message({
  title,
  theme = neutral,
  action,
  children,
}: {
  title: string;
  theme?: LandingPage["theme"] | undefined;
  action?: { label: string; href: string };
  children: ReactNode;
}) {
  return (
    <div className="landing bg-white p-3 font-sans text-ink" style={themeStyle(theme)}>
      <main className="flex min-h-[calc(100svh-1.5rem)] flex-col items-start justify-end gap-6 rounded-(--radius) bg-primary px-(--edge) py-[clamp(2.5rem,6vw,5rem)] text-on-primary">
        <h1
          className={`max-w-full font-semibold ${title.length > 26 ? "text-title" : "text-display"}`}
        >
          {title}
        </h1>
        <p className="max-w-[46ch] text-lead">{children}</p>
        {action && (
          <a
            href={action.href}
            className="mt-2 inline-flex min-h-13 items-center rounded-(--radius) bg-secondary px-6 py-3 font-semibold text-body text-on-secondary"
          >
            {action.label}
          </a>
        )}
      </main>
    </div>
  );
}

/** O texto não diz por que a página está fora do ar: a suspensão é assunto da arena. */
export function SiteError({ error }: { error: unknown }) {
  const missing = isRouteErrorResponse(error) && error.status === 404;
  return (
    <>
      <title>{missing ? "Página não encontrada" : "Página fora do ar"}</title>
      <meta name="robots" content="noindex" />
      {missing ? (
        <Message title="Página não encontrada">
          Não existe nada neste endereço. Confira se ele foi digitado certo.
        </Message>
      ) : (
        <Message title="Página fora do ar">
          Tente de novo mais tarde ou fale direto com o estabelecimento.
        </Message>
      )}
    </>
  );
}
