import { Button } from "@quadraai/ui/components/button";
import { CheckIcon } from "lucide-react";
import { Link } from "react-router";
import type { SetupStep } from "@/api/settings";
import { Section } from "@/components/shell";
import { useArena } from "../tenant";

const info: Record<SetupStep["key"], { title: string; hint: string; to: string; action: string }> =
  {
    contact: {
      title: "Contato e cidade",
      hint: "O WhatsApp ou telefone e a cidade, para o cliente achar a arena.",
      to: "/configuracoes",
      action: "Preencher",
    },
    modality: {
      title: "Modalidades",
      hint: "O que se joga aqui. Muitas já estão prontas no catálogo.",
      to: "/modalidades",
      action: "Escolher",
    },
    court: {
      title: "Primeira quadra",
      hint: "Uma quadra ativa, com pelo menos uma modalidade.",
      to: "/quadras",
      action: "Cadastrar",
    },
    hours: {
      title: "Horário de funcionamento",
      hint: "Toda arena começa com 08:00 às 22:00, todos os dias. Confira o seu.",
      to: "/configuracoes/horarios",
      action: "Definir",
    },
    price: {
      title: "Preço por hora",
      hint: "O preço base de uma quadra ativa. Noite e fim de semana podem ter outro.",
      to: "/precos",
      action: "Definir",
    },
    branding: {
      title: "Cores e logotipo",
      hint: "A página da arena com a cara da sua marca.",
      to: "/pagina/identidade",
      action: "Escolher",
    },
    publish: {
      title: "Página no ar",
      hint: "Até publicar, quem abre o endereço vê só o nome da arena.",
      to: "/pagina",
      action: "Publicar",
    },
  };

export const stepTitle = (key: SetupStep["key"]) => info[key].title;

/** A API diz o que está pronto e manda só os passos que esta pessoa pode fazer. */
export function SetupChecklist({ steps }: { steps: SetupStep[] }) {
  const { base, readOnly } = useArena();
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);
  if (!next) {
    return (
      <Section title="Sua parte está pronta">
        <p className="text-muted-foreground text-sm">
          A página vai ao ar quando alguém que cuida dela publicar.
        </p>
      </Section>
    );
  }
  return (
    <Section title="Prepare a arena">
      <p className="text-muted-foreground text-sm">
        {done} de {steps.length} {steps.length === 1 ? "passo pronto" : "passos prontos"}. Pode
        parar e voltar quando quiser.
      </p>
      <ol className="flex flex-col border-rule border-b">
        {steps.map((step) => {
          const { title, hint, to, action } = info[step.key];
          return (
            <li
              key={step.key}
              className="flex min-h-16 items-center gap-3 border-rule border-t py-3"
            >
              <span
                aria-hidden="true"
                className={
                  step.done
                    ? "flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                    : "size-6 shrink-0 rounded-full border-2 border-input"
                }
              >
                {step.done && <CheckIcon className="size-3.5" />}
              </span>
              <div className="min-w-0 flex-1 text-sm">
                <h3 className="font-medium">
                  {title}
                  <span className="sr-only">{step.done ? ": pronto" : ": falta fazer"}</span>
                </h3>
                <p className="text-[13px] text-muted-foreground leading-5">{hint}</p>
              </div>
              <Button
                variant={step === next && !readOnly ? "default" : step.done ? "ghost" : "outline"}
                className="shrink-0"
                asChild
              >
                <Link to={base + to} aria-label={`${step.done ? "Rever" : action}: ${title}`}>
                  {step.done || readOnly ? "Rever" : action}
                </Link>
              </Button>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}
