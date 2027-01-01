import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { courtsQuery, modalitiesQuery } from "@/api/arena";
import { type Recurring, recurringListQuery } from "@/api/recurring";
import { ItemsLoading } from "@/components/items";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { formatDay, plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { skippedAlone, weeklyText } from "@/lib/reservations";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { ReservationPanel } from "../schedule/panels";
import { NewRecurringSheet } from "./new-recurring";
import { RecurringSheet } from "./recurring-sheet";
import { ReservationTabs } from "./tabs";

/** Quem joga toda semana no mesmo horário. */
export function RecurringPage() {
  useTitle("Horários fixos");
  const arena = useArena();
  const tenantId = arena.tenant.id;
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const enabled = arena.context.modules.includes("recurring");
  const canCreate = enabled && !arena.readOnly && arena.can("reservations.write");
  const list = useQuery(recurringListQuery(tenantId));
  const courts = useQuery({ ...courtsQuery(tenantId), enabled: canCreate });
  const modalities = useQuery({ ...modalitiesQuery(tenantId), enabled: canCreate });
  const open = (id?: string) =>
    setParams(
      (current) => {
        if (id) current.set("fixo", id);
        else current.delete("fixo");
        return current;
      },
      { replace: true },
    );
  const opened = params.get("fixo");
  const reservation = params.get("reserva");
  return (
    <Page
      title="Reservas"
      actions={
        canCreate && (
          <Button onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" />
            Novo horário fixo
          </Button>
        )
      }
    >
      <ReservationTabs arena={arena} />
      {list.error && !list.data ? (
        <LoadError error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <ItemsLoading label="Carregando os horários fixos" />
      ) : list.data.length > 0 ? (
        <>
          {!enabled && (
            <p className="text-muted-foreground text-sm">
              O módulo está desligado: os jogos marcados continuam, mas nenhum novo é criado.
            </p>
          )}
          <ul className="border-rule border-b">
            {list.data.map((item) => (
              <Row key={item.id} item={item} onOpen={() => open(item.id)} />
            ))}
          </ul>
        </>
      ) : (
        <Nothing arena={arena} enabled={enabled} />
      )}
      {opened && !reservation && (
        <RecurringSheet arena={arena} id={opened} onClose={() => open(undefined)} />
      )}
      <ReservationPanel arena={arena} />
      {creating && courts.data && modalities.data && (
        <NewRecurringSheet
          arena={arena}
          courts={courts.data}
          modalities={modalities.data}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            setCreating(false);
            open(saved.id);
          }}
        />
      )}
    </Page>
  );
}

function Row({ item, onOpen }: { item: Recurring; onOpen: () => void }) {
  const when = weeklyText(item);
  const skipped = skippedAlone(item).length;
  return (
    <li className="relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 border-rule border-t py-2.5 text-sm hover:bg-muted/60 md:grid-cols-[14rem_minmax(0,1fr)_minmax(0,1fr)_7rem_11rem]">
      <span className="tabular-nums max-md:order-2 max-md:text-[13px] max-md:text-muted-foreground">
        {when}
        <span className="md:hidden">, {item.court_name}</span>
      </span>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${item.customer.name}, ${when}`}
        className="min-w-0 truncate rounded-sm text-left font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 max-md:order-1"
      >
        {item.customer.name}
      </button>
      <span className="truncate text-muted-foreground max-md:hidden">
        {item.court_name}, {item.modality_name}
      </span>
      <span className="text-right tabular-nums max-md:order-2">
        {formatMoney(item.price_cents)}
      </span>
      <span className="max-md:order-1 max-md:justify-self-end">
        {skipped > 0 ? (
          <Badge variant="warning">{plural(skipped, "data sem jogo", "datas sem jogo")}</Badge>
        ) : (
          item.ends_on && <Badge variant="neutral">Até {formatDay(item.ends_on)}</Badge>
        )}
      </span>
    </li>
  );
}

function Nothing({ arena, enabled }: { arena: Arena; enabled: boolean }) {
  if (!enabled) {
    return (
      <Message
        title="O horário fixo está desligado"
        action={
          arena.can("modules.manage") && (
            <Button variant="outline" asChild>
              <Link to={`${arena.base}/configuracoes/modulos`}>Abrir os módulos</Link>
            </Button>
          )
        }
      >
        Com ele, quem joga toda semana entra sozinho na agenda. Ative em Configurações, Módulos.
      </Message>
    );
  }
  return (
    <Message title="Nenhum horário fixo ainda">
      Cadastre quem joga toda semana. Os jogos entram na agenda com oito semanas de antecedência.
    </Message>
  );
}
