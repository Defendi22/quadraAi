import type { Browser, Page } from "@playwright/test";
import {
  arenaUrl,
  createCourt,
  expect,
  expectAccessible,
  expectFitsPhone,
  login,
  panelApi,
  type Send,
  test,
} from "./support";

// Este roteiro publica a página da Arena Alpha e deixa a reserva online ligada.
// A conta da dona já entra em muitos roteiros, e a API limita as entradas por conta.
const admin = "ana@quadraai.example.com";
const site = (path = "/") => arenaUrl("arenaalpha", path);
const stamp = () => String(Date.now()).slice(-5);
const phone = () => `(11) 96${stamp().slice(0, 3)}-${String(Math.random()).slice(2, 6)}`;
const day = (ahead: number) =>
  new Date(Date.now() + ahead * 86_400_000).toLocaleDateString("sv-SE", {
    timeZone: "America/Sao_Paulo",
  });

// Uma entrada só no painel para os quatro testes.
let panel: Page;
let send: Send;
test.beforeAll(async ({ browser, baseURL }) => {
  panel = await (await browser.newContext({ baseURL, locale: "pt-BR" })).newPage();
  await login(panel, admin);
  send = await panelApi(panel, "arenaalpha");
  const settings = await send("GET", "/settings");
  await send("PUT", "/settings", {
    version: settings.version,
    name: "Arena Alpha",
    timezone: "America/Sao_Paulo",
    whatsapp: "(19) 98765-4321",
    address_line: "Rua das Quadras, 100",
    city: "Campinas",
    state: "SP",
  });
  const money = await send("GET", "/payment-settings");
  await send("PUT", "/payment-settings", {
    version: money.version,
    policy: "on_site",
    pix_key: "pix@arenaalpha.example.com",
    pix_key_type: "email",
    pix_holder_name: "Arena Alpha",
  });
});

// O plano tem limite de quadras, então cada teste arquiva as que criou.
const courts: string[] = [];
test.afterEach(async () => {
  for (const id of courts.splice(0)) {
    const { items } = await send("GET", "/reservations?status=confirmed&limit=100");
    for (const item of items)
      if (item.court_id === id)
        await send("POST", `/reservations/${item.id}/cancel`, { reason: "Fim do roteiro" });
    await send("POST", `/courts/${id}/archive`);
  }
});
test.afterAll(() => panel.context().close());

async function court(name: string, modality?: string) {
  const made = await createCourt(send, name, modality);
  courts.push(made.id);
  return made;
}
/** O módulo só funciona com uma quadra pronta, então liga depois de criar a do teste. */
async function publish() {
  await send("PUT", "/modules/online_booking", { enabled: true });
  await send("PUT", "/modules/finance", { enabled: true });
  await send("POST", "/landing/publish");
}

async function visitor(browser: Browser) {
  const context = await browser.newContext({
    locale: "pt-BR",
    viewport: { width: 390, height: 844 },
    // Se alguma tela dependesse de script, o roteiro pararia aqui.
    javaScriptEnabled: false,
  });
  return context.newPage();
}
const choose = (place: { modality: string }, ahead: number) =>
  site(`/reservar?modalidade=${place.modality}&dia=${day(ahead)}`);

async function fill(page: Page, name: string, number: string) {
  await page.getByLabel("Nome").fill(name);
  await page.getByLabel("Celular com DDD").fill(number);
  await page.getByLabel("PIX").check();
  await page.getByLabel(/^Concordo com o prazo/).check();
  // Quem envia em menos de 2 segundos é tratado como robô.
  await page.waitForTimeout(2_100);
}

test("um cliente reserva pelo celular, a equipe vê e ele cancela pelo link", async ({
  browser,
}) => {
  const name = `Praia ${stamp()}`;
  const customer = `Joana ${stamp()}`;
  const sand = await court(name);
  await court(`${name} B`, sand.modality);
  // Outra modalidade, para a escolha aparecer.
  await court(`Vôlei ${name}`);
  await publish();

  const phoneScreen = await visitor(browser);
  await phoneScreen.goto(site());
  await phoneScreen.getByRole("link", { name: "Reservar", exact: true }).last().click();
  await expect(phoneScreen).toHaveURL(site("/reservar"));
  await expect(phoneScreen.getByRole("heading", { level: 1 })).toHaveText("Escolha seu horário");
  await phoneScreen.getByRole("link", { name: `Jogo ${name}` }).click();
  await phoneScreen.getByRole("link", { name: "1h30" }).click();
  await phoneScreen.getByRole("link", { name: "Próximos dias" }).click();
  await phoneScreen.getByRole("link", { name: "Dias anteriores" }).click();
  await phoneScreen.locator(`#dia li a[href*="dia=${day(9)}"]`).click();
  await phoneScreen.getByRole("link", { name, exact: true }).click();
  await expect(phoneScreen.getByText("R$ 135", { exact: true })).toBeVisible();
  await phoneScreen.getByRole("link", { name: "14:00" }).click();

  await expect(phoneScreen.getByText("14:00 às 15:30")).toBeVisible();
  await fill(phoneScreen, customer, "123");
  await phoneScreen.getByRole("button", { name: "Confirmar reserva" }).click();
  // O erro aparece no campo, e o que foi digitado continua lá.
  await expect(phoneScreen.getByLabel("Celular com DDD")).toHaveAttribute("aria-invalid", "true");
  await expect(phoneScreen.getByLabel("Nome")).toHaveValue(customer);
  await fill(phoneScreen, customer, phone());
  await phoneScreen.getByRole("button", { name: "Confirmar reserva" }).click();

  await expect(phoneScreen.getByRole("heading", { level: 1 })).toHaveText("Reserva confirmada");
  await expect(phoneScreen.getByText("pix@arenaalpha.example.com")).toBeVisible();
  await expect(phoneScreen.getByText("Rua das Quadras, 100")).toBeVisible();
  const link = phoneScreen.url();
  await expect(phoneScreen.getByRole("link", { name: "Enviar pelo WhatsApp" })).toHaveAttribute(
    "href",
    new RegExp(encodeURIComponent(link).replaceAll(".", "\\.")),
  );
  // Nada na tela do link diz quem reservou.
  expect(await phoneScreen.content()).not.toContain(customer);

  await panel.goto(`/t/arenaalpha/reservas?busca=${encodeURIComponent(customer)}`);
  await panel.getByRole("button", { name: new RegExp(`^${customer}`) }).click();
  await expect(panel.getByRole("dialog").getByText("Confirmada").first()).toBeVisible();

  // O que a equipe registra aparece no link de quem reservou.
  await panel.getByRole("button", { name: "Registrar pagamento" }).click();
  const payment = panel.getByRole("dialog", { name: "Registrar pagamento" });
  await payment.getByLabel("Valor").fill("50");
  await payment.getByRole("button", { name: "Registrar", exact: true }).click();
  await expect(panel.getByText("Pago em parte")).toBeVisible();
  await phoneScreen.goto(link);
  await expect(
    phoneScreen.getByText(/A arena já recebeu R\$\s50\. Faltam R\$\s85\./),
  ).toBeVisible();

  await phoneScreen.getByText("Cancelar a reserva").click();
  await phoneScreen.getByRole("button", { name: "Sim, cancelar" }).click();
  await expect(phoneScreen.getByRole("heading", { level: 1 })).toHaveText("Reserva cancelada");
  await expect(phoneScreen).toHaveURL(link);
  await phoneScreen.goto(`${choose(sand, 9)}&quadra=${sand.id}`);
  await expect(phoneScreen.getByRole("link", { name: "14:00" })).toBeVisible();

  const lost = await phoneScreen.goto(site("/reserva?c=nao-existe-este-link-aqui"));
  expect(lost?.status()).toBe(404);
  expect(lost?.headers()["x-robots-tag"]).toBe("noindex");
  await expect(phoneScreen.getByText("Reserva não encontrada")).toBeVisible();
  await phoneScreen.context().close();
});

test("a arena aprova um pedido, e o prazo de cancelamento é respeitado", async ({ browser }) => {
  const name = `Clube ${stamp()}`;
  const customer = `Tadeu ${stamp()}`;
  const sand = await court(name);
  await send("PUT", `/booking-rules/courts/${sand.id}`, {
    version: 0,
    requires_approval: true,
    cancel_until_minutes: 20_160,
  });
  await publish();

  const guest = await visitor(browser);
  await guest.goto(choose(sand, 9));
  await guest.getByRole("link", { name: "10:00" }).click();
  await expect(guest.getByText(/A arena confere cada pedido e responde até/)).toBeVisible();
  await fill(guest, customer, phone());
  await guest.getByRole("button", { name: "Enviar pedido" }).click();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("Pedido enviado");
  // Ninguém paga por um pedido que ainda pode ser recusado.
  await expect(guest.getByText("pix@arenaalpha.example.com")).toHaveCount(0);

  await panel.goto(`/t/arenaalpha/reservas?busca=${encodeURIComponent(customer)}`);
  await panel.getByRole("button", { name: new RegExp(`^${customer}`) }).click();
  await panel.getByRole("dialog").getByRole("button", { name: "Aprovar" }).click();
  await expect(panel.getByRole("dialog").getByText("Confirmada").first()).toBeVisible();
  await guest.goto(guest.url());
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("Reserva confirmada");
  await expect(guest.getByText("pix@arenaalpha.example.com")).toBeVisible();
  await expect(guest.getByText(/O prazo para cancelar pela página terminou/)).toBeVisible();
  await expect(guest.getByText("Cancelar a reserva")).toHaveCount(0);
  await guest.context().close();
});

test("dois clientes confirmam o mesmo horário e só um leva", async ({ browser }) => {
  const sand = await court(`Duna ${stamp()}`);
  await publish();
  const people = await Promise.all([visitor(browser), visitor(browser)]);
  await Promise.all(
    people.map(async (guest, index) => {
      await guest.goto(choose(sand, 9));
      await guest.getByRole("link", { name: "11:00" }).click();
      await fill(guest, `Pessoa ${index}`, phone());
    }),
  );
  await Promise.all(
    people.map((guest) => guest.getByRole("button", { name: "Confirmar reserva" }).click()),
  );
  const titles = await Promise.all(
    people.map((guest) => guest.getByRole("heading", { level: 1 }).textContent()),
  );
  expect(titles.sort()).toEqual(["Escolha seu horário", "Reserva confirmada"]);
  for (const guest of people) {
    if ((await guest.getByRole("heading", { level: 1 }).textContent()) === "Escolha seu horário") {
      await expect(guest.getByRole("alert")).toHaveText(/não está mais livre/);
      await expect(guest.getByRole("link", { name: "11:00" })).toHaveCount(0);
    }
    await guest.context().close();
  }
});

test("as telas da reserva são acessíveis e cabem no celular", async ({ page }) => {
  const sand = await court(`Lago ${stamp()}`);
  await publish();
  await page.goto(choose(sand, 9));
  await expectAccessible(page);
  await expectFitsPhone(page);
  await page.getByRole("link", { name: "16:00" }).click();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  await expectAccessible(page);
  await expectFitsPhone(page);
  await fill(page, "Rita", "12");
  await page.getByRole("button", { name: "Confirmar reserva" }).click();
  await expect(page.getByLabel("Celular com DDD")).toHaveAttribute("aria-invalid", "true");
  await expectAccessible(page);
  await fill(page, "Rita", phone());
  await page.getByRole("button", { name: "Confirmar reserva" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reserva confirmada");
  await page.getByText("Cancelar a reserva").click();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await page.getByRole("link", { name: "Privacidade" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Como seus dados são usados");
  await expectAccessible(page);
  await expectFitsPhone(page);
});
