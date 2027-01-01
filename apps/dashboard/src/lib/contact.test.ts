import { expect, test } from "vitest";
import { contactLink, parsePosition, phoneText, socialUrl } from "./contact";
import { duration, rangeMinutes, rangeText } from "./week";

test("telefone brasileiro aparece formatado, e o de fora fica como está", () => {
  expect(phoneText("+5511987654321")).toBe("(11) 98765-4321");
  expect(phoneText("+551134567890")).toBe("(11) 3456-7890");
  expect(phoneText("+351912345678")).toBe("+351912345678");
  expect(phoneText(null)).toBe("");
});

test.each([
  ["instagram", "@arena", "https://instagram.com/arena"],
  ["tiktok", "arena", "https://tiktok.com/@arena"],
  ["facebook", "facebook.com/arena", "https://facebook.com/arena"],
  ["x", "http://x.com/arena", "https://x.com/arena"],
  ["youtube", "  ", null],
] as const)("socialUrl(%s, %s)", (network, text, url) =>
  expect(socialUrl(network, text)).toBe(url),
);

test.each([
  ["-23.5505, -46.6333", { latitude: "-23.550500", longitude: "-46.633300" }],
  ["-23.55051234567 -46.6", { latitude: "-23.550512", longitude: "-46.600000" }],
  ["-23,5505", null],
  ["95.1, 10", null],
  ["10, 190", null],
  ["", null],
])("parsePosition(%s)", (text, place) => expect(parsePosition(text)).toEqual(place));

test("horário que fecha antes de abrir termina no dia seguinte", () => {
  expect(rangeMinutes({ open: "18:00", close: "02:00" })).toEqual({
    open_minute: 1080,
    close_minute: 1560,
  });
  expect(rangeText({ open_minute: 1080, close_minute: 1560 })).toEqual({
    open: "18:00",
    close: "02:00",
  });
});

test("duration", () => {
  expect([45, 60, 90, 1440, 2880].map(duration)).toEqual([
    "45 min",
    "1h",
    "1h30",
    "1 dia",
    "2 dias",
  ]);
});

test("celular abre o WhatsApp, e fixo liga", () => {
  expect(contactLink("+5511987654321").href).toBe("https://wa.me/5511987654321");
  expect(contactLink("+551133334444")).toEqual({ href: "tel:+551133334444", label: "Ligar" });
  expect(contactLink("+351912345678").href).toBe("https://wa.me/351912345678");
});
