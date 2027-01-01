import { Alert, AlertDescription, AlertTitle } from "@quadraai/ui/components/alert";
import { Button } from "@quadraai/ui/components/button";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import {
  BanknoteIcon,
  CalendarDaysIcon,
  ClipboardListIcon,
  ContactIcon,
  GlobeIcon,
  LandPlotIcon,
  LayoutDashboardIcon,
  type LucideIcon,
  MegaphoneIcon,
  SettingsIcon,
  StoreIcon,
  TriangleAlertIcon,
  UsersIcon,
  VolleyballIcon,
  WalletIcon,
} from "lucide-react";
import { Link, Outlet, useOutletContext, useParams } from "react-router";
import type { Schemas } from "@/api/client";
import { tenantContextQuery } from "@/api/queries";
import { Page, Shell } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { NoticesButton } from "./arena/notices";
import { useCurrentUser } from "./home";

export type Arena = {
  tenant: Schemas["TenantSummary"];
  context: Schemas["TenantContextOutput"];
  /** Início dos endereços desta arena no painel, como "/t/arenaalpha". */
  base: string;
  can: (permission: string) => boolean;
  /** Arena suspensa: a API recusa toda alteração. */
  readOnly: boolean;
};
export const useArena = () => useOutletContext<Arena>();

type Screen = {
  path: string;
  label: string;
  icon: LucideIcon;
  /** Basta uma delas. */
  permissions?: string[];
  /** Só aparece com este módulo ativado e no plano. */
  module?: string;
};
/** Esconder o menu é conveniência. Quem protege cada tela é a API (PLAN.md, seção 10.3). */
const screens: Screen[] = [
  { path: "", label: "Visão geral", icon: LayoutDashboardIcon },
  { path: "/agenda", label: "Agenda", icon: CalendarDaysIcon, permissions: ["schedule.read"] },
  {
    path: "/reservas",
    label: "Reservas",
    icon: ClipboardListIcon,
    permissions: ["reservations.read"],
  },
  {
    path: "/clientes",
    label: "Clientes",
    icon: ContactIcon,
    permissions: ["customers.read"],
  },
  {
    path: "/financeiro",
    label: "Financeiro",
    icon: WalletIcon,
    permissions: ["finance.read"],
    module: "finance",
  },
  { path: "/quadras", label: "Quadras", icon: LandPlotIcon, permissions: ["courts.manage"] },
  { path: "/precos", label: "Preços", icon: BanknoteIcon, permissions: ["courts.manage"] },
  {
    path: "/modalidades",
    label: "Modalidades",
    icon: VolleyballIcon,
    permissions: ["catalog.manage"],
  },
  { path: "/estrutura", label: "Estrutura", icon: StoreIcon, permissions: ["catalog.manage"] },
  { path: "/servicos", label: "Serviços", icon: MegaphoneIcon, permissions: ["catalog.manage"] },
  { path: "/pagina", label: "Página pública", icon: GlobeIcon, permissions: ["landing.manage"] },
  { path: "/equipe", label: "Equipe", icon: UsersIcon, permissions: ["staff.manage"] },
  {
    path: "/configuracoes",
    label: "Configurações",
    icon: SettingsIcon,
    permissions: ["settings.manage", "domains.manage", "modules.manage", "audit.read"],
  },
];

/** O endereço escolhe a arena entre as da pessoa. Quem autoriza é sempre a API. */
export function TenantArea() {
  const me = useCurrentUser();
  const { slug } = useParams();
  const tenant = me.tenants.find((item) => item.slug === slug);
  const base = `/t/${slug}`;
  if (!tenant) {
    return (
      <Shell me={me} current={base} nav={[]}>
        <NoAccess />
      </Shell>
    );
  }
  return <TenantShell key={tenant.id} me={me} tenant={tenant} base={base} />;
}

function TenantShell({
  me,
  tenant,
  base,
}: {
  me: Schemas["MeOutput"];
  tenant: Schemas["TenantSummary"];
  base: string;
}) {
  const query = useQuery(tenantContextQuery(tenant.id));
  const context = query.data;
  const can = (permission: string) => context?.permissions.includes(permission) ?? false;
  const nav = context
    ? screens
        .filter((screen) => !screen.permissions || screen.permissions.some(can))
        .filter((screen) => !screen.module || context.modules.includes(screen.module))
        .map(({ path, label, icon }) => ({ to: base + path, label, icon, end: path === "" }))
    : [];
  const readOnly = context?.tenant.status === "suspended";
  const arena = context && ({ tenant, context, base, can, readOnly } satisfies Arena);
  return (
    <Shell
      me={me}
      current={base}
      nav={nav}
      tools={arena && can("reservations.read") && <NoticesButton arena={arena} />}
    >
      {readOnly && <SuspendedNotice />}
      {arena ? (
        <Outlet context={arena} />
      ) : query.error ? (
        <LoadError error={query.error} onRetry={() => query.refetch()} />
      ) : (
        <Page title={tenant.name}>
          <div className="flex flex-col gap-6" aria-busy="true">
            <span className="sr-only">Carregando a arena</span>
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        </Page>
      )}
    </Shell>
  );
}

/** Envolve as telas que exigem uma permissão, para quem chega pelo endereço. */
export function RequirePermission({ permission }: { permission: string }) {
  const arena = useArena();
  return arena.can(permission) ? <Outlet context={arena} /> : <Denied arena={arena} />;
}

export function Denied({ arena }: { arena: Arena }) {
  return (
    <Message
      title="Sua função não inclui esta tela"
      action={
        <Button variant="outline" asChild>
          <Link to={arena.base}>Voltar para a visão geral</Link>
        </Button>
      }
    >
      Sua função em {arena.tenant.name} é {arena.context.role.name}. Peça acesso a quem administra a
      arena.
    </Message>
  );
}

function SuspendedNotice() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertTitle>Esta arena está suspensa</AlertTitle>
        <AlertDescription>
          Você consegue consultar os dados, mas não alterar. Fale com o suporte do QuadraAI.
        </AlertDescription>
      </Alert>
    </div>
  );
}

function NoAccess() {
  useTitle("Arena não encontrada");
  return (
    <Message
      title="Você não tem acesso a esta arena"
      action={
        <Button variant="outline" asChild>
          <Link to="/">Ver suas arenas</Link>
        </Button>
      }
    >
      Confira o endereço ou peça um convite a quem administra a arena.
    </Message>
  );
}
