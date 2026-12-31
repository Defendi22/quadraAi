import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { queryClient } from "@/api/queries";
import type { Invitation, Member, Role } from "@/api/staff";
import { alpha, context, type Handlers, json, open, person, signedIn } from "@/test-app";

const api = "/api/v1/tenants/a1";
const mine = ["staff.manage", "schedule.read", "bookings.manage"];
const role = (id: string, name: string, permissions: string[], extra = {}): Role => ({
  id,
  name,
  permissions,
  key: id,
  is_locked: false,
  version: 4,
  ...extra,
});
const owner = role("owner", "Proprietário", [...mine, "settings.manage"], { is_locked: true });
const admin = role("r", "Administrador", mine);
const desk = role("desk", "Recepção", ["schedule.read"]);
const member = (id: string, name: string, of: Role, extra = {}): Member => ({
  id,
  name,
  email: `${id}@example.com`,
  status: "active",
  is_you: false,
  role: { id: of.id, key: of.key, name: of.name },
  ...extra,
});
const team = [
  member("dono", "Davi", owner),
  member("ana", "Ana", admin, { is_you: true }),
  member("rui", "Rui", desk),
];

const arena = (extra: Handlers = {}, plan = {}): Handlers => ({
  ...signedIn,
  "GET /api/v1/me": () => json(200, { ...person, tenants: [alpha] }),
  [`GET ${api}/context`]: () =>
    json(200, {
      ...context(alpha, "Administrador", mine),
      limits: [{ key: "staff_users", used: 3, limit: 5 }],
      ...plan,
    }),
  [`GET ${api}/staff`]: () => json(200, { members: team, invitations: [] }),
  [`GET ${api}/roles`]: () => json(200, [owner, admin, desk]),
  ...extra,
});

beforeEach(() => queryClient.clear());

test("o convite só oferece funções que a própria pessoa poderia ter", async () => {
  const invitations: Invitation[] = [];
  let sent: unknown;
  await open(
    "/t/arenaalpha/equipe",
    arena({
      [`GET ${api}/staff`]: () => json(200, { members: team, invitations }),
      [`POST ${api}/staff/invitations`]: (body) => {
        sent = body;
        invitations.push({
          id: "i1",
          email: "novo@example.com",
          role_id: "desk",
          expires_at: "2099-01-08T12:00:00Z",
        });
        return json(201, invitations[0]);
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Convidar pessoa" }));
  const sheet = within(screen.getByRole("dialog"));
  expect(sheet.queryByRole("option", { name: "Proprietário" })).toBeNull();
  await userEvent.click(sheet.getByRole("button", { name: "Enviar convite" }));
  expect(await sheet.findByText("Escolha a função.")).toBeTruthy();
  expect(sent).toBeUndefined();

  await userEvent.type(sheet.getByLabelText("E-mail"), "novo@example.com");
  await userEvent.selectOptions(sheet.getByLabelText("Função"), "Recepção");
  await userEvent.click(sheet.getByRole("button", { name: "Enviar convite" }));
  expect(await screen.findByText("Convites em aberto")).toBeTruthy();
  expect(screen.getByText("novo@example.com")).toBeTruthy();
  expect(sent).toEqual({ email: "novo@example.com", role_id: "desk" });
});

test("ninguém abre o próprio acesso nem o de quem pode mais", async () => {
  await open("/t/arenaalpha/equipe", arena());
  expect(await screen.findByRole("button", { name: "Rui" })).toBeTruthy();
  expect(screen.getByText("Davi")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Davi" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ana" })).toBeNull();
});

test("tirar o acesso envia a situação, e a recusa da API aparece na folha", async () => {
  let refuse = true;
  let sent: unknown;
  await open(
    "/t/arenaalpha/equipe",
    arena({
      [`PATCH ${api}/staff/rui`]: (body) => {
        sent = body;
        if (refuse) return json(409, { code: "last_owner", detail: "A arena ficaria sem dono." });
        return json(200, { ...team[2], status: "disabled" });
      },
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Rui" }));
  await userEvent.click(screen.getByRole("switch", { name: "Acesso ao painel" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("A arena ficaria sem dono.")).toBeTruthy();
  refuse = false;
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent).toEqual({ role_id: "desk", status: "disabled" });
});

test("plano cheio não convida, e sem o módulo não se cria função", async () => {
  await open(
    "/t/arenaalpha/equipe",
    arena({}, { limits: [{ key: "staff_users", used: 3, limit: 3 }] }),
  );
  const invite = await screen.findByRole("button", { name: "Convidar pessoa" });
  expect(invite.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/libere uma vaga ou mude de plano/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Criar outra função" })).toBeNull();
});

test("mudar uma função envia a versão, e a própria função só é consultada", async () => {
  let sent: unknown;
  await open(
    "/t/arenaalpha/equipe",
    arena(
      {
        [`PATCH ${api}/roles/desk`]: (body) => {
          sent = body;
          return json(200, { ...desk, version: 5 });
        },
      },
      { modules: ["staff"] },
    ),
  );
  expect(await screen.findByRole("button", { name: "Criar outra função" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Administrador" }));
  expect(screen.getByText(/Esta é a sua função/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Salvar função" })).toBeNull();
  await userEvent.keyboard("{Escape}");

  await userEvent.click(await screen.findByRole("button", { name: "Recepção" }));
  const sheet = within(screen.getByRole("dialog"));
  // Função que veio com a arena muda, mas não é apagada.
  expect(sheet.queryByRole("button", { name: "Apagar" })).toBeNull();
  const free = sheet
    .getAllByRole("switch")
    .filter((item) => !item.hasAttribute("disabled") && item.ariaChecked !== "true");
  await userEvent.click(free[0] as HTMLElement);
  await userEvent.click(sheet.getByRole("button", { name: "Salvar função" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent).toMatchObject({ name: "Recepção", version: 4 });
  const { permissions } = sent as { permissions: string[] };
  expect(permissions).toHaveLength(2);
  expect(permissions.every((key) => mine.includes(key))).toBe(true);
});
