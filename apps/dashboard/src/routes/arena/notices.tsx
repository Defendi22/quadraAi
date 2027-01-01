import { Button } from "@quadraai/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@quadraai/ui/components/sheet";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { BellIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { markRead, type Notice, noticesQuery, unreadQuery } from "@/api/notices";
import { SubmitButton } from "@/components/form";
import { ItemsLoading } from "@/components/items";
import { LoadError, Message } from "@/components/states";
import { momentText, noticePlace, noticeText } from "@/lib/notices";
import type { Arena } from "../tenant";

/** O sino do topo: o que clientes e sistema fizeram enquanto a pessoa estava em outra tela. */
export function NoticesButton({ arena }: { arena: Arena }) {
  const [open, setOpen] = useState(false);
  const unread = useQuery(unreadQuery(arena.tenant.id)).data?.unread ?? 0;
  // O nome lido em voz alta repete o que aparece no sino, para quem usa comando de voz.
  const shown = unread > 9 ? "9+" : String(unread);
  const label = unread > 0 ? `Avisos, ${shown} ${unread === 1 ? "novo" : "novos"}` : "Avisos";
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={label}>
          <BellIcon />
          {unread > 0 && (
            <span
              aria-hidden="true"
              className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 font-medium text-[10px] text-primary-foreground tabular-nums leading-none"
            >
              {shown}
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-rule border-b">
          <SheetTitle>Avisos</SheetTitle>
          <SheetDescription>O que os clientes fizeram e o que venceu sozinho.</SheetDescription>
        </SheetHeader>
        <NoticeList arena={arena} onLeave={() => setOpen(false)} />
        {arena.can("settings.manage") && (
          <div className="border-t p-4 text-sm">
            <Link
              to={`${arena.base}/configuracoes/avisos`}
              onClick={() => setOpen(false)}
              className="rounded-sm underline underline-offset-4"
            >
              Escolher os e-mails que a arena envia
            </Link>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function NoticeList({ arena, onLeave }: { arena: Arena; onLeave: () => void }) {
  const tenantId = arena.tenant.id;
  const query = useInfiniteQuery(noticesQuery(tenantId));
  const items = query.data?.pages.flatMap((page) => page.items);
  const newest = items?.[0];
  const news = newest && !newest.read && !arena.readOnly ? newest.id : undefined;
  // Abrir a lista já é ler. Se falhar, os avisos só continuam contados como novos.
  useEffect(() => {
    if (news) markRead(tenantId, news).catch(() => undefined);
  }, [tenantId, news]);
  if (query.error && !items) {
    return <LoadError error={query.error} onRetry={() => query.refetch()} />;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {!items ? (
        <div className="px-4">
          <ItemsLoading label="Carregando os avisos" />
        </div>
      ) : items.length === 0 ? (
        <Message title="Nenhum aviso ainda">
          Pedidos, reservas pela página e cancelamentos feitos pelos clientes aparecem aqui.
        </Message>
      ) : (
        <ul>
          {items.map((item) => (
            <NoticeRow key={item.id} arena={arena} item={item} onLeave={onLeave} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <div className="p-4">
          <SubmitButton
            type="button"
            variant="outline"
            pending={query.isFetchingNextPage}
            onClick={() => query.fetchNextPage()}
          >
            Ver mais antigos
          </SubmitButton>
        </div>
      )}
    </div>
  );
}

function NoticeRow({ arena, item, onLeave }: { arena: Arena; item: Notice; onLeave: () => void }) {
  const { timezone } = arena.context;
  const to = item.reservation_id
    ? `/reservas?reserva=${item.reservation_id}`
    : `/reservas/fixos?fixo=${item.recurring_id}`;
  return (
    <li className="border-rule border-b">
      <Link
        to={arena.base + to}
        onClick={onLeave}
        className="flex gap-3 px-4 py-3 text-sm outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <span
          aria-hidden="true"
          className={cn("mt-1.5 size-2 shrink-0 rounded-full", !item.read && "bg-primary")}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cn("break-words", !item.read && "font-medium")}>
            {!item.read && <span className="sr-only">Novo: </span>}
            {noticeText(item)}
          </span>
          <span className="break-words text-[13px] text-muted-foreground">
            {noticePlace(item, timezone)}
          </span>
        </span>
        <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">
          {momentText(timezone, item.created_at)}
        </span>
      </Link>
    </li>
  );
}
