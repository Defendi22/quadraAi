// Sobe um ambiente só para os testes de ponta a ponta, roda e apaga o banco dele.
// Uso: pnpm e2e [argumentos do Playwright]. Com E2E_KEEP=1, o ambiente fica de pé.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const env = {
  ...process.env,
  COMPOSE_PROJECT_NAME: "quadraai-e2e",
  // Os roteiros contam com estes, mesmo que o .env diga outra coisa.
  BASE_DOMAIN: "localhost",
  BIND_ADDRESS: "127.0.0.1",
  DEMO_PASSWORD: "quadra-demo-2027",
  HTTP_PORT: "8090",
  DB_PORT: "55433",
  MAIL_PORT: "8026",
  STORAGE_PORT: "7071",
  HTTPS_PORT: "8453",
  DNS_PORT: "8056",
  EDGE_NETWORK: "198.51.100",
  // Todos os roteiros entram pelo mesmo endereço, e juntos passam do limite normal.
  LOGIN_IP_LIMIT: "300",
};
const run = (command) =>
  spawnSync(command, { cwd: root, env, stdio: "inherit", shell: true }).status ?? 1;

let status = run("docker compose up --build --detach --wait --quiet-pull");
if (status === 0) {
  const args = process.argv.slice(2).map((arg) => JSON.stringify(arg));
  status = run(`pnpm exec playwright test ${args.join(" ")}`);
  // Quem tem o link da reserva pode cancelá-la: ele nunca pode aparecer em um log.
  const logs = spawnSync("docker compose logs --no-color", {
    cwd: root,
    env,
    shell: true,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const leaks = logs.stdout?.match(/^\S+(?=.*[?&]c=[\w-]{20,})/gm);
  if (logs.status !== 0 || leaks) {
    console.error("Link de reserva nos logs, ou logs ilegíveis:", new Set(leaks));
    status = 1;
  }
}
if (status !== 0) {
  run("docker compose logs --no-color > test-results/containers.log");
  console.error("Logs dos contêineres em test-results/containers.log");
}
if (!process.env.E2E_KEEP) run("docker compose down --volumes");
process.exit(status);
