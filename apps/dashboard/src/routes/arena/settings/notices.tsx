import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, AlertDescription, AlertTitle } from "@quadraai/ui/components/alert";
import { Button } from "@quadraai/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@quadraai/ui/components/native-select";
import { Switch } from "@quadraai/ui/components/switch";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { MailWarningIcon } from "lucide-react";
import { useId, useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type NoticeOption, type NoticeSettings, noticeSettingsQuery } from "@/api/notices";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { applyProblem, FormAlert, FormField } from "@/components/form";
import { SheetForm } from "@/components/sheet-form";
import { Section } from "@/components/shell";
import { LoadError } from "@/components/states";
import { hoursText, optionGroups, optionNames } from "@/lib/notices";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { SettingsLoading } from "./layout";

type Changes = Partial<Pick<NoticeOption, "enabled" | "hours_before" | "note">>;

async function save(tenantId: string, option: NoticeOption, changes: Changes) {
  const { enabled, hours_before, note } = { ...option, ...changes };
  const saved = await call(
    api.PUT("/api/v1/tenants/{tenant_id}/notification-settings/{key}", {
      params: { path: { tenant_id: tenantId, key: option.key } },
      body: { enabled, hours_before, note },
    }),
  );
  queryClient.setQueryData(noticeSettingsQuery(tenantId).queryKey, saved);
}

export function NoticesPage() {
  useTitle("Avisos");
  const arena = useArena();
  const query = useQuery(noticeSettingsQuery(arena.tenant.id));
  const [editing, setEditing] = useState<NoticeOption>();
  if (query.error && !query.data) {
    return <LoadError error={query.error} onRetry={() => query.refetch()} />;
  }
  if (!query.data) return <SettingsLoading />;
  const { options } = query.data;
  return (
    <div className="flex flex-col gap-10">
      <Delivery arena={arena} settings={query.data} />
      {optionGroups.map(({ title, text, items }) => (
        <Section key={title} title={title} detail={text}>
          <ul className="border-rule border-b">
            {items.map(([key, name, detail]) => {
              const option = options.find((item) => item.key === key);
              return (
                option && (
                  <OptionRow
                    key={key}
                    arena={arena}
                    option={option}
                    name={name}
                    detail={detail}
                    onEdit={() => setEditing(option)}
                  />
                )
              );
            })}
          </ul>
        </Section>
      ))}
      {editing && (
        <OptionSheet arena={arena} option={editing} onClose={() => setEditing(undefined)} />
      )}
    </div>
  );
}

/** Para onde vai, ou o que falta para os e-mails saírem. */
function Delivery({ arena, settings }: { arena: Arena; settings: NoticeSettings }) {
  const link = "text-foreground underline underline-offset-4";
  if (!settings.blocker) {
    return (
      <p className="max-w-2xl text-muted-foreground text-sm">
        As respostas dos clientes e os avisos da equipe chegam em{" "}
        <span className="break-words text-foreground">{settings.arena_email}</span>.{" "}
        <Link to={`${arena.base}/configuracoes`} className={cn(link, "whitespace-nowrap")}>
          Trocar o e-mail
        </Link>
      </p>
    );
  }
  const [title, text] = {
    not_in_plan: [
      "Os e-mails não fazem parte do seu plano",
      "Os avisos continuam no sino do painel.",
    ],
    module_off: [
      "Nenhum e-mail está saindo",
      "O módulo Notificações automáticas está desligado. Os avisos continuam no sino do painel.",
    ],
    no_email: [
      "Falta o e-mail da arena",
      "Os clientes respondem para ele, então nada sai enquanto ele não for informado.",
    ],
  }[settings.blocker];
  return (
    <Alert variant="warning">
      <MailWarningIcon />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>
          {text}{" "}
          {settings.blocker === "module_off" && arena.can("modules.manage") && (
            <Link to={`${arena.base}/configuracoes/modulos`} className={link}>
              Ver módulos
            </Link>
          )}
          {settings.blocker === "no_email" && (
            <Link to={`${arena.base}/configuracoes`} className={link}>
              Informar o e-mail
            </Link>
          )}
        </p>
      </AlertDescription>
    </Alert>
  );
}

function OptionRow({
  arena,
  option,
  name,
  detail,
  onEdit,
}: {
  arena: Arena;
  option: NoticeOption;
  name: string;
  detail: string;
  onEdit: () => void;
}) {
  const id = useId();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => save(arena.tenant.id, option, { enabled }),
  });
  const adjustable = option.accepts_note || option.hours_before !== null;
  const adjust = option.hours_before ? "Mudar antecedência e recado" : "Mudar recado";
  return (
    <li className="flex items-start justify-between gap-6 border-rule border-t py-4 text-sm">
      <div className="flex min-w-0 max-w-2xl flex-col gap-1 text-muted-foreground">
        <label htmlFor={id} className="w-fit font-medium text-foreground">
          {name}
        </label>
        <p id={`${id}-detail`}>
          {option.hours_before ? `${hoursText(option.hours_before)} de cada jogo.` : detail}
          {option.locked && " Sempre sai, porque é a prova da reserva."}
        </p>
        {option.note && <p className="break-words">Recado: {option.note}</p>}
        {adjustable && !arena.readOnly && (
          <Button
            type="button"
            variant="link"
            className="h-auto w-fit p-0 font-normal text-foreground underline max-sm:py-2"
            aria-label={`${adjust}: ${name}`}
            onClick={onEdit}
          >
            {adjust}
          </Button>
        )}
        <FormAlert>{toggle.error && asProblem(toggle.error).detail}</FormAlert>
      </div>
      <Switch
        id={id}
        className="mt-0.5"
        aria-describedby={`${id}-detail`}
        checked={toggle.isPending ? toggle.variables : option.enabled}
        disabled={arena.readOnly || option.locked}
        onCheckedChange={(enabled) => !toggle.isPending && toggle.mutate(enabled)}
      />
    </li>
  );
}

const schema = z.object({
  hours_before: z.string(),
  note: z
    .string()
    .trim()
    .max(300, "Use até 300 caracteres.")
    .refine((text) => text.length !== 1, "Escreva pelo menos 2 letras."),
});
const usualHours = [1, 2, 3, 6, 12, 24, 48, 72];

function OptionSheet({
  arena,
  option,
  onClose,
}: {
  arena: Arena;
  option: NoticeOption;
  onClose: () => void;
}) {
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { hours_before: String(option.hours_before ?? ""), note: option.note ?? "" },
  });
  const { errors } = form.formState;
  const submit = form.handleSubmit(async ({ hours_before, note }) => {
    try {
      await save(arena.tenant.id, option, {
        hours_before: hours_before ? Number(hours_before) : null,
        note: note || null,
      });
      onClose();
    } catch (error) {
      applyProblem(error, form.setError, ["hours_before", "note"]);
    }
  });
  const hours = [...new Set([...usualHours, option.hours_before ?? 24])].sort((a, b) => a - b);
  return (
    <SheetForm
      form={form}
      title={optionNames[option.key] ?? "E-mail"}
      description="Vale para os próximos e-mails."
      submitLabel="Salvar"
      readOnly={arena.readOnly}
      onSubmit={submit}
      onClose={onClose}
    >
      {option.hours_before !== null && (
        <FormField label="Quando enviar" error={errors.hours_before?.message}>
          {(control) => (
            <NativeSelect {...form.register("hours_before")} {...control}>
              {hours.map((value) => (
                <NativeSelectOption key={value} value={value}>
                  {hoursText(value)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      )}
      <FormField
        label="Recado da arena"
        hint="Aparece no e-mail, junto dos dados da reserva."
        error={errors.note?.message}
      >
        {(control) => (
          <Textarea
            rows={4}
            placeholder="Chegue 10 minutos antes. O estacionamento é pela rua de trás."
            {...form.register("note")}
            {...control}
          />
        )}
      </FormField>
    </SheetForm>
  );
}
