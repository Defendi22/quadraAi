import "./app.css";
import type { ReactNode } from "react";
import { isRouteErrorResponse, Links, Meta, Outlet } from "react-router";
import type { Route } from "./+types/root";
import { Message } from "./message";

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

// O texto não diz por que a página está fora do ar: a suspensão é assunto da arena.
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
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
