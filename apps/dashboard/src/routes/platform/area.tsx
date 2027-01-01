import { Button } from "@quadraai/ui/components/button";
import { GlobeIcon, LandPlotIcon, LayersIcon, ReceiptTextIcon } from "lucide-react";
import { Link, Outlet, useLocation } from "react-router";
import { type NavItem, Shell } from "@/components/shell";
import { Message } from "@/components/states";
import { useCurrentUser } from "../home";

const sections: NavItem[] = [
  { to: "/platform/contratos", label: "Contratos", icon: ReceiptTextIcon },
  { to: "/platform/planos", label: "Planos", icon: LayersIcon },
  { to: "/platform/dominios", label: "Domínios", icon: GlobeIcon },
];

export function PlatformArea() {
  const me = useCurrentUser();
  const { pathname } = useLocation();
  if (!me.is_platform_admin) {
    return (
      <Shell me={me} current="" nav={[]}>
        <Message
          title="Não encontramos esta página"
          action={
            <Button variant="outline" asChild>
              <Link to="/">Ir para o início</Link>
            </Button>
          }
        >
          Confira o endereço e tente de novo.
        </Message>
      </Shell>
    );
  }
  return (
    <Shell
      me={me}
      current="/platform"
      nav={[
        {
          to: "/platform",
          label: "Arenas",
          icon: LandPlotIcon,
          // A tela de uma arena também é "Arenas". As outras seções, não.
          end: sections.some(({ to }) => pathname.startsWith(to)),
        },
        ...sections,
      ]}
    >
      <Outlet />
    </Shell>
  );
}
