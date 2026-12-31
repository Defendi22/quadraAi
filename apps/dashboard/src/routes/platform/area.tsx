import { Button } from "@quadraai/ui/components/button";
import { LandPlotIcon } from "lucide-react";
import { Link, Outlet } from "react-router";
import { Shell } from "@/components/shell";
import { Message } from "@/components/states";
import { useCurrentUser } from "../home";

export function PlatformArea() {
  const me = useCurrentUser();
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
      nav={[{ to: "/platform", label: "Arenas", icon: LandPlotIcon }]}
    >
      <Outlet />
    </Shell>
  );
}
