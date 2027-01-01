import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:tls";
import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, test as base, expect, type Page } from "@playwright/test";

const port = process.env.E2E_HTTP_PORT ?? "8090";
const mailUrl = `http://127.0.0.1:${process.env.E2E_MAIL_PORT ?? "8026"}`;
// Trocados para conferir outro ambiente, como o servidor de testes.
const domain = process.env.E2E_BASE_DOMAIN ?? "localhost";
export const PASSWORD = process.env.E2E_PASSWORD ?? "quadra-demo-2027";
export const arenaUrl = (slug: string, path = "/") => `http://${slug}.${domain}:${port}${path}`;

/** Pedido direto ao Nginx. O Node do Windows não resolve *.localhost, então o host vai no cabeçalho. */
export const requestArena = (
  request: APIRequestContext,
  slug: string,
  path = "/",
  headers: Record<string, string> = {},
) =>
  request.get(`http://127.0.0.1:${port}${path}`, {
    headers: { ...headers, Host: `${slug}.${domain}:${port}` },
  });

const httpsPort = process.env.E2E_HTTPS_PORT ?? "8453";
export const ownUrl = (host: string, scheme: "http" | "https" = "http") =>
  `${scheme}://${host}:${scheme === "http" ? port : httpsPort}/`;

/** Faz o que a arena faria no provedor de DNS dela. */
export async function dns(path: string, body: Record<string, unknown>) {
  const admin = `http://127.0.0.1:${process.env.E2E_DNS_PORT ?? "8056"}`;
  const answer = await fetch(`${admin}/${path}`, { method: "POST", body: JSON.stringify(body) });
  expect(answer.ok).toBe(true);
}

/** Os endereços do certificado que o visitante recebe. */
export const certificateNames = (host: string) =>
  new Promise<string | undefined>((resolve, reject) => {
    const socket = connect(
      { port: Number(httpsPort), host: "127.0.0.1", servername: host, rejectUnauthorized: false },
      () => {
        resolve(socket.getPeerCertificate().subjectaltname);
        socket.destroy();
      },
    ).on("error", reject);
  });

/** Toda página é vigiada: erro de script ou recurso barrado pela CSP reprova o teste. */
export const test = base.extend<{ watched: undefined }>({
  watched: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(error.message));
      page.on("console", (message) => {
        // A prévia da página não roda scripts, e o Playwright e o axe tentam pôr os deles lá.
        if (message.text().startsWith("Blocked script execution in 'about:srcdoc'")) return;
        // Sem HTTPS e fora do localhost, o navegador avisa que ignora este cabeçalho.
        if (message.text().startsWith("The Cross-Origin-Opener-Policy header has been ignored"))
          return;
        // O navegador registra toda resposta 4xx/5xx. Elas são conferidas pela tela.
        if (message.type() === "error" && !message.text().startsWith("Failed to load resource"))
          problems.push(message.text());
      });
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
}

/** Código do autenticador (RFC 6238) do Super Admin de exemplo. */
export function totp(now = Date.now()): string {
  const secret =
    process.env.DEMO_TOTP_SECRET ??
    readFileSync(".env", "utf8").match(/^DEMO_TOTP_SECRET=(\w+)/m)?.[1];
  if (!secret) throw new Error("Rode `pnpm setup:dev` antes: falta DEMO_TOTP_SECRET no .env.");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)?.map((byte) => Number.parseInt(byte, 2)) ?? []);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = (digest.at(-1) ?? 0) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

type Mail = {
  Subject: string;
  Text: string;
  HTML: string;
  From: { Name: string };
  ReplyTo: { Address: string }[];
};

/** Os e-mails que chegaram ao Mailpit para alguém, do mais novo para o mais antigo. */
async function mailsTo(to: string, since = 0): Promise<Mail[]> {
  const query = encodeURIComponent(`to:"${to}"`);
  const { messages } = await (await fetch(`${mailUrl}/api/v1/search?query=${query}`)).json();
  const found: Mail[] = [];
  for (const { ID, Created } of messages) {
    if (Date.parse(Created) < since) continue;
    found.push(await (await fetch(`${mailUrl}/api/v1/message/${ID}`)).json());
  }
  return found;
}

/** Espera o e-mail cujo assunto começa assim. */
export async function emailTo(to: string, subject: string): Promise<Mail> {
  let mail: Mail | undefined;
  await expect(async () => {
    mail = (await mailsTo(to)).find((item) => item.Subject.startsWith(subject));
    expect(mail, `${subject} para ${to}`).toBeTruthy();
  }).toPass({ timeout: 20_000 });
  return mail as Mail;
}

/** Espera chegar o e-mail mais novo com um link para `path` e devolve o link. */
export async function linkFromEmail(to: string, path: string, since: number): Promise<string> {
  let link: string | undefined;
  await expect(async () => {
    for (const { Text } of await mailsTo(to, since))
      link ??= Text.match(/https?:\/\/\S+#token=\S+/g)?.find((url) => url.includes(path));
    expect(link).toBeTruthy();
  }).toPass({ timeout: 15_000 });
  return link as string;
}

export async function expectAccessible(page: Page) {
  // No meio de uma transição, o texto está meio transparente e o contraste medido seria falso. As
  // que já começaram terminam, e um botão que volta a ficar ativo durante a medida muda de uma vez.
  const still = await page.evaluateHandle(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((item) => item.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
        .map((item) => item.finished),
    );
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*, ::before, ::after { transition: none !important }");
    document.adoptedStyleSheets.push(sheet);
    return sheet;
  });
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  await still.evaluate((sheet) => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
  });
  expect(violations.map((item) => [item.id, item.nodes.map((node) => node.target)])).toEqual([]);
}

/** Celular pequeno: nada pode criar rolagem para o lado. */
export async function expectFitsPhone(page: Page) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 740 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await expectAccessible(page);
  if (size) await page.setViewportSize(size);
}

// biome-ignore lint/suspicious/noExplicitAny: o roteiro lê só um ou outro campo da resposta.
export type Send = (method: string, path: string, body?: unknown) => Promise<any>;

/** A API do painel com a sessão da pessoa que entrou, para preparar o que o roteiro não testa. */
export async function panelApi(page: Page, slug: string): Promise<Send> {
  await page.waitForURL((url) => !url.pathname.startsWith("/entrar"));
  const access = await page.evaluate(async (arena) => {
    const session = await fetch("/api/v1/auth/refresh", { method: "POST" });
    const { access_token } = await session.json();
    const headers = { Authorization: `Bearer ${access_token}` };
    const me = await (await fetch("/api/v1/me", { headers })).json();
    const { id } = me.tenants.find((item: { slug: string }) => item.slug === arena);
    return { base: `/api/v1/tenants/${id}`, authorization: headers.Authorization };
  }, slug);
  return (method, path, body) =>
    page.evaluate(
      async ({ base, authorization, method, path, body, key }) => {
        const answer = await fetch(`${base}${path}`, {
          method,
          headers: {
            Authorization: authorization,
            "Content-Type": "application/json",
            "Idempotency-Key": key,
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });
        const text = await answer.text();
        if (!answer.ok) throw new Error(`${method} ${path}: ${text}`);
        return text ? JSON.parse(text) : null;
      },
      { ...access, method, path, body, key: randomUUID() },
    );
}

/** Uma quadra só do roteiro, das 8h às 22h, com uma modalidade própria. */
export async function createCourt(send: Send, name: string, modalityId?: string) {
  const modality: string =
    modalityId ?? (await send("POST", "/modalities", { name: `Jogo ${name}` })).id;
  const { id } = await send("POST", "/courts", {
    name,
    modality_ids: [modality],
    base_price_cents: 9000,
  });
  const ranges = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    open_minute: 480,
    close_minute: 1320,
  }));
  await send("PUT", `/operating-hours/courts/${id}`, { version: 0, ranges });
  return { id: id as string, modality };
}
