// Gera o .env de desenvolvimento com segredos aleatórios. Nunca sobrescreve um existente.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const target = fileURLToPath(new URL(".env", root));

if (existsSync(target)) {
  console.log(".env já existe. Nada foi alterado.");
  process.exit(0);
}

const password = () => randomBytes(18).toString("hex");
const base32 = (bytes) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, "0")).join("");
  return bits
    .match(/.{5}/g)
    .map((chunk) => alphabet[Number.parseInt(chunk, 2)])
    .join("");
};
const { privateKey } = generateKeyPairSync("ed25519");

const values = {
  POSTGRES_PASSWORD: password(),
  DB_OWNER_PASSWORD: password(),
  DB_API_PASSWORD: password(),
  DB_WORKER_PASSWORD: password(),
  DB_PLATFORM_PASSWORD: password(),
  JWT_PRIVATE_KEY_B64: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString(
    "base64",
  ),
  DATA_ENCRYPTION_KEYS: randomBytes(32).toString("base64url").padEnd(44, "="),
  DEMO_TOTP_SECRET: base32(randomBytes(20)),
};

const template = readFileSync(fileURLToPath(new URL(".env.example", root)), "utf8");
writeFileSync(
  target,
  template.replace(/^([A-Z0-9_]+)=$/gm, (line, key) =>
    key in values ? `${key}=${values[key]}` : line,
  ),
);
console.log(".env criado com segredos novos.");
