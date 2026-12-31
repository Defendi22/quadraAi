import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useInfiniteQuery } from "@tanstack/react-query";
import { PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { type CustomerSummary, customersQuery } from "@/api/customers";
import { asProblem } from "@/api/problem";
import { FormAlert, SubmitButton } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { phoneText } from "@/lib/contact";
import { plural } from "@/lib/format";
import { useTitle } from "@/lib/use-title";
import { useArena } from "../../tenant";

/** Espera a pessoa parar de digitar. */
const PAUSE = 250;

export function CustomersPage() {
  useTitle("Clientes");
  const arena = useArena();
  const [params, setParams] = useSearchParams();
  const search = params.get("busca") ?? "";
  const blocked = params.get("situacao") === "bloqueados";
  const [text, setText] = useState(search);
  const customers = useInfiniteQuery(customersQuery(arena.tenant.id, search, blocked));

  const show = (name: "busca" | "situacao", value: string) =>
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

  const canAdd = !arena.readOnly && arena.can("customers.write");
  const add = canAdd && (
    <Button asChild>
      <Link to="novo">
        <PlusIcon data-icon="inline-start" />
        Novo cliente
      </Link>
    </Button>
  );
  const items = customers.data?.pages.flatMap((page) => page.items);
  if (customers.error && !items) {
    return <LoadError error={customers.error} onRetry={() => customers.refetch()} />;
  }
  if (items?.length === 0 && !search && !blocked && !text) {
    return (
      <Page title="Clientes">
        <Message title="Nenhum cliente por aqui ainda" action={add}>
          Cadastre quem já joga na arena para ter o contato e as observações da equipe em um lugar
          só.
        </Message>
      </Page>
    );
  }
  return (
    <Page title="Clientes" actions={add}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-sm">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Buscar cliente"
            placeholder="Nome, telefone ou e-mail"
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
          aria-label="Situação"
          value={blocked ? "bloqueados" : "todos"}
          onValueChange={(next) => next && show("situacao", next === "todos" ? "" : next)}
        >
          <ToggleGroupItem value="todos">Todos</ToggleGroupItem>
          <ToggleGroupItem value="bloqueados">Bloqueados</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {items ? (
        <div className="flex flex-col gap-6" aria-busy={customers.isPlaceholderData}>
          <span role="status" className="sr-only">
            {plural(items.length, "cliente na lista", "clientes na lista")}
            {customers.hasNextPage && ", e há mais"}
          </span>
          {items.length > 0 ? (
            <ul className="border-rule border-b">
              {items.map((item) => (
                <Row key={item.id} customer={item} from={params.toString()} />
              ))}
            </ul>
          ) : (
            <NotFound search={search} blocked={blocked} canAdd={canAdd} />
          )}
          <FormAlert>
            {customers.error && !customers.isPlaceholderData && asProblem(customers.error).detail}
          </FormAlert>
          {customers.hasNextPage && (
            <div>
              <SubmitButton
                type="button"
                variant="outline"
                pending={customers.isFetchingNextPage}
                onClick={() => customers.fetchNextPage()}
              >
                Ver mais clientes
              </SubmitButton>
            </div>
          )}
        </div>
      ) : (
        <ItemsLoading label="Carregando os clientes" />
      )}
    </Page>
  );
}

function Row({ customer, from }: { customer: CustomerSummary; from: string }) {
  return (
    <li className="relative grid min-h-14 items-center gap-x-6 border-rule border-t py-2.5 text-sm hover:bg-muted/60 sm:grid-cols-[minmax(0,1fr)_9rem_minmax(0,16rem)]">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Link
          to={customer.id}
          state={{ from }}
          className="min-w-0 break-words rounded-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
        >
          {customer.name}
        </Link>
        {customer.is_blocked && <Badge variant="neutral">Bloqueado</Badge>}
      </div>
      <span className="text-muted-foreground tabular-nums">
        {customer.phone ? phoneText(customer.phone) : "Sem telefone"}
      </span>
      <span className="truncate text-muted-foreground max-sm:hidden">{customer.email}</span>
    </li>
  );
}

/** O que a pessoa procurou vira o começo do cadastro. */
function prefill(search: string) {
  if (search.includes("@")) return { email: search };
  if (/^[\d\s()+.-]{8,}$/.test(search)) return { phone: search };
  return { name: search };
}

function NotFound({
  search,
  blocked,
  canAdd,
}: {
  search: string;
  blocked: boolean;
  canAdd: boolean;
}) {
  if (!search) return <Message title="Nenhum cliente bloqueado">Todos podem reservar.</Message>;
  return (
    <Message
      title={`Nada encontrado para “${search}”`}
      action={
        canAdd &&
        !blocked && (
          <Button variant="outline" asChild>
            <Link to="novo" state={{ prefill: prefill(search) }}>
              Cadastrar cliente
            </Link>
          </Button>
        )
      }
    >
      {blocked
        ? "A busca está só entre os bloqueados."
        : "Confira a grafia ou tente só uma parte do nome ou do telefone."}
    </Message>
  );
}
