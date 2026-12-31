import { Button } from "@quadraai/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@quadraai/ui/components/dropdown-menu";
import { type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon, EllipsisVerticalIcon } from "lucide-react";
import { asProblem } from "@/api/problem";

/** Ordena uma lista pelo menu de cada linha, que funciona igual no teclado e no celular. */
export function useOrder<T extends { id: string; name: string }>(
  items: T[],
  queryKey: QueryKey,
  save: (ids: string[]) => Promise<unknown>,
) {
  const client = useQueryClient();
  const move = useMutation({
    mutationFn: save,
    onSuccess: (saved) => client.setQueryData(queryKey, saved),
    onError: () => client.invalidateQueries({ queryKey }),
  });
  const swap = (index: number, other: number) => {
    const ids = items.map((item) => item.id);
    [ids[index], ids[other]] = [ids[other] as string, ids[index] as string];
    move.mutate(ids);
  };
  return {
    error: move.error && asProblem(move.error).detail,
    menu: (item: T, index: number) =>
      items.length > 1 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="z-1"
              aria-label={`Ordem de ${item.name}`}
            >
              <EllipsisVerticalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuItem
                disabled={index === 0 || move.isPending}
                onSelect={() => swap(index, index - 1)}
                className="max-sm:h-11"
              >
                <ArrowUpIcon />
                Mover para cima
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={index === items.length - 1 || move.isPending}
                onSelect={() => swap(index, index + 1)}
                className="max-sm:h-11"
              >
                <ArrowDownIcon />
                Mover para baixo
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
  };
}
