import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { ReservationFilters } from "@/api/reservations";
import { Page } from "@/components/shell";
import { Message } from "@/components/states";
import { useTitle } from "@/lib/use-title";
import { todayIn } from "@/lib/week";
import { useArena } from "../../tenant";
import { ReservationList } from "./list";
import { ReservationTabs } from "./tabs";

const PAUSE = 250;
const views = {
  proximas: "Próximas",
  pedidos: "Pedidos",
  todas: "Todas",
} as const;
type View = keyof typeof views;

/** Achar uma reserva por nome, telefone ou código, e responder aos pedidos. */
export function ReservationsPage() {
  useTitle("Reservas");
  const arena = useArena();
  const [params, setParams] = useSearchParams();
  const asked = params.get("ver") ?? "";
  const view: View = asked in views ? (asked as View) : "proximas";
  const search = params.get("busca") ?? "";
  const [text, setText] = useState(search);
  const show = (name: string, value: string) =>
    setParams(
      (current) => {
        if (value) current.set(name, value);
        else current.delete(name);
        return current;
      },
      { replace: true },
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: só o texto digitado reinicia a espera.
  useEffect(() => {
    if (text.trim() === search) return;
    const timer = setTimeout(() => show("busca", text.trim()), PAUSE);
    return () => clearTimeout(timer);
  }, [text]);

  const filters: ReservationFilters = {
    ...(search && { search }),
    ...(view === "pedidos" && {
      status: ["pending_approval", "awaiting_payment"],
      soonest: true,
    }),
    ...(view === "proximas" && {
      status: ["pending_approval", "awaiting_payment", "confirmed"],
      from: todayIn(arena.context.timezone),
      soonest: true,
    }),
  };
  return (
    <Page
      title="Reservas"
      actions={
        <Button variant="outline" asChild>
          <Link to={`${arena.base}/agenda`}>Abrir a agenda</Link>
        </Button>
      }
    >
      <ReservationTabs arena={arena} />
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-sm">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Buscar reserva"
            placeholder="Nome, telefone ou código"
            autoComplete="off"
            maxLength={120}
            className="pl-9 [&::-webkit-search-cancel-button]:grayscale"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={1}
          aria-label="Quais reservas"
          value={view}
          onValueChange={(next) => next && show("ver", next === "proximas" ? "" : next)}
        >
          {Object.entries(views).map(([key, label]) => (
            <ToggleGroupItem key={key} value={key}>
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <ReservationList
        arena={arena}
        filters={filters}
        empty={<Nothing view={view} search={search} />}
      />
    </Page>
  );
}

function Nothing({ view, search }: { view: View; search: string }) {
  if (search) {
    return (
      <Message title={`Nada encontrado para “${search}”`}>
        {view === "todas"
          ? "Confira a grafia ou tente só uma parte do nome ou do telefone."
          : "A busca olha só esta lista. Em “Todas” entram também as que já passaram."}
      </Message>
    );
  }
  if (view === "pedidos") {
    return (
      <Message title="Nenhum pedido esperando">
        Quando as regras pedem aprovação, os pedidos feitos na página pública aparecem aqui.
      </Message>
    );
  }
  return (
    <Message title={view === "todas" ? "Nenhuma reserva ainda" : "Nenhuma reserva marcada"}>
      Crie pela agenda: escolha a quadra e toque no horário.
    </Message>
  );
}
