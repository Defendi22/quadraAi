// Junta o resumo do k6, o log da API e as amostras de CPU em uma tabela. Quem chama é o run.sh.
// Uso: node report.mjs <pasta> <título> < log da API
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [dir, title] = process.argv.slice(2);
const { warm, measure: seconds, metrics } = JSON.parse(readFileSync(`${dir}/summary.json`, "utf8"));
const lines = [];
const print = (line = "") => lines.push(line);
const ms = (value) => (value === undefined ? "-" : Math.round(value).toLocaleString("pt-BR"));
const perSecond = (count) => (count / seconds).toFixed(1).replace(".", ",");

// Medido dentro da API, que é o que o RNF-01 pede. Inclui a espera na fila de entrada.
const reads = new Set([
  "/api/v1/tenants/{tenant_id}/reservations/quote",
  "/api/public/reservations/quote",
  "/api/public/reservations/lookup",
]);
const creates = new Set(["/api/v1/tenants/{tenant_id}/reservations", "/api/public/reservations"]);
const routes = new Map();
const statuses = new Map();
let last;
let clock = 0;
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.includes('"event": "request"')) continue;
  const entry = JSON.parse(line.slice(line.indexOf("{")));
  if (entry.route.startsWith("/api/health")) continue;
  // O relógio da máquina pode pular. Como as linhas vêm em ordem, basta somar os passos normais.
  const at = Date.parse(entry.ts);
  const step = (at - (last ?? at)) / 1000;
  last = at;
  if (step > 0 && step < 5) clock += step;
  if (clock < warm || clock > warm + seconds) continue;
  statuses.set(entry.status, (statuses.get(entry.status) ?? 0) + 1);
  // A recusa por excesso de movimento não é atendimento: fica fora dos tempos.
  if (entry.status === 503) continue;
  const key = `${entry.method} ${entry.route}`;
  if (!routes.has(key)) routes.set(key, []);
  routes.get(key).push(entry.duration_ms);
}
const kindOf = (key) => {
  const [method, route] = key.split(" ");
  if (method === "GET" || reads.has(route)) return "Leituras";
  return creates.has(route) ? "Criação de reserva" : "Outras escritas";
};
const percentile = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
const row = (name, values) => {
  values.sort((a, b) => a - b);
  const [p50, p95, p99] = [0.5, 0.95, 0.99].map((p) => ms(percentile(values, p)));
  print(`| ${name} | ${values.length} | ${p50} | ${p95} | ${p99} | ${ms(values.at(-1))} |`);
};

print(`### ${title}`);
print();
print(`${new Date().toISOString().slice(0, 16)}Z, ${seconds} s medidos`);
print();
print("| Na API (ms) | Requisições | p50 | p95 | p99 | Máximo |");
print("| --- | --: | --: | --: | --: | --: |");
for (const kind of ["Leituras", "Criação de reserva", "Outras escritas"]) {
  const values = [...routes].filter(([key]) => kindOf(key) === kind).flatMap(([, list]) => list);
  if (values.length) row(`**${kind}**`, values);
}
if (!process.env.RESUMIDO) for (const [key, values] of [...routes].sort()) row(key, values);
const total = [...statuses.values()].reduce((a, b) => a + b, 0);
print();
print(
  `API: ${perSecond(total)} req/s. Respostas: ${[...statuses]
    .sort()
    .map((x) => x.join("×"))
    .join(", ")}`,
);

print();
const count = (name) => metrics[name]?.values.count ?? 0;
print("| Para quem usa (ms) | Requisições | p50 | p95 | p99 | Máximo | Recusas | Falhas |");
print("| --- | --: | --: | --: | --: | --: | --: | --: |");
for (const [name, { values }] of Object.entries(metrics)) {
  const kind = name.match(/^espera\{(.*)\}$/)?.[1];
  if (!kind || !values.count) continue;
  const cells = [values.count, values.med, values["p(95)"], values["p(99)"], values.max].map(ms);
  cells.push(count(`recusas{${kind}}`), count(`falhas{${kind}}`));
  print(`| ${kind.replace("tipo:", "")} | ${cells.join(" | ")} |`);
}
const wrong = ["0", "429", "500", "502", "503", "504"]
  .map((status) => [status, count(`http_reqs{fase:medir,status:${status}}`)])
  .filter(([, amount]) => amount);
print();
print(
  `Nginx: ${perSecond(count("http_reqs{fase:medir}"))} req/s. ` +
    `Recusas ou falhas: ${wrong.map((x) => x.join("×")).join(", ") || "nenhuma"}. ` +
    `Chegadas que o gerador não conseguiu iniciar: ${count("dropped_iterations")}`,
);
for (const [name, { values }] of Object.entries(metrics)) {
  if (name.startsWith("conta_")) print(`- ${name.slice(6)}: ${values.count ?? values.value}`);
}

// CPU média na janela, em núcleos.
const samples = new Map();
let first;
const pool = [];
for (const line of readFileSync(`${dir}/samples.txt`, "utf8").split("\n")) {
  const [at, name, ...values] = line.split(" ");
  // O medidor liga junto com o gerador.
  first ??= Number(at);
  if (at - first < warm || at - first > warm + seconds || !values[0]) continue;
  if (name === "pool") pool.push(Number(values[0]));
  else if (samples.has(name)) samples.get(name).push([Number(at), ...values.map(Number)]);
  else samples.set(name, [[Number(at), ...values.map(Number)]]);
}
print();
print(
  "| Contêiner | CPU média (núcleos) | Períodos no limite | Memória máxima | Mortes por memória |",
);
print("| --- | --: | --: | --: | --: |");
for (const [name, list] of samples) {
  const [a, b] = [list[0], list.at(-1)];
  const cpu = (b[1] - a[1]) / 1e6 / (b[0] - a[0]);
  const throttled = b[2] > a[2] ? `${Math.round((100 * (b[3] - a[3])) / (b[2] - a[2]))}%` : "-";
  const memory = Math.round(Math.max(...list.map((x) => x[4])) / 2 ** 20);
  print(
    `| ${name} | ${cpu.toFixed(2).replace(".", ",")} | ${throttled} | ${memory} MB | ${b[5] - a[5]} |`,
  );
}
if (pool.length) {
  const average = pool.reduce((a, b) => a + b, 0) / pool.length;
  print();
  print(
    `Conexões da API em uso: média ${average.toFixed(1).replace(".", ",")}, máximo ${Math.max(...pool)}`,
  );
}
print();
const text = `${lines.join("\n")}\n`;
appendFileSync(`${dir}/results.md`, text);
process.stdout.write(text);
