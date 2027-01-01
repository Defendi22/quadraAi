import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  type Court,
  courtsQuery,
  type Modality,
  modalitiesQuery,
  type PriceDay,
  type PricingRule,
  priceWeekQuery,
  pricingRulesQuery,
} from "@/api/arena";
import { Page, Section } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { formatMoney, shortMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { addDays, clock, dayMonth, daysLabel, isDate, mondayOf, todayIn } from "@/lib/week";
import { type Arena, useArena } from "../../tenant";
import { PriceLegend, PriceMap } from "./price-map";
import { priorities, RuleSheet } from "./rule-sheet";
import { Simulator } from "./simulator";

export function PricesPage() {
  useTitle("Preços");
  const arena = useArena();
  const courts = useQuery(courtsQuery(arena.tenant.id));
  const modalities = useQuery(modalitiesQuery(arena.tenant.id));
  const rules = useQuery(pricingRulesQuery(arena.tenant.id));
  const failed = [courts, modalities, rules].find((query) => query.error && !query.data);

  if (failed) return <LoadError error={failed.error} onRetry={() => failed.refetch()} />;
  if (!courts.data || !modalities.data || !rules.data) {
    return (
      <Page title="Preços">
        <div className="flex flex-col gap-6" aria-busy="true">
          <span className="sr-only">Carregando os preços</span>
          <Skeleton className="h-9 w-80 max-w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      </Page>
    );
  }
  if (courts.data.length === 0) {
    return (
      <Page title="Preços">
        <Message
          title="Primeiro, cadastre uma quadra"
          action={
            !arena.readOnly && (
              <Button asChild>
                <Link to={`${arena.base}/quadras/nova`}>
                  <PlusIcon data-icon="inline-start" />
                  Nova quadra
                </Link>
              </Button>
            )
          }
        >
          O preço por hora aparece aqui, dia a dia, assim que houver uma quadra.
        </Message>
      </Page>
    );
  }
  return (
    <Prices arena={arena} courts={courts.data} modalities={modalities.data} rules={rules.data} />
  );
}

/** "novo" abre o formulário vazio. */
type Editing = PricingRule | "novo";

function Prices({
  arena,
  courts,
  modalities,
  rules,
}: {
  arena: Arena;
  courts: Court[];
  modalities: Modality[];
  rules: PricingRule[];
}) {
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Editing>();
  const today = todayIn(arena.context.timezone);
  const asked = params.get("semana");
  const start = mondayOf(isDate(asked) ? asked : today);
  const court = courts.find((item) => item.id === params.get("quadra")) ?? (courts[0] as Court);
  const played = modalities.filter((item) => court.modality_ids.includes(item.id));
  const modality = played.find((item) => item.id === params.get("modalidade"));
  const target = { courtId: court.id, modalityId: modality?.id };
  // Regras de uma modalidade só entram na conta quando ela é informada.
  const hidden = played
    .filter((item) =>
      rules.some(
        (rule) =>
          rule.is_active &&
          rule.modality_id === item.id &&
          (rule.court_id === null || rule.court_id === court.id),
      ),
    )
    .map((item) => item.name);
  const week = useQuery(priceWeekQuery(arena.tenant.id, target, start));

  // O endereço guarda a escolha: dá para recarregar, voltar e mandar o link para alguém.
  const choose = (changes: Record<string, string | undefined>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );

  return (
    <Page
      title="Preços"
      summary={week.data && <Finding court={court} days={week.data} />}
      actions={
        !arena.readOnly && (
          <Button onClick={() => setEditing("novo")}>
            <PlusIcon data-icon="inline-start" />
            Nova regra
          </Button>
        )
      }
    >
      <section aria-label="Preço por hora na semana" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap gap-2 max-sm:w-full">
            <Picker
              label="Quadra"
              value={court.id}
              onChange={(quadra) => choose({ quadra, modalidade: undefined })}
              options={courts.map((item) => [item.id, item.name])}
            />
            {played.length > 0 && (
              <Picker
                label="Modalidade"
                value={modality?.id ?? ""}
                onChange={(modalidade) => choose({ modalidade })}
                options={[
                  ["", "Não informada"],
                  ...played.map((item): [string, string] => [item.id, item.name]),
                ]}
              />
            )}
          </div>
          <div className="flex items-center gap-1 max-sm:w-full">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Semana anterior"
              onClick={() => choose({ semana: addDays(start, -7) })}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="min-w-28 text-center text-sm tabular-nums" aria-live="polite">
              {dayMonth(start)} a {dayMonth(addDays(start, 6))}
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Próxima semana"
              onClick={() => choose({ semana: addDays(start, 7) })}
            >
              <ChevronRightIcon />
            </Button>
            {start !== mondayOf(today) && (
              <Button variant="ghost" onClick={() => choose({ semana: undefined })}>
                Esta semana
              </Button>
            )}
          </div>
        </div>
        {week.data ? (
          <div className={week.isPlaceholderData ? "opacity-60" : undefined}>
            <PriceMap
              days={week.data}
              today={today}
              onOpenRule={(id) => setEditing(rules.find((rule) => rule.id === id))}
            />
          </div>
        ) : week.error ? (
          <LoadError error={week.error} onRetry={() => week.refetch()} />
        ) : (
          <Skeleton className="h-80 w-full" />
        )}
        {week.data && <PriceLegend days={week.data} />}
        {!modality && hidden.length > 0 && (
          <p className="text-muted-foreground text-sm">
            {new Intl.ListFormat("pt-BR").format(hidden)}{" "}
            {hidden.length > 1 ? "têm preço próprio" : "tem preço próprio"}. Escolha a modalidade
            acima para ver no mapa.
          </p>
        )}
      </section>

      <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[1fr_20rem]">
        <Rules rules={rules} courts={courts} modalities={modalities} onOpen={setEditing} />
        <Simulator arena={arena} court={court} modality={modality} today={today} />
      </div>

      {editing && (
        <RuleSheet
          key={editing === "novo" ? "novo" : `${editing.id} ${editing.version}`}
          arena={arena}
          rule={editing === "novo" ? undefined : editing}
          courts={courts}
          modalities={modalities}
          onClose={() => setEditing(undefined)}
          onReload={setEditing}
          onSaved={(rule) => {
            setEditing(undefined);
            // Mostra no mapa a quadra e a modalidade que a regra acabou de mudar.
            const place = courts.find((item) => item.id === rule.court_id) ?? court;
            choose({ quadra: place.id, modalidade: rule.modality_id ?? modality?.id });
          }}
        />
      )}
    </Page>
  );
}

/** A resposta da tela em uma frase. */
function Finding({ court, days }: { court: Court; days: PriceDay[] }) {
  const prices = days.flatMap((day) => day.segments.map((segment) => segment.price_cents));
  if (prices.length === 0) return `${court.name} não abre nesta semana.`;
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  if (high === 0) return `${court.name} ainda não tem preço.`;
  if (low === 0) return `${court.name} tem horários sem preço nesta semana.`;
  if (low === high) return `${court.name} custa ${shortMoney(low)} por hora em toda a semana.`;
  return `${court.name} vai de ${shortMoney(low)} a ${shortMoney(high)} por hora nesta semana.`;
}

function Picker({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [value: string, label: string][];
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 max-sm:flex-1 max-sm:*:data-[slot=native-select-wrapper]:w-full">
      <label htmlFor={id} className="text-[13px] text-muted-foreground">
        {label}
      </label>
      <NativeSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([key, text]) => (
          <NativeSelectOption key={key} value={key}>
            {text}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

function Rules({
  rules,
  courts,
  modalities,
  onOpen,
}: {
  rules: PricingRule[];
  courts: Court[];
  modalities: Modality[];
  onOpen: (rule: PricingRule) => void;
}) {
  const nameOf = (list: { id: string; name: string }[], id: string | null) =>
    list.find((item) => item.id === id)?.name;
  return (
    <Section title="Regras de preço">
      {rules.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-5 text-muted-foreground text-sm">
          Nenhuma regra. O preço base de cada quadra vale em todos os horários.
        </p>
      ) : (
        <>
          <ul className="border-rule border-b text-sm">
            {rules.map((rule) => (
              <li key={rule.id} className="border-rule border-t">
                <button
                  type="button"
                  onClick={() => onOpen(rule)}
                  className="flex min-h-14 w-full items-center gap-4 rounded-sm py-2.5 text-left outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {rule.name}
                      {!rule.is_active && <Badge variant="neutral">Desligada</Badge>}
                    </span>
                    <span className="text-[13px] text-muted-foreground">
                      {[
                        `${daysLabel(rule.weekdays)}, ${clock(rule.start_minute)} às ${clock(rule.end_minute)}`,
                        nameOf(courts, rule.court_id) ?? "Todas as quadras",
                        nameOf(modalities, rule.modality_id),
                        validity(rule),
                        rule.priority > 0 && `Prioridade ${priorityName(rule.priority)}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span className="shrink-0 text-right tabular-nums">
                    {formatMoney(rule.price_cents)}
                    <span className="block text-[13px] text-muted-foreground">por hora</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {rules.length > 1 && (
            <p className="text-muted-foreground text-sm">
              Quando duas regras valem no mesmo horário, ganha a de maior prioridade. No empate,
              ganha a que é só de uma quadra ou de uma modalidade.
            </p>
          )}
        </>
      )}
    </Section>
  );
}

const priorityName = (value: number) =>
  priorities.find(([key]) => key === String(value))?.[1].toLowerCase() ?? value;

function validity({ valid_from: from, valid_until: until }: PricingRule) {
  const short = (date: string) => `${dayMonth(date)}/${date.slice(2, 4)}`;
  if (from && until) return `De ${short(from)} a ${short(until)}`;
  if (from) return `A partir de ${short(from)}`;
  return until && `Até ${short(until)}`;
}
