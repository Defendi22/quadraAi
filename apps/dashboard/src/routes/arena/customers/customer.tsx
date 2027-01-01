import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@quadraai/ui/components/badge";
import { Button } from "@quadraai/ui/components/button";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Textarea } from "@quadraai/ui/components/textarea";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { type Customer, customerChanged, customerQuery, exportCustomer } from "@/api/customers";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { ConfirmButton } from "@/components/confirm";
import { ActionBlock, Block, SaveBar, useEditor } from "@/components/editor";
import {
  applyProblem,
  FormAlert,
  FormField,
  SubmitButton,
  SwitchField,
  TextField,
} from "@/components/form";
import { Facts, Page, Section } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { contactLink, phoneText } from "@/lib/contact";
import { formatDate } from "@/lib/format";
import { saveFile } from "@/lib/save-file";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { ReservationList } from "../reservations/list";

export function NewCustomerPage() {
  const arena = useArena();
  useTitle("Novo cliente");
  const allowed = !arena.readOnly && arena.can("customers.write");
  return (
    <Page title="Novo cliente" back={{ to: `${arena.base}/clientes`, label: "Clientes" }}>
      {allowed ? (
        <CustomerForm arena={arena} />
      ) : (
        <Message title="Você pode consultar, mas não cadastrar">
          {arena.readOnly
            ? "A arena está suspensa e só permite consulta."
            : "Peça a quem administra a arena para incluir isso na sua função."}
        </Message>
      )}
    </Page>
  );
}

export function CustomerPage() {
  const arena = useArena();
  const { customerId = "" } = useParams();
  const from: string = useLocation().state?.from ?? "";
  const query = useQuery(customerQuery(arena.tenant.id, customerId));
  const customer = query.data;
  useTitle(customer?.name ?? "Cliente");
  // Volta para a mesma busca de onde a pessoa saiu.
  const back = { to: `${arena.base}/clientes${from && `?${from}`}`, label: "Clientes" };

  if (query.error && !customer) {
    return <LoadError error={query.error} onRetry={() => query.refetch()} />;
  }
  if (!customer) {
    return (
      <Page title="Cliente" back={back}>
        <div className="flex flex-col gap-6" aria-busy="true">
          <span className="sr-only">Carregando o cliente</span>
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      </Page>
    );
  }
  if (customer.anonymized_at) {
    return (
      <Page title={customer.name} back={back}>
        <Message title="Os dados deste cliente foram apagados">
          Isso aconteceu em {formatDate(customer.anonymized_at)} e não pode ser desfeito.
        </Message>
      </Page>
    );
  }
  const contact = customer.phone && contactLink(customer.phone);
  return (
    <Page
      title={customer.name}
      badge={customer.is_blocked && <Badge variant="neutral">Bloqueado</Badge>}
      summary={`Cadastro de ${formatDate(customer.created_at)}`}
      back={back}
      actions={
        contact && (
          <Button variant="outline" asChild>
            <a href={contact.href} target="_blank" rel="noreferrer">
              {contact.label}
            </a>
          </Button>
        )
      }
    >
      {arena.readOnly || !arena.can("customers.write") ? (
        <>
          <Facts
            items={[
              ["Telefone", phoneText(customer.phone) || "Não informado"],
              ["E-mail", customer.email ?? "Não informado"],
              ["Aceita receber novidades", customer.marketing_consent_at ? "Sim" : "Não"],
              ["Observações", customer.notes ?? "Nenhuma"],
            ]}
          />
          <Exporting arena={arena} customer={customer} />
        </>
      ) : (
        <CustomerForm key={customer.id} arena={arena} customer={customer} />
      )}
      {arena.can("reservations.read") && (
        <Section title="Reservas">
          <ReservationList
            arena={arena}
            filters={{ customer_id: customer.id }}
            empty={<p className="text-muted-foreground text-sm">Ainda não reservou.</p>}
          />
        </Section>
      )}
    </Page>
  );
}

const schema = z.object({
  name: z.string().trim().min(2, "Escreva o nome do cliente.").max(120, "Use até 120 caracteres."),
  phone: z.string().trim(),
  email: z.union([z.literal(""), z.email("Confira o e-mail.")]),
  notes: z.string().trim().max(1000, "Use até 1000 caracteres."),
  marketing_consent: z.boolean(),
});
type Values = z.infer<typeof schema>;

const blank: Values = { name: "", phone: "", email: "", notes: "", marketing_consent: false };
const valuesOf = (customer: Customer): Values => ({
  name: customer.name,
  phone: phoneText(customer.phone),
  email: customer.email ?? "",
  notes: customer.notes ?? "",
  marketing_consent: customer.marketing_consent_at !== null,
});

function CustomerForm({ arena, customer }: { arena: Arena; customer?: Customer }) {
  const navigate = useNavigate();
  const location = useLocation();
  const tenantId = arena.tenant.id;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: customer ? valuesOf(customer) : { ...blank, ...location.state?.prefill },
  });
  const { errors } = form.formState;
  const [takenPhone, setTakenPhone] = useState("");
  const editor = useEditor({
    form,
    record: customer,
    valuesOf,
    createdNotice: "Cliente cadastrado",
    current: async () =>
      customer && queryClient.fetchQuery({ ...customerQuery(tenantId, customer.id), staleTime: 0 }),
  });

  const submit = form.handleSubmit(async ({ phone, email, notes, ...rest }) => {
    const body = { ...rest, phone: phone || null, email: email || null, notes: notes || null };
    setTakenPhone("");
    try {
      if (customer) {
        const saved = await call(
          api.PATCH("/api/v1/tenants/{tenant_id}/customers/{customer_id}", {
            params: { path: { tenant_id: tenantId, customer_id: customer.id } },
            body: { ...body, version: editor.version.current },
          }),
        );
        editor.saved(saved);
        await customerChanged(tenantId, saved);
      } else {
        const saved = await call(
          api.POST("/api/v1/tenants/{tenant_id}/customers", {
            params: { path: { tenant_id: tenantId } },
            body,
          }),
        );
        await customerChanged(tenantId, saved);
        editor.leave();
        navigate(`${arena.base}/clientes/${saved.id}`, { replace: true, state: { created: true } });
      }
    } catch (error) {
      if (asProblem(error).code === "phone_taken") setTakenPhone(phone);
      applyProblem(error, form.setError, ["name", "phone", "email", "notes"]);
    }
  });

  return (
    <>
      <form onSubmit={submit} noValidate>
        <Block title="Contato" text="O telefone identifica o cliente e não se repete na arena.">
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
            hint={
              takenPhone &&
              errors.phone && (
                <Link to={`${arena.base}/clientes?${new URLSearchParams({ busca: takenPhone })}`}>
                  Ver quem usa este telefone
                </Link>
              )
            }
          />
          <TextField
            label="E-mail"
            type="email"
            autoComplete="off"
            field={form.register("email")}
            error={errors.email?.message}
          />
        </Block>
        <Block title="Para a equipe" text="O cliente nunca vê o que está aqui.">
          <FormField label="Observações" error={errors.notes?.message}>
            {(control) => (
              <Textarea
                rows={4}
                placeholder="Joga às terças e prefere a quadra coberta"
                {...form.register("notes")}
                {...control}
              />
            )}
          </FormField>
        </Block>
        <Block title="Divulgação" text="Promoções e avisos que não são de uma reserva.">
          <Controller
            control={form.control}
            name="marketing_consent"
            render={({ field }) => (
              <SwitchField
                label="Aceita receber novidades"
                hint={
                  customer?.marketing_consent_at
                    ? `Aceitou em ${formatDate(customer.marketing_consent_at)}.`
                    : "Ligue só se a pessoa disse que quer receber."
                }
                checked={field.value}
                onCheckedChange={field.onChange}
              />
            )}
          />
        </Block>
        <SaveBar
          form={form}
          editor={editor}
          label={customer ? "Salvar alterações" : "Cadastrar cliente"}
        />
      </form>
      {customer && (
        <>
          <Blocking arena={arena} customer={customer} version={editor.version} />
          <Exporting arena={arena} customer={customer} />
          <Anonymizing
            arena={arena}
            customer={customer}
            version={editor.version}
            onLeave={editor.leave}
          />
        </>
      )}
    </>
  );
}

type ActionProps = {
  arena: Arena;
  customer: Customer;
  /** A mesma versão do formulário: uma ação aqui não pode invalidar o que está sendo digitado. */
  version: { current: number };
};

function Blocking({ arena, customer, version }: ActionProps) {
  const box = useRef<HTMLDivElement>(null);
  const used = useRef(false);
  const block = async (is_blocked: boolean) => {
    const saved = await call(
      api.PATCH("/api/v1/tenants/{tenant_id}/customers/{customer_id}", {
        params: { path: { tenant_id: arena.tenant.id, customer_id: customer.id } },
        body: { is_blocked, version: version.current },
      }),
    );
    version.current = saved.version;
    used.current = true;
    await customerChanged(arena.tenant.id, saved);
  };
  const unblock = useMutation({ mutationFn: () => block(false) });
  // O botão usado some, e o foco passa para o que entrou no lugar.
  // biome-ignore lint/correctness/useExhaustiveDependencies: roda quando a situação muda.
  useEffect(() => {
    if (used.current) box.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [customer.is_blocked]);
  return (
    <ActionBlock
      title="Bloqueio"
      text={
        customer.is_blocked
          ? "Este cliente não pode reservar pela página pública. A equipe ainda pode reservar para ele."
          : "Quem é bloqueado não reserva pela página pública. A equipe ainda pode reservar para a pessoa."
      }
    >
      <FormAlert>{unblock.error && asProblem(unblock.error).detail}</FormAlert>
      <div ref={box}>
        {customer.is_blocked ? (
          <SubmitButton
            type="button"
            variant="outline"
            pending={unblock.isPending}
            onClick={() => unblock.mutate()}
          >
            Desbloquear cliente
          </SubmitButton>
        ) : (
          <ConfirmButton
            label="Bloquear cliente"
            title={`Bloquear ${customer.name}?`}
            text="A pessoa não é avisada. Você pode desbloquear quando quiser."
            confirm="Bloquear"
            run={() => block(true)}
          />
        )}
      </div>
    </ActionBlock>
  );
}

/** Atende quem pede os próprios dados, também com a arena suspensa. */
function Exporting({ arena, customer }: { arena: Arena; customer: Customer }) {
  const [staffOnly, setStaffOnly] = useState(false);
  const download = useMutation({
    mutationFn: async () => {
      const data = await exportCustomer(arena.tenant.id, customer.id, staffOnly);
      const { customerFile } = await import("./customer-file");
      const file = customerFile(data);
      saveFile(file.name, file.html, "text/html;charset=utf-8");
      return data.staff_only_omitted;
    },
  });
  if (!arena.can("customers.export")) return null;
  return (
    <ActionBlock
      title="Cópia dos dados"
      text="Quando a pessoa pedir, baixe um arquivo com o cadastro, as reservas e os horários fixos dela. Ele abre no celular ou no computador, sem programa nenhum."
    >
      <SwitchField
        label="Incluir o que só a equipe vê"
        hint="Observações, motivos de cancelamento e bloqueio. Leia o arquivo antes de enviar."
        checked={staffOnly}
        onCheckedChange={(next) => {
          setStaffOnly(next);
          download.reset();
        }}
      />
      <FormAlert>{download.error && asProblem(download.error).detail}</FormAlert>
      <SubmitButton
        type="button"
        variant="outline"
        pending={download.isPending}
        onClick={() => download.mutate()}
      >
        Baixar dados
      </SubmitButton>
      <p role="status" className="text-muted-foreground empty:hidden">
        {download.isSuccess &&
          (download.data
            ? "Arquivo baixado. Ficou de fora o que só a equipe vê."
            : "Arquivo baixado.")}
      </p>
    </ActionBlock>
  );
}

function Anonymizing({ arena, customer, version, onLeave }: ActionProps & { onLeave: () => void }) {
  const navigate = useNavigate();
  return (
    <ActionBlock
      title="Dados pessoais"
      text="Quando a pessoa pedir, apague o nome, o contato e as observações. Um registro sem identificação continua valendo para os números da arena."
    >
      <ConfirmButton
        label="Apagar dados pessoais"
        title={`Apagar os dados de ${customer.name}?`}
        text="Não dá para desfazer. O cliente some da lista e da busca. Reservas futuras continuam na agenda, sem o nome: cancele antes as que não vão acontecer."
        confirm="Apagar dados"
        run={async () => {
          const saved = await call(
            api.POST("/api/v1/tenants/{tenant_id}/customers/{customer_id}/anonymize", {
              params: { path: { tenant_id: arena.tenant.id, customer_id: customer.id } },
              body: { version: version.current },
            }),
          );
          onLeave();
          await navigate(`${arena.base}/clientes`, { replace: true });
          await customerChanged(arena.tenant.id, saved);
        }}
      />
    </ActionBlock>
  );
}
