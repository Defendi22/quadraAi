import type { Schemas } from "@quadraai/types";
import { plural } from "./format";
import { duration } from "./week";

/** As regras de reserva como a arena as lê, na tela de configuração e no histórico. */
export type Rules = Schemas["BookingRulesFields"];
export type RuleKey = keyof Rules;
type Rule = {
  key: RuleKey;
  label: string;
  hint?: string;
  options: number[];
  text: (n: number) => string;
};

const zero = (label: string) => (minutes: number) => (minutes === 0 ? label : duration(minutes));
const before = (minutes: number) =>
  minutes === 0 ? "Até a hora do jogo" : `Até ${duration(minutes)} antes`;
const changes = [0, 60, 120, 180, 360, 720, 1440, 2880, 4320, 10080];

export const ruleBlocks: { title: string; text: string; rules: Rule[] }[] = [
  {
    title: "Duração",
    text: "Quanto tempo o cliente pode reservar de uma vez.",
    rules: [
      {
        key: "min_duration_minutes",
        label: "Duração mínima",
        options: [30, 45, 60, 90, 120],
        text: duration,
      },
      {
        key: "max_duration_minutes",
        label: "Duração máxima",
        options: [60, 90, 120, 180, 240, 300, 360, 480],
        text: duration,
      },
      {
        key: "duration_step_minutes",
        label: "Aumenta de",
        hint: "Com 30 min, dá para reservar 1h, 1h30, 2h.",
        options: [15, 30, 60],
        text: (n) => `${duration(n)} em ${duration(n)}`,
      },
    ],
  },
  {
    title: "Início do jogo",
    text: "Os horários oferecidos na agenda.",
    rules: [
      {
        key: "start_step_minutes",
        label: "Começa a cada",
        options: [15, 30, 60, 90, 120],
        text: duration,
      },
      {
        key: "buffer_minutes",
        label: "Intervalo entre reservas",
        hint: "Tempo livre para limpar ou arrumar a quadra.",
        options: [0, 5, 10, 15, 30, 60],
        text: zero("Sem intervalo"),
      },
      {
        key: "late_tolerance_minutes",
        label: "Tolerância de atraso",
        options: [0, 5, 10, 15, 20, 30],
        text: zero("Sem tolerância"),
      },
    ],
  },
  {
    title: "Antecedência",
    text: "Quando o cliente pode reservar pela página.",
    rules: [
      {
        key: "min_advance_minutes",
        label: "Antecedência mínima",
        options: [0, 30, 60, 120, 180, 360, 720, 1440, 2880],
        text: (n) => (n === 0 ? "Até a hora do jogo" : `${duration(n)} antes`),
      },
      {
        key: "max_advance_days",
        label: "Antecedência máxima",
        options: [7, 14, 15, 30, 45, 60, 90, 180, 365],
        text: (n) => plural(n, "dia antes", "dias antes"),
      },
      {
        key: "max_open_per_customer",
        label: "Reservas futuras por cliente",
        options: [1, 2, 3, 4, 5, 10, 20],
        text: (n) => `Até ${n}`,
      },
    ],
  },
  {
    title: "Confirmação",
    text: "O que acontece quando o cliente pede um horário.",
    rules: [
      {
        key: "requires_approval",
        label: "A reserva é confirmada",
        options: [0, 1],
        text: (n) => (n ? "Depois que a equipe aprovar" : "Na hora"),
      },
      {
        key: "approval_timeout_minutes",
        label: "Prazo para a equipe responder",
        hint: "Só vale quando há aprovação. Depois do prazo, o horário volta a ficar livre.",
        options: [30, 60, 120, 360, 720, 1440, 2880],
        text: duration,
      },
    ],
  },
  {
    title: "Mudanças pelo cliente",
    text: "Até quando ele cancela ou remarca sem falar com a arena.",
    rules: [
      { key: "cancel_until_minutes", label: "Cancelar", options: changes, text: before },
      { key: "reschedule_until_minutes", label: "Remarcar", options: changes, text: before },
      {
        key: "max_reschedules",
        label: "Quantas vezes pode remarcar",
        options: [0, 1, 2, 3, 5],
        text: (n) => (n === 0 ? "Nenhuma" : plural(n, "vez", "vezes")),
      },
    ],
  },
];
export const ruleKeys = ruleBlocks.flatMap((block) => block.rules.map((rule) => rule.key));
