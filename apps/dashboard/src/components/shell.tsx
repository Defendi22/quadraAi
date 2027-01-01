import type { Schemas } from "@quadraai/types";
import { Wordmark } from "@quadraai/ui/brand/court";
import { Button } from "@quadraai/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@quadraai/ui/components/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@quadraai/ui/components/sheet";
import { cn } from "cn";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleUserIcon,
  LogOutIcon,
  type LucideIcon,
  MenuIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { signOut } from "@/api/session";

export type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean };

function Navigation({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  return (
    <nav aria-label="Principal" className="flex flex-col gap-0.5">
      {items.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-11",
              isActive ? "bg-accent font-medium" : "text-muted-foreground hover:text-foreground",
            )
          }
        >
          <Icon className="size-4" aria-hidden="true" />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Troca entre as arenas da pessoa e, para o Super Admin, o console. */
function WorkspaceMenu({ me, current }: { me: Schemas["MeOutput"]; current: string }) {
  const places = [
    ...(me.is_platform_admin ? [{ to: "/platform", label: "Console da plataforma" }] : []),
    ...me.tenants.map((tenant) => ({ to: `/t/${tenant.slug}`, label: tenant.name })),
  ];
  const label = places.find((place) => place.to === current)?.label ?? "Escolher arena";
  if (places.length < 2) return <span className="truncate px-2 font-medium text-sm">{label}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="min-w-0 px-2">
          <span className="sr-only">Trocar de lugar: </span>
          <span className="truncate">{label}</span>
          <ChevronDownIcon data-icon="inline-end" className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuGroup>
          {places.map((place) => (
            <DropdownMenuItem key={place.to} asChild className="max-sm:h-11">
              <Link to={place.to} aria-current={place.to === current ? "true" : undefined}>
                <span className="flex-1 truncate">{place.label}</span>
                {place.to === current && <CheckIcon />}
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountMenu({ me }: { me: Schemas["MeOutput"] }) {
  const navigate = useNavigate();
  const [failure, setFailure] = useState<string>();
  const leave = async (event: Event) => {
    event.preventDefault();
    try {
      await signOut();
      queryClient.clear();
      navigate("/entrar", { replace: true, state: null });
    } catch (error) {
      setFailure(asProblem(error).detail);
    }
  };
  return (
    <DropdownMenu onOpenChange={() => setFailure(undefined)}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Sua conta">
          <CircleUserIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex flex-col font-normal">
          <span className="truncate font-medium">{me.name}</span>
          <span className="truncate text-muted-foreground text-xs">{me.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={leave} className="max-sm:h-11">
            <LogOutIcon />
            Sair
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {failure && (
          <p role="alert" className="px-2 py-1.5 text-destructive text-xs">
            {failure} Você ainda está conectado.
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Shell({
  me,
  current,
  nav,
  tools,
  children = <Outlet />,
}: {
  me: Schemas["MeOutput"];
  current: string;
  nav: NavItem[];
  /** Ações do topo, antes da conta. */
  tools?: ReactNode;
  children?: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  // Cada tela abre no topo. Em telas largas quem rola é a folha, e no celular, a página.
  // biome-ignore lint/correctness/useExhaustiveDependencies: roda quando o endereço muda.
  useEffect(() => {
    if (main.current) main.current.scrollTop = 0;
    document.documentElement.scrollTop = 0;
  }, [pathname]);
  return (
    <div className="min-h-dvh bg-frame lg:grid lg:h-dvh lg:grid-cols-[228px_1fr] lg:grid-rows-[48px_1fr]">
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
      >
        Ir para o conteúdo
      </a>
      <aside className="row-span-2 hidden flex-col px-3 lg:flex">
        <Link to="/" className="flex h-12 items-center rounded-md px-2.5">
          <Wordmark />
        </Link>
        <div className="pt-3">
          <Navigation items={nav} />
        </div>
      </aside>
      <header className="flex h-12 items-center gap-1 px-2 lg:pr-3 lg:pl-1">
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Abrir menu">
              <MenuIcon />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="bg-frame">
            <SheetHeader>
              <SheetTitle>
                <Wordmark />
              </SheetTitle>
              <SheetDescription className="sr-only">Menu principal</SheetDescription>
            </SheetHeader>
            <div className="px-3">
              <Navigation items={nav} onNavigate={() => setMenuOpen(false)} />
            </div>
          </SheetContent>
        </Sheet>
        <div className="flex min-w-0 flex-1">
          <WorkspaceMenu me={me} current={current} />
        </div>
        {tools}
        <AccountMenu me={me} />
      </header>
      {/* relative: os controles escondidos das chaves ficam presos aqui e não esticam a página. */}
      <main
        ref={main}
        id="conteudo"
        tabIndex={-1}
        className="relative min-h-[calc(100dvh-3rem)] border-t bg-background outline-none max-lg:rounded-t-xl lg:mr-2 lg:mb-2 lg:min-h-0 lg:overflow-y-auto lg:rounded-xl lg:border"
      >
        {children}
      </main>
    </div>
  );
}

export function Page({
  title,
  badge,
  summary,
  actions,
  back,
  wide,
  children,
}: {
  title: string;
  badge?: ReactNode;
  summary?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
  /** Usa toda a largura, para telas com muitas colunas. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col px-4 py-6 sm:px-6",
        wide ? "gap-4" : "max-w-6xl gap-6",
      )}
    >
      <div className="flex flex-col gap-2">
        {back && (
          <Link
            to={back.to}
            className="flex w-fit items-center gap-1 rounded-sm text-muted-foreground text-sm underline-offset-4 hover:underline max-sm:py-2"
          >
            <ArrowLeftIcon className="size-4" aria-hidden="true" />
            {back.label}
          </Link>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 break-words font-semibold text-[22px] leading-tight">{title}</h1>
            {badge}
          </div>
          {actions}
        </div>
        {summary && <div className="text-muted-foreground text-sm">{summary}</div>}
      </div>
      {children}
    </div>
  );
}

export function Section({
  title,
  detail,
  action,
  children,
}: {
  title: string;
  detail?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={id} className="font-semibold text-base">
            {title}
          </h2>
          {detail && <p className="text-muted-foreground text-sm">{detail}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Pares de nome e valor, em duas colunas quando há espaço. */
export function Facts({ items }: { items: [name: string, value: ReactNode][] }) {
  return (
    <dl className="grid gap-x-8 rounded-lg border px-4 sm:grid-cols-2">
      {items.map(([name, value]) => (
        <div key={name} className="flex min-w-0 flex-col gap-0.5 py-3">
          <dt className="text-[13px] text-muted-foreground">{name}</dt>
          <dd className="break-words text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
