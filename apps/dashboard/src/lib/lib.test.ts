import { expect, test, vi } from "vitest";
import { newAttemptKey } from "./attempt-key";
import { arenaHost, formatDate, plural, toSlug } from "./format";
import { safeReturnPath } from "./return-path";

test.each([
  ["Arena São José", "arena-sao-jose"],
  ["  Beach & Tênis 40° ", "beach-tenis-40"],
  ["Um nome muito comprido para caber no limite dele", "um-nome-muito-comprido-para-caber-no-lim"],
  ["!!!", ""],
])("toSlug(%s)", (name, slug) => expect(toSlug(name)).toBe(slug));

test("arenaHost troca só o prefixo do painel", () => {
  expect(arenaHost("alpha", "app.localhost:8080")).toBe("alpha.localhost:8080");
  expect(arenaHost("alpha", "app.plataforma.com.br")).toBe("alpha.plataforma.com.br");
});

test.each([
  ["/platform?busca=x", "/platform?busca=x"],
  ["//site.example", "/"],
  ["/\\site.example", "/"],
  ["/\t/site.example", "/"],
  ["/\n/site.example", "/"],
  ["https://site.example", "/"],
  ["javascript:alert(1)", "/"],
  [null, "/"],
])("safeReturnPath(%s)", (value, path) => expect(safeReturnPath(value)).toBe(path));

test("plural", () => {
  expect(plural(1, "arena", "arenas")).toBe("1 arena");
  expect(plural(0, "arena", "arenas")).toBe("0 arenas");
});

test("data curta", () => expect(formatDate("2026-12-31T15:00:00Z")).toBe("31 dez 2026"));

test("newAttemptKey também funciona sem HTTPS, onde randomUUID não existe", () => {
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array) => bytes.map((_, index) => index),
  });
  expect(newAttemptKey()).toBe("000102030405060708090a0b0c0d0e0f");
  vi.unstubAllGlobals();
});
