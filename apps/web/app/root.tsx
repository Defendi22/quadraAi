import "./app.css";
import type { ReactNode } from "react";
import { isRouteErrorResponse, Links, Meta, Outlet } from "react-router";
import type { Route } from "./+types/root";

/** Ainda não há interação aqui, então a página sai sem JavaScript. */
export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>{children}</body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col justify-end bg-frame px-6 py-10 sm:px-12 sm:py-14">
      <h1 className="max-w-[24ch] text-balance font-semibold text-4xl leading-none tracking-tight sm:text-6xl">
        {title}
      </h1>
      <p className="mt-6 max-w-prose text-base sm:text-lg">{children}</p>
    </main>
  );
}

// O texto não diz por que a página está fora do ar: a suspensão é assunto da arena.
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const missing = isRouteErrorResponse(error) && error.status === 404;
  return (
    <>
      <title>{missing ? "Página não encontrada" : "Página fora do ar"}</title>
      <meta name="robots" content="noindex" />
      {missing ? (
        <Notice title="Página não encontrada">
          Não existe nada neste endereço. Confira se ele foi digitado certo.
        </Notice>
      ) : (
        <Notice title="Página fora do ar">
          Tente de novo mais tarde ou fale direto com o estabelecimento.
        </Notice>
      )}
    </>
  );
}
