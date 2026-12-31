import { Button } from "@quadraai/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useOutletContext } from "react-router";
import {
  type ArenaDetail,
  type Entitlements,
  entitlementsQuery,
  planModulesQuery,
} from "@/api/console";
import { Facts, Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { formatDay } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { ContractSheet } from "./contract-sheet";
import { ExceptionSheet, inForce, lastDay, type Right } from "./exception-sheet";
import { ListSkeleton } from "./filters";
import { limitLabels } from "./limit-field";
import { ContractSituation } from "./status";

export function ArenaContractPage() {
  const arena = useOutletContext<ArenaDetail>();
  const rights = useQuery(entitlementsQuery(arena.id));
  return (
    <>
      <ContractSection arena={arena} rights={rights.data} />
      {rights.data ? (
        <Rights arena={arena} rights={rights.data} />
      ) : rights.error ? (
        <LoadError error={rights.error} onRetry={() => rights.refetch()} />
      ) : (
        <ListSkeleton label="Carregando módulos e limites" />
      )}
    </>
  );
}

function ContractSection({ arena, rights }: { arena: ArenaDetail; rights?: Entitlements }) {
  const [editing, setEditing] = useState(false);
  const contract = arena.subscription;
  if (!contract) {
    return (
      <Section title="Contrato">
        <p className="text-muted-foreground text-sm">Esta arena não tem contrato em vigor.</p>
      </Section>
    );
  }
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="font-semibold text-base">Contrato</h2>
          <ContractSituation situation={contract.situation} />
        </div>
        {arena.status !== "cancelled" && (
          <Button variant="outline" onClick={() => setEditing(true)}>
            Editar contrato
          </Button>
        )}
      </div>
      <Facts
        items={[
          ["Plano", arena.plan_name],
          [
            "Preço por mês",
            contract.contracted_price_cents === null
              ? "Sem preço definido"
              : formatMoney(contract.contracted_price_cents),
          ],
          contract.status === "trialing"
            ? ["Teste até", contract.trial_ends_on ? formatDay(contract.trial_ends_on) : "Sem data"]
            : [
                "Vencimento",
                contract.current_period_end
                  ? formatDay(contract.current_period_end)
                  : "Sem vencimento",
              ],
          [
            "Observação interna",
            <span key="note" className="whitespace-pre-line">
              {contract.internal_note ?? "Nenhuma"}
            </span>,
          ],
        ]}
      />
      {editing && (
        <ContractSheet
          // A versão nova abre um formulário novo, com os valores atuais.
          key={contract.version}
          arena={arena}
          contract={contract}
          rights={rights}
          onClose={() => setEditing(false)}
        />
      )}
    </section>
  );
}

function Rights({ arena, rights }: { arena: ArenaDetail; rights: Entitlements }) {
  const catalog = useQuery(planModulesQuery);
  const [open, setOpen] = useState<Right>();
  const readOnly = arena.status === "cancelled";
  const rows: { right: Right; state: string; note?: string }[] = [
    ...rights.limits.map((item) => ({
      right: { kind: "limit" as const, name: limitLabels[item.key] ?? item.key, ...item },
      state: item.limit === null ? `${item.used}, sem limite` : `${item.used} de ${item.limit}`,
      note:
        item.limit !== null && item.used > item.limit
          ? "Acima do limite. Nada é desativado, mas a arena não cria mais."
          : undefined,
    })),
    ...rights.modules.map((item) => ({
      right: { kind: "module" as const, ...item },
      state: !item.available
        ? "Indisponível"
        : !item.released
          ? "Em breve"
          : item.enabled
            ? "Ligado"
            : "Desligado",
      note: catalog.data?.find(({ key }) => key === item.key)?.description,
    })),
  ];
  const groups = [
    { kind: "limit", title: "Limites", text: "Quanto a arena usa hoje e até onde pode ir." },
    {
      kind: "module",
      title: "Módulos",
      text: "O plano define o que está disponível. Ligar ou desligar é escolha da arena.",
    },
  ];
  return (
    <>
      {groups.map(({ kind, title, text }) => (
        <Section key={kind} title={title}>
          <p className="text-muted-foreground text-sm">{text}</p>
          <ul className="border-rule border-b">
            {rows
              .filter(({ right }) => right.kind === kind)
              .map(({ right, state, note }) => (
                <li
                  key={right.key}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 border-rule border-t py-3 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_auto]"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium">{right.name}</span>
                    {note && <span className="text-[13px] text-muted-foreground">{note}</span>}
                    <ExceptionNote right={right} timezone={arena.timezone} />
                  </div>
                  <span className="text-muted-foreground tabular-nums max-sm:row-start-2">
                    {state}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="max-sm:h-11"
                    disabled={readOnly}
                    aria-label={`${right.exception ? "Editar" : "Criar"} exceção: ${right.name}`}
                    onClick={() => setOpen(right)}
                  >
                    {right.exception ? "Editar exceção" : "Criar exceção"}
                  </Button>
                </li>
              ))}
          </ul>
        </Section>
      ))}
      {open && (
        <ExceptionSheet
          key={open.key}
          arena={arena}
          right={open}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  );
}

function ExceptionNote({ right, timezone }: { right: Right; timezone: string }) {
  const { exception } = right;
  if (!exception) return null;
  const last = exception.expires_at && lastDay(exception.expires_at, timezone);
  const what =
    right.kind === "limit"
      ? `Exceção: ${exception.limit_value ?? "sem limite"}. O plano dá ${right.in_plan ?? "sem limite"}`
      : exception.effect === "grant"
        ? "Liberado por exceção"
        : "Bloqueado por exceção";
  return (
    <span className="break-words text-[13px]">
      {!inForce(exception)
        ? `Exceção vencida em ${formatDay(last ?? "")}. Vale o plano.`
        : `${what}${last ? `, até ${formatDay(last)}` : ""}. ${exception.reason}`}
    </span>
  );
}
