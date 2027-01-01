import { Badge } from "@quadraai/ui/components/badge";
import { Switch } from "@quadraai/ui/components/switch";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { Link } from "react-router";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { type ArenaModule, modulesQuery, refreshModules } from "@/api/settings";
import { ConfirmDialog } from "@/components/confirm";
import { FormAlert } from "@/components/form";
import { Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { SettingsLoading } from "./layout";

const comingSoon = (item: ArenaModule) => item.pending.some(({ code }) => code === "coming_soon");

export function ModulesPage() {
  useTitle("Módulos");
  const arena = useArena();
  const modules = useQuery(modulesQuery(arena.tenant.id));
  if (modules.error && !modules.data) {
    return <LoadError error={modules.error} onRetry={() => modules.refetch()} />;
  }
  if (!modules.data) return <SettingsLoading />;
  const all = modules.data;
  const groups: [title: string, text: string, items: ArenaModule[]][] = [
    [
      "No seu plano",
      "Ligue só o que a arena usa. Desligar não apaga nada.",
      all.filter((item) => item.available && !comingSoon(item)),
    ],
    [
      "Em breve no seu plano",
      "Ainda em desenvolvimento. Aparecem para ligar assim que forem lançados.",
      all.filter((item) => item.available && comingSoon(item)),
    ],
    ["Fora do seu plano", "Para usar, é preciso mudar de plano.", all.filter((i) => !i.available)],
  ];
  return (
    <div className="flex flex-col gap-10">
      {groups.map(
        ([title, text, items]) =>
          items.length > 0 && (
            <Section key={title} title={title}>
              <p className="text-muted-foreground text-sm">{text}</p>
              <ul className="border-rule border-b">
                {items.map((item) =>
                  item.available && !comingSoon(item) ? (
                    <ModuleSwitch key={item.key} arena={arena} item={item} all={all} />
                  ) : (
                    <Row key={item.key} item={item} name={item.name}>
                      {!item.available && item.enabled && (
                        <p>Estava ligado. Volta a funcionar se o plano incluir.</p>
                      )}
                    </Row>
                  ),
                )}
              </ul>
            </Section>
          ),
      )}
    </div>
  );
}

function Row({
  item,
  name,
  badge,
  control,
  children,
}: {
  item: ArenaModule;
  name: ReactNode;
  badge?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start justify-between gap-6 border-rule border-t py-4 text-sm">
      <div className="flex min-w-0 max-w-2xl flex-col gap-1 text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-foreground">
          {name}
          {badge}
        </div>
        <p id={`modulo-${item.key}`}>{item.description}</p>
        {children}
      </div>
      {control}
    </li>
  );
}

/** Onde se resolve cada pendência. A API diz o que falta. */
const fixes: Record<string, [path: string, permission: string, label: string]> = {
  court_with_modality: ["/quadras", "courts.manage", "Ver quadras"],
  court_with_price: ["/quadras", "courts.manage", "Ver quadras"],
  active_court: ["/quadras", "courts.manage", "Ver quadras"],
  court_with_hours: ["/configuracoes/horarios", "settings.manage", "Ver horários"],
  payment_method: ["/configuracoes/pagamentos", "settings.manage", "Ver pagamentos"],
  contact_email: ["/configuracoes", "settings.manage", "Ver dados"],
};

function ModuleSwitch({
  arena,
  item,
  all,
}: {
  arena: Arena;
  item: ArenaModule;
  all: ArenaModule[];
}) {
  const id = useId();
  const tenantId = arena.tenant.id;
  const [leaving, setLeaving] = useState(false);
  const save = async (enabled: boolean) => {
    await call(
      api.PUT("/api/v1/tenants/{tenant_id}/modules/{module_key}", {
        params: { path: { tenant_id: tenantId, module_key: item.key } },
        body: { enabled },
      }),
    );
    await refreshModules(tenantId);
  };
  const enable = useMutation({ mutationFn: () => save(true) });
  const nameOf = (key: string) => all.find((other) => other.key === key)?.name ?? key;
  const base = all.find((other) => other.key === item.depends_on);
  const blocked = !!base && !base.effective;
  const dependents = item.required_by.map(nameOf);
  return (
    <Row
      item={item}
      name={<label htmlFor={id}>{item.name}</label>}
      badge={
        item.effective && !item.operational && <Badge variant="warning">Falta configurar</Badge>
      }
      control={
        <Switch
          id={id}
          className="mt-0.5"
          aria-describedby={`modulo-${item.key}`}
          checked={enable.isPending || item.enabled}
          disabled={arena.readOnly || (blocked && !item.enabled)}
          onCheckedChange={(on) => {
            if (!on) setLeaving(true);
            else if (!enable.isPending) enable.mutate();
          }}
        />
      }
    >
      {blocked && <p>Precisa de {base.name} ligado.</p>}
      {item.enabled && item.pending.length > 0 && (
        <ul className="flex flex-col gap-1 pt-1 text-foreground">
          {item.pending.map(({ code, message }) => {
            const fix = fixes[code];
            return (
              <li key={code}>
                {message}{" "}
                {fix && arena.can(fix[1]) && (
                  <Link to={arena.base + fix[0]} className="underline underline-offset-4">
                    {fix[2]}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {item.key === "auto_notifications" && item.effective && arena.can("settings.manage") && (
        <Link
          to={`${arena.base}/configuracoes/avisos`}
          className="w-fit text-foreground underline underline-offset-4"
        >
          Escolher os e-mails
        </Link>
      )}
      <FormAlert>{enable.error && asProblem(enable.error).detail}</FormAlert>
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={`Desligar ${item.name}?`}
        text={
          dependents.length > 0
            ? `${new Intl.ListFormat("pt-BR").format(dependents)} também para de funcionar. Nada é apagado, e dá para ligar de novo.`
            : "O recurso para de funcionar na hora. Nada é apagado, e dá para ligar de novo."
        }
        confirm="Desligar"
        run={async () => {
          await save(false);
          setLeaving(false);
        }}
      />
    </Row>
  );
}
