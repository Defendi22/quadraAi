import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@quadraai/ui/components/button";
import { FieldGroup } from "@quadraai/ui/components/field";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@quadraai/ui/components/input-otp";
import { REGEXP_ONLY_DIGITS } from "input-otp";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { z } from "zod";
import { api, call } from "@/api/client";
import { asProblem } from "@/api/problem";
import { queryClient } from "@/api/queries";
import { openSession, useSessionStatus } from "@/api/session";
import { AuthHeading } from "@/components/auth-layout";
import {
  applyProblem,
  FormAlert,
  FormField,
  PasswordField,
  SubmitButton,
  TextField,
} from "@/components/form";
import { safeReturnPath } from "@/lib/return-path";
import { useTitle } from "@/lib/use-title";

const schema = z.object({
  email: z.email("Informe um e-mail válido."),
  password: z.string().min(1, "Informe sua senha."),
});
type Values = z.infer<typeof schema>;

export function LoginPage() {
  useTitle("Entrar");
  const status = useSessionStatus();
  const navigate = useNavigate();
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const target = safeReturnPath(useSearchParams()[0].get("voltar"));
  const [challenge, setChallenge] = useState<string>();

  const enter = (tokens: { access_token: string; expires_in: number }) => {
    queryClient.clear();
    openSession(tokens);
    navigate(target, { replace: true });
  };

  if (status === "in") return <Navigate to={target} replace />;
  if (challenge) {
    return (
      <TotpStep challenge={challenge} onDone={enter} onRestart={() => setChallenge(undefined)} />
    );
  }
  return <PasswordStep notice={notice} onDone={enter} onChallenge={setChallenge} />;
}

function PasswordStep({
  notice,
  onDone,
  onChallenge,
}: {
  notice?: string;
  onDone: (tokens: { access_token: string; expires_in: number }) => void;
  onChallenge: (challenge: string) => void;
}) {
  const form = useForm<Values>({ resolver: zodResolver(schema) });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async (body) => {
    try {
      const result = await call(api.POST("/api/v1/auth/login", { body }));
      if (result.mfa_challenge) onChallenge(result.mfa_challenge);
      else if (result.access_token)
        onDone({ access_token: result.access_token, expires_in: result.expires_in ?? 0 });
    } catch (error) {
      applyProblem(error, form.setError, ["email"]);
    }
  });

  return (
    <>
      <AuthHeading title="Entrar no painel">
        {notice ?? "Use o e-mail em que você recebeu o convite."}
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
          <PasswordField
            label="Senha"
            autoComplete="current-password"
            field={form.register("password")}
            error={errors.password?.message}
          />
          <SubmitButton pending={isSubmitting}>Entrar</SubmitButton>
          <Button variant="link" asChild className="self-start px-0">
            <Link to="/esqueci-a-senha">Esqueci a senha</Link>
          </Button>
        </FieldGroup>
      </form>
    </>
  );
}

function TotpStep({
  challenge,
  onDone,
  onRestart,
}: {
  challenge: string;
  onDone: (tokens: { access_token: string; expires_in: number }) => void;
  onRestart: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  const verify = async (value: string) => {
    if (pending) return;
    if (value.length < 6) {
      setError("Digite os 6 números.");
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      onDone(await call(api.POST("/api/v1/auth/login/totp", { body: { challenge, code: value } })));
    } catch (cause) {
      setError(asProblem(cause).detail);
      setCode("");
      setPending(false);
    }
  };

  return (
    <>
      <AuthHeading title="Confirme com o código">
        Abra seu aplicativo autenticador e digite os 6 números que aparecem para o QuadraAI.
      </AuthHeading>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          verify(code);
        }}
      >
        <FieldGroup className="gap-5">
          <FormField label="Código de 6 números" error={error}>
            {(control) => (
              <InputOTP
                {...control}
                maxLength={6}
                pattern={REGEXP_ONLY_DIGITS}
                autoComplete="one-time-code"
                autoFocus
                value={code}
                onChange={setCode}
                onComplete={verify}
              >
                <InputOTPGroup>
                  {[0, 1, 2, 3, 4, 5].map((index) => (
                    <InputOTPSlot
                      key={index}
                      index={index}
                      aria-invalid={error ? true : undefined}
                    />
                  ))}
                </InputOTPGroup>
              </InputOTP>
            )}
          </FormField>
          <SubmitButton pending={pending}>Confirmar</SubmitButton>
          <Button type="button" variant="link" className="self-start px-0" onClick={onRestart}>
            Entrar com outra conta
          </Button>
        </FieldGroup>
      </form>
    </>
  );
}
