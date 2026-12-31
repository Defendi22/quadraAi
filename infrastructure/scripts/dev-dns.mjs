// Faz no ambiente local o que a arena faria no provedor de DNS dela.
// Uso: pnpm dev:dns arena.com.br "quadraai-verify=..."   (o valor do TXT aparece no painel)
//      pnpm dev:dns arena.com.br --clear                 (apaga os registros)
const [domain, proof] = process.argv.slice(2);
if (!domain || !proof) {
  console.error('Uso: pnpm dev:dns arena.com.br "quadraai-verify=..." | --clear');
  process.exit(2);
}
const admin = `http://127.0.0.1:${process.env.DNS_PORT ?? 8055}`;
const ip = `${process.env.EDGE_NETWORK ?? "203.0.113"}.10`;
const send = async (path, body) => {
  const response = await fetch(`${admin}/${path}`, { method: "POST", body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
};
const root = domain.replace(/^www\./, "");
const txt = `_quadraai-verify.${root}.`;
await send("clear-txt", { host: txt });
if (proof === "--clear") {
  await send("clear-cname", { host: `www.${root}.` });
  await send("clear-a", { host: `${root}.` });
} else {
  await send("set-txt", { host: txt, value: proof });
  await send("add-a", { host: "dominios.localhost.", addresses: [ip] });
  await send("set-cname", { host: `www.${root}.`, target: "dominios.localhost." });
  await send("add-a", { host: `${root}.`, addresses: [ip] });
}
console.log(`DNS local de ${root} ${proof === "--clear" ? "apagado" : "criado"}.`);
