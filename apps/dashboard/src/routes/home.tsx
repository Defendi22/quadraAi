import { Badge } from "@quadraai/ui/components/badge";
import { ChevronRightIcon, LandPlotIcon } from "lucide-react";
import { Link, Navigate, Outlet, useLocation, useOutletContext } from "react-router";
import type { Schemas } from "@/api/client";
import { offline } from "@/api/problem";
import { useMe } from "@/api/queries";
import { startSession, useSessionStatus } from "@/api/session";
import { Page, Shell } from "@/components/shell";
import { FullPageLoading, LoadError, Message } from "@/components/states";
import { useTitle } from "@/lib/use-title";

type Me = Schemas["MeOutput"];
export const useCurrentUser = () => useOutletContext<Me>();

/** Só deixa passar com sessão e com os dados da pessoa carregados. */
export function RequireSession() {
  const status = useSessionStatus();
  const { pathname, search } = useLocation();
  if (status === "starting") return <FullPageLoading />;
  if (status === "offline") return <LoadError error={offline()} onRetry={startSession} />;
  if (status === "out") {
    const back = pathname === "/" ? "" : `?voltar=${encodeURIComponent(pathname + search)}`;
    return <Navigate to={`/entrar${back}`} replace />;
  }
  return <WithUser />;
}

function WithUser() {
  const me = useMe();
  if (me.data) return <Outlet context={me.data} />;
  if (me.error) return <LoadError error={me.error} onRetry={() => me.refetch()} />;
  return <FullPageLoading />;
}

export function HomeRedirect() {
  const me = useCurrentUser();
  const [first] = me.tenants;
  if (me.is_platform_admin) return <Navigate to="/platform" replace />;
  if (first && me.tenants.length === 1) return <Navigate to={`/t/${first.slug}`} replace />;
  return <ChooseArena me={me} />;
}

function ChooseArena({ me }: { me: Me }) {
  useTitle("Suas arenas");
  return (
    <Shell
      me={me}
      current="/"
      nav={[{ to: "/", label: "Suas arenas", icon: LandPlotIcon, end: true }]}
    >
      <Page
        title="Suas arenas"
        summary={me.tenants.length > 0 && "Escolha onde você vai trabalhar agora."}
      >
        {me.tenants.length === 0 ? (
          <Message title="Você ainda não faz parte de uma arena">
            Peça um convite a quem administra a arena. O link chega em {me.email}.
          </Message>
        ) : (
          <ul className="rounded-lg border">
            {me.tenants.map((tenant) => (
              <li key={tenant.id} className="border-rule not-last:border-b">
                <Link
                  to={`/t/${tenant.slug}`}
                  className="flex min-h-14 items-center gap-3 px-4 py-2 text-sm hover:bg-muted"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{tenant.name}</span>
                  {tenant.status === "suspended" && <Badge variant="negative">Suspensa</Badge>}
                  <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Page>
    </Shell>
  );
}
