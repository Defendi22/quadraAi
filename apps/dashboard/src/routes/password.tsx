import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useNavigate } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { AuthHeading } from "@/components/auth-layout";
import { applyProblem, FormAlert, PasswordField, SubmitButton, TextField } from "@/components/form";
import { useLinkToken } from "@/lib/link-token";
import { useTitle } from "@/lib/use-title";

const emailSchema = z.object({ email: z.email("Informe um e-mail válido.") });

export function ForgotPasswordPage() {
  useTitle("Esqueci a senha");
  const [sentTo, setSentTo] = useState<string>();
  const form = useForm({ resolver: zodResolver(emailSchema), defaultValues: { email: "" } });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async (body) => {
    try {
      await call(api.POST("/api/v1/auth/password/forgot", { body }));
      setSentTo(body.email);
    } catch (error) {
      applyProblem(error, form.setError, ["email"]);
    }
  });

  if (sentTo) {
    return (
      <div role="status">
        <AuthHeading title="Confira seu e-mail">
          Se {sentTo} tiver uma conta, enviamos um link para criar uma nova senha. Ele vale por 1
          hora.
        </AuthHeading>
        <Button variant="outline" asChild>
          <Link to="/entrar">Voltar para entrar</Link>
        </Button>
      </div>
    );
  }
  return (
    <>
      <AuthHeading title="Criar uma nova senha">
        Informe seu e-mail e enviaremos um link para você escolher outra senha.
      </AuthHeading>
      <form onSubmit={submit} noValidate>
        <FieldGroup className="gap-5">
          <FormAlert>{errors.root?.message}</FormAlert>
          <TextField
            label="E-mail"
            type="email"
            autoComplete="username"
            autoFocus
            field={form.register("email")}
            error={errors.email?.message}
          />
          <SubmitButton pending={isSubmitting}>Enviar link</SubmitButton>
          <Button variant="link" asChild className="self-start px-0">
            <Link to="/entrar">Voltar para entrar</Link>
          </Button>
        </FieldGroup>
      </form>
    </>
  );
}

const passwordSchema = z.object({
  password: z.string().min(10, "Use pelo menos 10 caracteres."),
});

export function ResetPasswordPage() {
  useTitle("Nova senha");
  const token = useLinkToken();
  const navigate = useNavigate();
  const form = useForm({ resolver: zodResolver(passwordSchema), defaultValues: { password: "" } });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ password }) => {
    try {
      await call(api.POST("/api/v1/auth/password/reset", { body: { token, password } }));
      navigate("/entrar", {
        replace: true,
        state: { notice: "Senha alterada. Entre com a nova senha." },
      });
    } catch (error) {
      applyProblem(error, form.setError, ["password"]);
    }
  });

  if (token.length < 20) return <BrokenLink />;
  return (
    <>
      <AuthHeading title="Escolha a nova senha">
        Ao salvar, sua conta sai de todos os aparelhos em que estava aberta.
      </AuthHeading>
      <form onSubmit={submit} noValidate>
        <FieldGroup className="gap-5">
          <FormAlert>{errors.root?.message}</FormAlert>
          <PasswordField
            label="Nova senha"
            hint="Pelo menos 10 caracteres."
            autoComplete="new-password"
            autoFocus
            field={form.register("password")}
            error={errors.password?.message}
          />
          <SubmitButton pending={isSubmitting}>Salvar senha</SubmitButton>
        </FieldGroup>
      </form>
    </>
  );
}

export function BrokenLink() {
  return (
    <>
      <AuthHeading title="Este link está incompleto">
        Abra de novo o link do e-mail. Se ele continuar sem funcionar, peça outro.
      </AuthHeading>
      <Button variant="outline" asChild>
        <Link to="/esqueci-a-senha">Pedir outro link</Link>
      </Button>
    </>
  );
}
