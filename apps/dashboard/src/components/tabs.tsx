import { cn } from "cn";
import { useEffect, useRef } from "react";
import { NavLink, useLocation } from "react-router";

/** Abas que são endereços. `path` vazio é a primeira. */
export function Tabs({
  label,
  base,
  items,
}: {
  label: string;
  base: string;
  items: { path: string; label: string }[];
}) {
  const { pathname } = useLocation();
  // No celular as abas não cabem todas: a aberta precisa estar à vista.
  const nav = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a aba aberta muda com o endereço.
  useEffect(() => {
    const open = nav.current?.querySelector<HTMLElement>("[aria-current=page]");
    if (!nav.current || !open) return;
    nav.current.scrollLeft = open.offsetLeft - (nav.current.clientWidth - open.offsetWidth) / 2;
  }, [pathname]);
  return (
    <nav
      ref={nav}
      aria-label={label}
      className="relative -mx-4 overflow-x-auto border-b px-4 sm:mx-0 sm:px-0"
    >
      <ul className="flex gap-6">
        {items.map((item) => (
          <li key={item.path}>
            <NavLink
              to={base + item.path}
              end
              className={({ isActive }) =>
                cn(
                  "-mb-px flex h-10 items-center whitespace-nowrap rounded-sm border-transparent border-b-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-sm:h-11",
                  isActive
                    ? "border-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )
              }
            >
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
