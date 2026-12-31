import { zodResolver } from "@hookform/resolvers/zod";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@quadraai/ui/components/alert-dialog";
import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { Textarea } from "@quadraai/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@quadraai/ui/components/toggle-group";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { z } from "zod";
import { type Court, courtsQuery, refreshCourts } from "@/api/arena";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import {
  applyProblem,
  Choice,
  FormAlert,
  FormField,
  MoneyField,
  SubmitButton,
  SwitchField,
  TextField,
} from "@/components/form";
import { Page } from "@/components/shell";
import { LoadError, Message } from "@/components/states";
import { UnsavedGuard } from "@/components/unsaved";
import { moneyText, parseMoney } from "@/lib/money";
import { useTitle } from "@/lib/use-title";
import { type Arena, useArena } from "../../tenant";
import { courtRoom, statusLabels } from "./courts";
import { Features } from "./features";
import { Modalities } from "./modalities";
import { Photos } from "./photos";

const courtsOf = (arena: Arena) => ({ to: `${arena.base}/quadras`, label: "Quadras" });

export function NewCourtPage() {
  const arena = useArena();
  useTitle("Nova quadra");
  if (arena.readOnly) {
    return (
      <Page title="Nova quadra" back={courtsOf(arena)}>
        <Message title="A arena está suspensa">
          Você pode consultar as quadras, mas não criar outra.
        </Message>
      </Page>
    );
  }
  return (
    <Page title="Nova quadra" back={courtsOf(arena)}>
      <CourtForm arena={arena} />
    </Page>
  );
}

export function CourtPage() {
  const arena = useArena();
  const { courtId } = useParams();
  const courts = useQuery(courtsQuery(arena.tenant.id));
  const court = courts.data?.find((item) => item.id === courtId);
  useTitle(court?.name ?? "Quadra");
  const place = courtsOf(arena);

  if (courts.error && !courts.data) {
    return <LoadError error={courts.error} onRetry={() => courts.refetch()} />;
  }
  if (!courts.data) {
    return (
      <Page title="Quadra" back={place}>
        <div className="flex flex-col gap-6" aria-busy="true">
          <span className="sr-only">Carregando a quadra</span>
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      </Page>
    );
  }
  if (!court) {
    return (
      <Message
        title="Esta quadra não existe mais"
        action={
          <Button variant="outline" asChild>
            <Link to={place.to}>Ver as quadras</Link>
          </Button>
        }
      >
        Ela pode ter sido arquivada por outra pessoa da equipe.
      </Message>
    );
  }
  return (
    <Page title={court.name} back={place}>
      <CourtForm key={court.id} arena={arena} court={court} />
      {!arena.readOnly && <Archive arena={arena} court={court} />}
    </Page>
  );
}

const schema = z.object({
  name: z.string().trim().min(1, "Dê um nome à quadra.").max(60, "Use até 60 caracteres."),
  description: z.string().trim().max(600, "Use até 600 caracteres."),
  capacity: z
    .string()
    .trim()
    .refine((text) => text === "" || (/^\d+$/.test(text) && +text >= 1 && +text <= 1000), {
      message: "Use um número de 1 a 1000, ou deixe em branco.",
    }),
  base_price: z.string().refine((text) => text.trim() === "" || parseMoney(text) !== null, {
    message: "Escreva um valor como 120 ou 120,50.",
  }),
  status: z.enum(["active", "maintenance", "inactive"]),
  is_covered: z.boolean(),
  has_lighting: z.boolean(),
  features: z.array(z.string()),
  modality_ids: z.array(z.string()),
  media_ids: z.array(z.string()),
});
type Values = z.infer<typeof schema>;

const valuesOf = (court: Court): Values => ({
  name: court.name,
  description: court.description ?? "",
  capacity: court.capacity?.toString() ?? "",
  base_price: court.base_price_cents > 0 ? moneyText(court.base_price_cents) : "",
  status: court.status,
  is_covered: court.is_covered,
  has_lighting: court.has_lighting,
  features: court.features,
  modality_ids: court.modality_ids,
  media_ids: court.media_ids,
});

const empty = (status: Court["status"]): Values => ({
  name: "",
  description: "",
  capacity: "",
  base_price: "",
  status,
  is_covered: false,
  has_lighting: false,
  features: [],
  modality_ids: [],
  media_ids: [],
});

function CourtForm({ arena, court }: { arena: Arena; court?: Court }) {
  const navigate = useNavigate();
  const created: boolean = useLocation().state?.created ?? false;
  const { full } = courtRoom(arena);
  // A versão que a pessoa está vendo. Uma mudança feita por outra não entra aqui sozinha.
  const version = useRef(court?.version ?? 0);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: court ? valuesOf(court) : empty(full ? "inactive" : "active"),
  });
  const { errors, isSubmitting, isDirty } = form.formState;
  const [notice, setNotice] = useState(created ? "Quadra criada" : "");
  const leaving = useRef(false);
  const dirty = useRef(false);
  dirty.current = isDirty;
  const shouldAsk = useCallback(() => dirty.current && !leaving.current, []);
  const conflict = errors.root?.type === "version_conflict";

  const adopt = (saved: Court) => {
    version.current = saved.version;
    form.reset(valuesOf(saved));
  };
  const reload = async () => {
    const fresh = await queryClient.fetchQuery({ ...courtsQuery(arena.tenant.id), staleTime: 0 });
    const current = fresh.find((item) => item.id === court?.id);
    if (current) adopt(current);
  };

  const submit = form.handleSubmit(async ({ capacity, base_price, description, ...rest }) => {
    const body = {
      ...rest,
      description: description || null,
      capacity: capacity ? Number(capacity) : null,
      base_price_cents: parseMoney(base_price) ?? 0,
    };
    const path = { tenant_id: arena.tenant.id };
    try {
      if (court) {
        const saved = await call(
          api.PATCH("/api/v1/tenants/{tenant_id}/courts/{court_id}", {
            params: { path: { ...path, court_id: court.id } },
            body: { ...body, version: version.current },
          }),
        );
        adopt(saved);
        setNotice("Salvo");
        await refreshCourts(arena.tenant.id);
      } else {
        const saved = await call(
          api.POST("/api/v1/tenants/{tenant_id}/courts", { params: { path }, body }),
        );
        await refreshCourts(arena.tenant.id);
        leaving.current = true;
        navigate(`${arena.base}/quadras/${saved.id}`, {
          replace: true,
          state: { created: true },
        });
      }
    } catch (error) {
      const problem = asProblem(error);
      if (problem.fields.base_price_cents) {
        form.setError("base_price", { message: problem.fields.base_price_cents });
      } else if (problem.code === "version_conflict") {
        form.setError("root", { type: problem.code, message: problem.detail });
      } else {
        applyProblem(error, form.setError, ["name", "description", "capacity", "media_ids"]);
      }
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <UnsavedGuard when={shouldAsk} />
      <fieldset disabled={arena.readOnly} className="flex min-w-0 flex-col">
        <Block title="Identificação" text="Como a quadra aparece na agenda e na página pública.">
          <TextField
            label="Nome"
            autoComplete="off"
            placeholder="Quadra 1"
            field={form.register("name")}
            error={errors.name?.message}
          />
          <FormField label="Descrição" error={errors.description?.message}>
            {(control) => (
              <Textarea
                rows={3}
                placeholder="Areia fina, medidas oficiais e rede regulável"
                {...form.register("description")}
                {...control}
              />
            )}
          </FormField>
          <Controller
            control={form.control}
            name="status"
            render={({ field }) => (
              <Choice
                label="Situação"
                hint={
                  full && court?.status !== "active"
                    ? "O plano já está no limite de quadras ativas. Desative outra para ativar esta."
                    : "Em manutenção ou desativada, a quadra não recebe reservas novas."
                }
              >
                {(ids) => (
                  <ToggleGroup
                    {...ids}
                    type="single"
                    variant="outline"
                    spacing={1}
                    className="flex-wrap"
                    value={field.value}
                    onValueChange={(next) => next && field.onChange(next)}
                  >
                    {Object.entries(statusLabels).map(([value, label]) => (
                      <ToggleGroupItem
                        key={value}
                        value={value}
                        disabled={value === "active" && full && court?.status !== "active"}
                      >
                        {label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                )}
              </Choice>
            )}
          />
        </Block>

        <Block
          title="Modalidades"
          text="O que se joga aqui. O cliente filtra as quadras por modalidade."
        >
          <Controller
            control={form.control}
            name="modality_ids"
            render={({ field }) => (
              <Modalities arena={arena} value={field.value} onChange={field.onChange} />
            )}
          />
        </Block>

        <Block title="Preço" text="Vale em todo horário que não tem uma regra própria.">
          <MoneyField
            label="Preço base"
            suffix="por hora"
            placeholder="120,00"
            hint={
              <>
                Noite, fim de semana ou modalidade com outro valor ficam em{" "}
                <Link
                  to={`${arena.base}/precos${court ? `?quadra=${court.id}` : ""}`}
                  className="underline underline-offset-4"
                >
                  Preços
                </Link>
                .
              </>
            }
            field={form.register("base_price")}
            error={errors.base_price?.message}
          />
        </Block>

        <Block title="Características" text="Ajudam o cliente a escolher.">
          <div className="flex flex-col gap-1">
            <Controller
              control={form.control}
              name="is_covered"
              render={({ field }) => (
                <SwitchField
                  label="Quadra coberta"
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            <Controller
              control={form.control}
              name="has_lighting"
              render={({ field }) => (
                <SwitchField
                  label="Iluminação para jogar à noite"
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
              )}
            />
          </div>
          <div className="max-w-48">
            <TextField
              label="Capacidade de pessoas"
              inputMode="numeric"
              autoComplete="off"
              placeholder="14"
              field={form.register("capacity")}
              error={errors.capacity?.message}
            />
          </div>
          <Controller
            control={form.control}
            name="features"
            render={({ field }) => <Features value={field.value} onChange={field.onChange} />}
          />
        </Block>

        <Block title="Fotos" text="A primeira foto é a capa da quadra.">
          <Controller
            control={form.control}
            name="media_ids"
            render={({ field }) => (
              <Photos
                tenantId={arena.tenant.id}
                value={field.value}
                onChange={field.onChange}
                disabled={arena.readOnly}
              />
            )}
          />
          <FormAlert>{errors.media_ids?.message}</FormAlert>
        </Block>
      </fieldset>

      {!arena.readOnly && (
        <div className="sticky bottom-0 z-2 -mx-4 flex flex-col gap-3 border-t bg-background px-4 py-3 sm:-mx-6 sm:px-6">
          <FormAlert>{errors.root?.message}</FormAlert>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span role="status" className="mr-auto text-muted-foreground text-sm">
              {isDirty ? "Alterações não salvas" : notice}
            </span>
            {conflict && (
              <Button type="button" variant="outline" onClick={reload}>
                Descartar e ver a versão atual
              </Button>
            )}
            <SubmitButton pending={isSubmitting}>
              {court ? "Salvar alterações" : "Criar quadra"}
            </SubmitButton>
          </div>
        </div>
      )}
    </form>
  );
}

/** Título e explicação de um lado, campos do outro. No celular, um sobre o outro. */
function Block({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-4 border-rule py-7 first:pt-0 not-last:border-b lg:grid-cols-[240px_minmax(0,36rem)]">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-base">{title}</h2>
        <p className="text-muted-foreground text-sm">{text}</p>
      </div>
      <FieldGroup className="gap-5">{children}</FieldGroup>
    </section>
  );
}

function Archive({ arena, court }: { arena: Arena; court: Court }) {
  const navigate = useNavigate();
  const archive = useMutation({
    mutationFn: () =>
      call(
        api.POST("/api/v1/tenants/{tenant_id}/courts/{court_id}/archive", {
          params: { path: { tenant_id: arena.tenant.id, court_id: court.id } },
        }),
      ),
    onSuccess: async () => {
      await navigate(`${arena.base}/quadras`, { replace: true });
      await refreshCourts(arena.tenant.id);
    },
  });
  return (
    <section className="grid gap-x-10 gap-y-4 border-rule border-t pt-7 lg:grid-cols-[240px_minmax(0,36rem)]">
      <h2 className="font-semibold text-base">Arquivar</h2>
      <div className="flex flex-col items-start gap-4 text-sm">
        <p className="text-muted-foreground">
          A quadra sai das listas, da agenda e da página pública, e libera uma vaga no plano. O
          histórico continua guardado.
        </p>
        <AlertDialog onOpenChange={() => archive.reset()}>
          <AlertDialogTrigger asChild>
            <Button variant="outline" className="text-destructive hover:text-destructive">
              Arquivar quadra
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Arquivar {court.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Não dá para desfazer pelo painel. Para uma pausa, use a situação “Em manutenção”.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <FormAlert>{archive.error && asProblem(archive.error).detail}</FormAlert>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <SubmitButton
                type="button"
                variant="destructive"
                pending={archive.isPending}
                onClick={() => archive.mutate()}
              >
                Arquivar {court.name}
              </SubmitButton>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </section>
  );
}
