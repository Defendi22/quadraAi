import { zodResolver } from "@hookform/resolvers/zod";
import type { Schemas } from "@quadraai/types";
import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import { Skeleton } from "@quadraai/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Link, useNavigate } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { AuthHeading } from "@/components/auth-layout";
import { applyProblem, FormAlert, PasswordField, SubmitButton, TextField } from "@/components/form";
import { useLinkToken } from "@/lib/link-token";
import { useTitle } from "@/lib/use-title";

export function InvitationPage() {
  useTitle("Convite");
  const token = useLinkToken();
  const preview = useQuery({
    queryKey: ["invitation", token],
    queryFn: () => call(api.POST("/api/v1/auth/invitations/preview", { body: { token } })),
    enabled: token.length >= 20,
    staleTime: Number.POSITIVE_INFINITY,
  });

  if (token.length < 20 || preview.error) {
    const problem = preview.error && asProblem(preview.error);
    const temporary = problem && (problem.status === 0 || problem.status >= 500);
    return (
      <div role="alert">
        <AuthHeading
          title={temporary ? "Não foi possível abrir o convite" : "Este convite não vale mais"}
        >
          {temporary
            ? problem.detail
            : "O link expirou, já foi usado ou veio incompleto. Peça um novo convite a quem administra a arena."}
        </AuthHeading>
        {temporary ? (
          <Button variant="outline" onClick={() => preview.refetch()}>
            Tentar de novo
          </Button>
        ) : (
          <Button variant="outline" asChild>
            <Link to="/entrar">Já tenho conta</Link>
          </Button>
        )}
      </div>
    );
  }
  if (!preview.data) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <span className="sr-only">Abrindo o convite</span>
        <Skeleton className="h-7 w-3/4" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  return <AcceptForm token={token} invitation={preview.data} />;
}

const newAccount = z.object({
  name: z.string().trim().min(2, "Informe seu nome."),
  password: z.string().min(10, "Use pelo menos 10 caracteres."),
});
const existingAccount = z.object({
  name: z.string(),
  password: z.string().min(1, "Informe sua senha."),
});

function AcceptForm({
  token,
  invitation,
}: {
  token: string;
  invitation: Schemas["InvitationPreviewOutput"];
}) {
  const navigate = useNavigate();
  const known = invitation.has_account;
  const form = useForm({
    resolver: zodResolver(known ? existingAccount : newAccount),
    defaultValues: { name: "", password: "" },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ name, password }) => {
    try {
      await call(
        api.POST("/api/v1/auth/invitations/accept", {
          body: { token, password, name: known ? null : name },
        }),
      );
      navigate("/entrar", {
        replace: true,
        state: { notice: `Convite aceito. Entre para abrir ${invitation.tenant_name}.` },
      });
    } catch (error) {
      applyProblem(error, form.setError, ["name", "password"]);
    }
  });

  return (
    <>
      <AuthHeading title={`Convite para ${invitation.tenant_name}`}>
        {known
          ? `Você já tem uma conta com ${invitation.email}. Confirme sua senha para aceitar.`
          : `Crie sua conta com ${invitation.email} para começar.`}
      </AuthHeading>
      <form onSubmit={submit} noValidate>
        <input type="hidden" autoComplete="username" value={invitation.email} readOnly />
        <FieldGroup className="gap-5">
          <FormAlert>{errors.root?.message}</FormAlert>
          {!known && (
            <TextField
              label="Seu nome"
              autoComplete="name"
              autoFocus
              field={form.register("name")}
              error={errors.name?.message}
            />
          )}
          <PasswordField
            label={known ? "Senha" : "Crie uma senha"}
            hint={known ? undefined : "Pelo menos 10 caracteres."}
            autoComplete={known ? "current-password" : "new-password"}
            autoFocus={known}
            field={form.register("password")}
            error={errors.password?.message}
          />
          <SubmitButton pending={isSubmitting}>
            {known ? "Aceitar convite" : "Criar conta e aceitar"}
          </SubmitButton>
        </FieldGroup>
      </form>
    </>
  );
}
