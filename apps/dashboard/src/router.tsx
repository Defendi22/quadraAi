import { Button } from "@quadraai/ui/components/button";
import { createBrowserRouter, Link, type RouteObject } from "react-router";
import { AuthLayout } from "@/components/auth-layout";
import { Message } from "@/components/states";
import { HomeRedirect, RequireSession } from "@/routes/home";
import { InvitationPage } from "@/routes/invitation";
import { LoginPage } from "@/routes/login";
import { ForgotPasswordPage, ResetPasswordPage } from "@/routes/password";
import { TenantArea } from "@/routes/tenant";

function Fallback({ title, text }: { title: string; text: string }) {
  return (
    <main className="grid min-h-dvh place-items-center">
      <Message
        title={title}
        action={
          <Button variant="outline" asChild>
            <Link to="/" reloadDocument>
              Ir para o início
            </Link>
          </Button>
        }
      >
        {text}
      </Message>
    </main>
  );
}

const loadConsole = () => import("@/routes/platform");

export const routes: RouteObject[] = [
  {
    errorElement: (
      <Fallback title="Esta tela parou de funcionar" text="Volte ao início e tente de novo." />
    ),
    children: [
      {
        element: <AuthLayout />,
        children: [
          { path: "entrar", element: <LoginPage /> },
          { path: "esqueci-a-senha", element: <ForgotPasswordPage /> },
          { path: "nova-senha", element: <ResetPasswordPage /> },
          { path: "convite", element: <InvitationPage /> },
        ],
      },
      {
        element: <RequireSession />,
        children: [
          { index: true, element: <HomeRedirect /> },
          { path: "t/:slug", element: <TenantArea /> },
          {
            // O console vira um arquivo à parte: a equipe das arenas não o baixa.
            path: "platform",
            lazy: async () => ({ Component: (await loadConsole()).PlatformArea }),
            children: [
              { index: true, lazy: async () => ({ Component: (await loadConsole()).ArenasPage }) },
              {
                path: "nova",
                lazy: async () => ({ Component: (await loadConsole()).NewArenaPage }),
              },
              { path: ":id", lazy: async () => ({ Component: (await loadConsole()).ArenaPage }) },
            ],
          },
        ],
      },
      {
        path: "*",
        element: (
          <Fallback
            title="Não encontramos esta página"
            text="Confira o endereço ou volte ao início."
          />
        ),
      },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
