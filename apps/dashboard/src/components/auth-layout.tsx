import { Court, Wordmark } from "@quadraai/ui/brand/court";
import type { ReactNode } from "react";
import { Outlet } from "react-router";

/** Metade formulário, metade quadra. No celular a quadra vira a faixa do topo. */
export function AuthLayout() {
  return (
    <div className="grid min-h-dvh grid-rows-[9rem_1fr] bg-frame lg:grid-cols-[minmax(28rem,2fr)_3fr] lg:grid-rows-1">
      <Court className="h-full w-full lg:order-2 lg:h-dvh" />
      <main className="flex flex-col bg-background px-6 py-8 sm:px-12 lg:py-10">
        <Wordmark />
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-start pt-10 pb-8 lg:justify-center lg:pt-0">
          <Outlet />
        </div>
      </main>
    </div>
  );
}

export function AuthHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-col gap-2">
      <h1 className="font-semibold text-[22px] leading-tight">{title}</h1>
      {children && <p className="text-muted-foreground text-sm">{children}</p>}
    </div>
  );
}
