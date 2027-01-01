import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { useInfiniteQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { z } from "zod";
import { customersQuery } from "@/api/customers";
import { asProblem } from "@/api/problem";
import { FormField, TextField } from "@/components/form";
import { phoneText } from "@/lib/contact";
import type { Arena } from "../../tenant";

const PAUSE = 250;
const isPhone = (text: string) => /^[\d\s()+.-]{8,}$/.test(text);

export const personFields = {
  who: z.enum(["existing", "new", "same"]),
  customer: z.object({ id: z.string(), name: z.string(), phone: z.string().nullable() }).nullable(),
  name: z.string().trim(),
  phone: z.string().trim(),
};
export type PersonValues = z.infer<z.ZodObject<typeof personFields>>;
export const nobody: PersonValues = { who: "existing", customer: null, name: "", phone: "" };

/** Alguém precisa ser escolhido ou cadastrado. */
export function checkPerson({ who, customer, name }: PersonValues, context: z.RefinementCtx) {
  if (who === "existing" && !customer) {
    const message = "Escolha um cliente ou cadastre um novo.";
    context.addIssue({ code: "custom", path: ["customer"], message });
  }
  if (who === "new" && name.length < 2) {
    context.addIssue({ code: "custom", path: ["name"], message: "Escreva o nome do cliente." });
  }
}

/** Como a API recebe o cliente. */
export const personBody = ({ who, customer, name, phone }: PersonValues) => ({
  customer_id: who === "existing" ? (customer?.id ?? null) : null,
  new_customer: who === "new" ? { name, phone: phone || null } : null,
});

/** Busca quem já é cliente. Quem não é entra com nome e telefone, sem sair da reserva. */
export function CustomerPicker<V extends PersonValues>({
  arena,
  form: anyForm,
}: {
  arena: Arena;
  form: UseFormReturn<V>;
}) {
  // Os campos são os mesmos em qualquer formulário que os inclua, mas o tipo não chega a saber.
  const form = anyForm as unknown as UseFormReturn<PersonValues>;
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const { errors } = form.formState;
  const [who, chosen] = form.watch(["who", "customer"]);
  const found = useInfiniteQuery({
    ...customersQuery(arena.tenant.id, search, false),
    enabled: search.length > 1,
  });
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), PAUSE);
    return () => clearTimeout(timer);
  }, [text]);

  const canAdd = arena.can("customers.write");
  const register = () => {
    form.setValue("who", "new");
    form.setValue("name", isPhone(text) ? "" : text.trim());
    form.setValue("phone", isPhone(text) ? text.trim() : "");
    form.clearErrors("customer");
    setTimeout(() => form.setFocus(isPhone(text) || !text.trim() ? "name" : "phone"));
  };
  const back = () => {
    form.setValue("who", "existing");
    form.setValue("customer", null);
  };

  if (who === "new") {
    return (
      <div className="flex flex-col gap-4 rounded-lg bg-muted p-3 [&_input]:bg-background">
        <div className="flex items-center justify-between gap-3">
          <span className="font-medium text-sm">Novo cliente</span>
          <Button type="button" variant="ghost" size="sm" onClick={back}>
            Buscar na lista
          </Button>
        </div>
        <TextField
          label="Nome"
          autoComplete="off"
          field={form.register("name")}
          error={errors.name?.message}
        />
        <TextField
          label="Telefone"
          type="tel"
          autoComplete="off"
          placeholder="(11) 98765-4321"
          field={form.register("phone")}
          error={errors.phone?.message}
        />
      </div>
    );
  }
  if (chosen) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg bg-muted p-3 text-sm">
        <div className="min-w-0">
          <p className="truncate font-medium">{chosen.name}</p>
          <p className="text-[13px] text-muted-foreground tabular-nums">
            {phoneText(chosen.phone) || "Sem telefone"}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={back}>
          Trocar
        </Button>
      </div>
    );
  }
  const items = search.length > 1 ? found.data?.pages[0]?.items.slice(0, 6) : undefined;
  return (
    <div className="flex flex-col gap-2">
      <FormField
        label="Cliente"
        error={
          errors.customer?.message ?? (found.error ? asProblem(found.error).detail : undefined)
        }
      >
        {(control) => (
          <Input
            {...control}
            type="search"
            autoComplete="off"
            placeholder="Nome ou telefone"
            maxLength={120}
            className="[&::-webkit-search-cancel-button]:grayscale"
            value={text}
            onChange={(event) => setText(event.target.value)}
            // Enter escolhe na lista, e não envia a reserva pela metade.
            onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
          />
        )}
      </FormField>
      <div role="status" className="sr-only">
        {items && (items.length > 0 ? `${items.length} encontrados` : "Ninguém encontrado")}
      </div>
      {items && items.length > 0 && (
        <ul className="overflow-hidden rounded-lg border">
          {items.map((item) => (
            <li key={item.id} className="border-rule not-first:border-t">
              <button
                type="button"
                className="flex min-h-10 w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-sm:min-h-11"
                onClick={() => {
                  form.setValue("customer", { id: item.id, name: item.name, phone: item.phone });
                  form.clearErrors("customer");
                }}
              >
                <span className="truncate font-medium">{item.name}</span>
                <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">
                  {item.is_blocked ? "Bloqueado no site" : phoneText(item.phone)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {canAdd && (
        <Button type="button" variant="outline" className="w-fit max-w-full" onClick={register}>
          <PlusIcon data-icon="inline-start" />
          <span className="truncate">
            {text.trim() ? `Cadastrar “${text.trim()}”` : "Novo cliente"}
          </span>
        </Button>
      )}
    </div>
  );
}
