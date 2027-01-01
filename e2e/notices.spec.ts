import {
  arenaUrl,
  createCourt,
  emailTo,
  expect,
  expectAccessible,
  expectFitsPhone,
  login,
  panelApi,
  test,
} from "./support";

const stamp = () => String(Date.now()).slice(-6);

test("o pedido chega ao sino e por e-mail, e a resposta chega ao cliente", async ({
  page,
  browser,
}) => {
  const id = stamp();
  const [court, customer] = [`Aviso ${id}`, `Iara ${id}`];
  const [address, arena] = [`iara${id}@example.com`, `contato${id}@example.com`];
  const day = new Date(Date.now() + 11 * 86_400_000).toLocaleDateString("sv-SE", {
    timeZone: "America/Sao_Paulo",
  });
  await login(page, "ana@quadraai.example.com");
  const send = await panelApi(page, "arenaalpha");
  const made = await createCourt(send, court);
  const settings = await send("GET", "/settings");
  await send("PUT", "/settings", {
    version: settings.version,
    name: "Arena Alpha",
    timezone: "America/Sao_Paulo",
    whatsapp: "(19) 98765-4321",
    address_line: "Rua das Quadras, 100",
    city: "Campinas",
    state: "SP",
    email: arena,
  });
  await send("PUT", `/booking-rules/courts/${made.id}`, { version: 0, requires_approval: true });
  for (const key of ["online_booking", "auto_notifications"])
    await send("PUT", `/modules/${key}`, { enabled: true });
  await send("POST", "/landing/publish");

  // O cliente pede pela página, sem script.
  const phone = await (
    await browser.newContext({
      locale: "pt-BR",
      viewport: { width: 390, height: 844 },
      javaScriptEnabled: false,
    })
  ).newPage();
  await phone.goto(arenaUrl("arenaalpha", `/reservar?modalidade=${made.modality}&dia=${day}`));
  await phone.getByRole("link", { name: "15:00" }).click();
  await phone.getByLabel("Nome").fill(customer);
  await phone.getByLabel("Celular com DDD").fill(`(11) 97${id.slice(0, 3)}-${id.slice(2)}`);
  await phone.getByLabel("E-mail (opcional)").fill("iara@semponto");
  await phone.getByRole("radio").first().check();
  await phone.getByLabel(/^Concordo com o prazo/).check();
  await phone.waitForTimeout(2_100);
  await phone.getByRole("button", { name: "Enviar pedido" }).click();
  await expect(phone.getByLabel("E-mail (opcional)")).toHaveAttribute("aria-invalid", "true");
  // A conferência de acessibilidade precisa de script, então usa outra janela.
  const checked = await (await browser.newContext()).newPage();
  await checked.goto(phone.url());
  await expect(checked.getByLabel("E-mail (opcional)")).toBeVisible();
  await expectAccessible(checked);
  await expectFitsPhone(checked);
  await checked.context().close();
  await phone.getByLabel("E-mail (opcional)").fill(address);
  await phone.getByLabel(/^Concordo com o prazo/).check();
  await phone.waitForTimeout(2_100);
  await phone.getByRole("button", { name: "Enviar pedido" }).click();
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Pedido enviado");

  const asked = await emailTo(address, "Pedido enviado para Arena Alpha");
  expect(asked.From.Name).toBe("Arena Alpha");
  expect(asked.ReplyTo.map((item) => item.Address)).toEqual([arena]);
  expect((await emailTo(arena, `Pedido de reserva: ${court}`)).Text).toContain(customer);

  // A equipe vê no sino, abre o pedido dali e aprova.
  await page.goto("/t/arenaalpha");
  await page.getByRole("button", { name: /^Avisos, \d+ novos?$/ }).click();
  const notices = page.getByRole("dialog", { name: "Avisos" });
  const row = notices.getByRole("link", { name: new RegExp(`${customer} pediu um horário`) });
  await expect(row).toContainText(court);
  await expectAccessible(page);
  await expectFitsPhone(page);
  await row.click();
  const sheet = page.getByRole("dialog", { name: customer });
  await expect(sheet.getByText(/^por e-mail, enviado hoje às/)).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Escrever no WhatsApp" })).toHaveAttribute(
    "href",
    /^https:\/\/wa\.me\/5511.*text=/,
  );
  await sheet.getByRole("button", { name: "Aprovar" }).click();
  await expect(sheet.getByText("Confirmada", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Avisos", exact: true })).toBeVisible();

  // O link do e-mail abre a reserva, e cancelar por ele avisa a arena.
  const confirmed = await emailTo(address, "Reserva confirmada em Arena Alpha");
  await phone.goto(confirmed.Text.match(/https?:\/\/\S+\/reserva\?c=\S+/)?.[0] ?? "");
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Reserva confirmada");
  await phone.getByText("Cancelar a reserva").click();
  await phone.getByRole("button", { name: "Sim, cancelar" }).click();
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Reserva cancelada");
  await emailTo(arena, `Reserva cancelada: ${court}`);
  await emailTo(address, "Reserva cancelada em Arena Alpha");

  // Nas configurações, a arena escolhe o que sai.
  const off = { enabled: false, hours_before: null, note: null };
  await send("PUT", "/notification-settings/staff_booked", off);
  await page.goto("/t/arenaalpha/configuracoes/avisos");
  await expect(page.getByText(arena)).toBeVisible();
  await page.getByRole("button", { name: "Mudar antecedência e recado: Lembrete do jogo" }).click();
  const reminder = page.getByRole("dialog", { name: "Lembrete do jogo" });
  await reminder.getByLabel("Quando enviar").selectOption({ label: "3 horas antes" });
  await reminder.getByLabel("Recado da arena").fill("Chegue 10 minutos antes.");
  await expectAccessible(page);
  await expectFitsPhone(page);
  await reminder.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("3 horas antes de cada jogo.")).toBeVisible();
  await page.getByRole("switch", { name: "Nova reserva pela página" }).click();
  await expect(page.getByRole("switch", { name: "Nova reserva pela página" })).toBeChecked();
  await expectAccessible(page);
  await expectFitsPhone(page);
  await page.goto("/t/arenaalpha/configuracoes/historico");
  await expect(page.getByText(/mudou o e-mail\s+Lembrete do jogo/)).toBeVisible();

  await send("POST", `/courts/${made.id}/archive`);
  await phone.context().close();
});
