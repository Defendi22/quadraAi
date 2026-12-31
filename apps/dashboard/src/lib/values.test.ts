import { expect, test } from "vitest";
import { formatMoney, moneyText, parseMoney, shortMoney } from "./money";
import {
  addDays,
  clock,
  clockIn,
  daysLabel,
  endAfter,
  instantIn,
  isDate,
  mondayOf,
  parseClock,
  todayIn,
} from "./week";

test.each([
  ["120", 12000],
  ["120,5", 12050],
  ["R$ 1.250,90", 125090],
  ["120.50", 12050],
  ["1.250", 125000],
  ["0", 0],
  ["19,99", 1999],
  ["", null],
  ["-10", null],
  ["12,345", null],
  ["1.25.0", null],
  ["cem", null],
])("parseMoney(%s)", (text, cents) => expect(parseMoney(text)).toBe(cents));

test("dinheiro na tela", () => {
  expect(formatMoney(12050)).toBe("R$\u00a0120,50");
  expect(shortMoney(14000)).toBe("R$\u00a0140");
  expect(shortMoney(14050)).toBe("R$\u00a0140,50");
  expect(parseMoney(moneyText(125090))).toBe(125090);
});

test("semana começa na segunda, inclusive no domingo e na virada do ano", () => {
  expect(mondayOf("2026-12-31")).toBe("2026-12-28");
  expect(mondayOf("2027-01-03")).toBe("2026-12-28");
  expect(mondayOf("2026-12-28")).toBe("2026-12-28");
  expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
  expect(isDate("2026-13-40")).toBe(false);
});

test.each([
  [[1, 2, 3, 4, 5], "Seg a sex"],
  [[0, 6], "Sáb e dom"],
  [[0, 5, 6], "Sex a dom"],
  [[1, 3, 5], "Seg, qua e sex"],
  [[0, 1, 2, 3, 4, 5, 6], "Todos os dias"],
  [[2], "Ter"],
])("daysLabel(%j)", (days, label) => expect(daysLabel(days)).toBe(label));

test("fim à meia-noite ou depois é do dia seguinte", () => {
  expect(endAfter(1080, 0)).toBe(1440);
  expect(endAfter(1320, 60)).toBe(1500);
  expect(endAfter(480, 720)).toBe(720);
  expect(clock(1500)).toBe("01:00");
  expect(parseClock("18:30")).toBe(1110);
  expect(parseClock("25:00")).toBeNull();
});

test("a hora é a do relógio da arena", () => {
  expect(instantIn("America/Sao_Paulo", "2026-12-31", 1140)).toBe("2026-12-31T22:00:00.000Z");
  expect(instantIn("America/Manaus", "2026-12-31", 1140)).toBe("2026-12-31T23:00:00.000Z");
  // Véspera do fim do horário de verão de 2018 em São Paulo, ainda em UTC-2.
  expect(instantIn("America/Sao_Paulo", "2018-02-17", 1200)).toBe("2018-02-17T22:00:00.000Z");
  expect(clockIn("America/Manaus", "2026-12-31T23:00:00Z")).toBe("19:00");
  expect(todayIn("America/Sao_Paulo", new Date("2027-01-01T01:00:00Z"))).toBe("2026-12-31");
});
