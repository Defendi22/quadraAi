import { Button } from "@quadraai/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@quadraai/ui/components/empty";
import { Spinner } from "@quadraai/ui/components/spinner";
import type { ReactNode } from "react";
import { asProblem } from "@/api/problem";

export function Message({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level={2}>
          {title}
        </EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const problem = asProblem(error);
  return (
    <div role="alert">
      <Message
        title={problem.status === 404 ? "Não encontramos esta página" : "Não foi possível carregar"}
        action={
          <Button variant="outline" onClick={onRetry}>
            Tentar de novo
          </Button>
        }
      >
        {problem.detail}
        {problem.requestId && problem.status >= 500 && (
          <span className="mt-2 block text-xs">Código para o suporte: {problem.requestId}</span>
        )}
      </Message>
    </div>
  );
}

export function FullPageLoading() {
  return (
    <div className="grid min-h-dvh place-items-center bg-frame">
      <Spinner className="size-5 text-muted-foreground" />
    </div>
  );
}
