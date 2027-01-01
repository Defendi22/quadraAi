import { Button } from "@quadraai/ui/components/button";
import { createBrowserRouter, Link, type RouteObject } from "react-router";
import { AuthLayout } from "@/components/auth-layout";
import { Message } from "@/components/states";
import { OverviewPage } from "@/routes/arena/overview";
import { HomeRedirect, RequireSession } from "@/routes/home";
import { InvitationPage } from "@/routes/invitation";
import { LoginPage } from "@/routes/login";
import { ForgotPasswordPage, ResetPasswordPage } from "@/routes/password";
import { RequirePermission, TenantArea } from "@/routes/tenant";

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

const loadCourts = () => import("@/routes/arena/courts");
const loadCatalog = () => import("@/routes/arena/catalog");
const loadCustomers = () => import("@/routes/arena/customers");
const loadFinance = () => import("@/routes/arena/finance");
const loadReservations = () => import("@/routes/arena/reservations");
const loadSchedule = () => import("@/routes/arena/schedule");
const loadLanding = () => import("@/routes/arena/landing");
const loadSettings = () => import("@/routes/arena/settings");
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
          {
            path: "t/:slug",
            element: <TenantArea />,
            children: [
              { index: true, element: <OverviewPage /> },
              {
                element: <RequirePermission permission="schedule.read" />,
                children: [
                  {
                    path: "agenda",
                    lazy: async () => ({ Component: (await loadSchedule()).SchedulePage }),
                  },
                ],
              },
              {
                element: <RequirePermission permission="reservations.read" />,
                children: [
                  {
                    path: "reservas",
                    lazy: async () => ({ Component: (await loadReservations()).ReservationsPage }),
                  },
                  {
                    path: "reservas/fixos",
                    lazy: async () => ({ Component: (await loadReservations()).RecurringPage }),
                  },
                ],
              },
              {
                element: <RequirePermission permission="finance.read" />,
                children: [
                  {
                    path: "financeiro",
                    lazy: async () => ({ Component: (await loadFinance()).CashPage }),
                  },
                  {
                    path: "financeiro/pendencias",
                    lazy: async () => ({ Component: (await loadFinance()).PendingPage }),
                  },
                ],
              },
              {
                element: <RequirePermission permission="courts.manage" />,
                children: [
                  {
                    path: "quadras",
                    lazy: async () => ({ Component: (await loadCourts()).CourtsPage }),
                  },
                  {
                    path: "quadras/nova",
                    lazy: async () => ({ Component: (await loadCourts()).NewCourtPage }),
                  },
                  {
                    path: "quadras/:courtId",
                    lazy: async () => ({ Component: (await loadCourts()).CourtPage }),
                  },
                  {
                    path: "precos",
                    lazy: async () => ({
                      Component: (await import("@/routes/arena/prices")).PricesPage,
                    }),
                  },
                ],
              },
              {
                element: <RequirePermission permission="catalog.manage" />,
                children: [
                  {
                    path: "modalidades",
                    lazy: async () => ({ Component: (await loadCatalog()).ModalitiesPage }),
                  },
                  {
                    path: "estrutura",
                    lazy: async () => ({ Component: (await loadCatalog()).FacilitiesPage }),
                  },
                  {
                    path: "servicos",
                    lazy: async () => ({ Component: (await loadCatalog()).ServicesPage }),
                  },
                  {
                    path: "servicos/novo",
                    lazy: async () => ({ Component: (await loadCatalog()).NewServicePage }),
                  },
                  {
                    path: "servicos/:serviceId",
                    lazy: async () => ({ Component: (await loadCatalog()).ServicePage }),
                  },
                ],
              },
              {
                element: <RequirePermission permission="customers.read" />,
                children: [
                  {
                    path: "clientes",
                    lazy: async () => ({ Component: (await loadCustomers()).CustomersPage }),
                  },
                  {
                    path: "clientes/novo",
                    lazy: async () => ({ Component: (await loadCustomers()).NewCustomerPage }),
                  },
                  {
                    path: "clientes/:customerId",
                    lazy: async () => ({ Component: (await loadCustomers()).CustomerPage }),
                  },
                ],
              },
              {
                path: "equipe",
                element: <RequirePermission permission="staff.manage" />,
                children: [
                  {
                    index: true,
                    lazy: async () => ({
                      Component: (await import("@/routes/arena/staff")).StaffPage,
                    }),
                  },
                ],
              },
              {
                element: <RequirePermission permission="landing.manage" />,
                children: [
                  {
                    path: "pagina",
                    lazy: async () => ({ Component: (await loadLanding()).PageEditorLayout }),
                    children: [
                      {
                        index: true,
                        lazy: async () => ({ Component: (await loadLanding()).SectionsPage }),
                      },
                      {
                        path: "secao/:section",
                        lazy: async () => ({ Component: (await loadLanding()).SectionPage }),
                      },
                      {
                        path: "identidade",
                        lazy: async () => ({ Component: (await loadLanding()).IdentityPage }),
                      },
                      {
                        path: "busca",
                        lazy: async () => ({ Component: (await loadLanding()).SeoPage }),
                      },
                    ],
                  },
                ],
              },
              {
                path: "configuracoes",
                // As abas têm permissões diferentes, então quem confere é o layout.
                lazy: async () => ({ Component: (await loadSettings()).SettingsLayout }),
                children: [
                  {
                    index: true,
                    lazy: async () => ({ Component: (await loadSettings()).ArenaDataPage }),
                  },
                  {
                    path: "horarios",
                    lazy: async () => ({ Component: (await loadSettings()).HoursPage }),
                  },
                  {
                    path: "reservas",
                    lazy: async () => ({ Component: (await loadSettings()).BookingRulesPage }),
                  },
                  {
                    path: "pagamentos",
                    lazy: async () => ({ Component: (await loadSettings()).PaymentsPage }),
                  },
                  {
                    path: "avisos",
                    lazy: async () => ({ Component: (await loadSettings()).NoticesPage }),
                  },
                  {
                    path: "dominio",
                    lazy: async () => ({ Component: (await loadSettings()).DomainPage }),
                  },
                  {
                    path: "modulos",
                    lazy: async () => ({ Component: (await loadSettings()).ModulesPage }),
                  },
                  {
                    path: "historico",
                    lazy: async () => ({ Component: (await loadSettings()).HistoryPage }),
                  },
                ],
              },
            ],
          },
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
              {
                path: "contratos",
                lazy: async () => ({ Component: (await loadConsole()).ContractsPage }),
              },
              {
                path: "planos",
                lazy: async () => ({ Component: (await loadConsole()).PlansPage }),
              },
              {
                path: "planos/novo",
                lazy: async () => ({ Component: (await loadConsole()).NewPlanPage }),
              },
              {
                path: "planos/:planId",
                lazy: async () => ({ Component: (await loadConsole()).PlanPage }),
              },
              {
                path: "dominios",
                lazy: async () => ({ Component: (await loadConsole()).DomainsPage }),
              },
              {
                path: ":id",
                lazy: async () => ({ Component: (await loadConsole()).ArenaLayout }),
                children: [
                  {
                    index: true,
                    lazy: async () => ({ Component: (await loadConsole()).ArenaPage }),
                  },
                  {
                    path: "contrato",
                    lazy: async () => ({ Component: (await loadConsole()).ArenaContractPage }),
                  },
                ],
              },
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
