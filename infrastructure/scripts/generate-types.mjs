// Gera packages/types a partir do contrato da API. O CI falha se o resultado mudar.
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
// O contrato não depende de segredos: valores de exemplo bastam para montar a aplicação.
const env = {
  ...process.env,
  QUADRAAI_API_DATABASE_URL: "postgresql+psycopg://x:x@localhost/x",
  QUADRAAI_WORKER_DATABASE_URL: "postgresql+psycopg://x:x@localhost/x",
  QUADRAAI_PLATFORM_DATABASE_URL: "postgresql+psycopg://x:x@localhost/x",
  QUADRAAI_JWT_PRIVATE_KEY_B64: "eA==",
  QUADRAAI_DATA_ENCRYPTION_KEYS: "x",
  QUADRAAI_CUSTOM_DOMAIN_IP: "203.0.113.10",
  QUADRAAI_S3_ACCESS_KEY: "x",
  QUADRAAI_S3_SECRET_KEY: "x",
  QUADRAAI_COOKIE_SECURE: "false",
};
const spec = execSync("uv run python -m quadraai.cli openapi", { cwd: `${root}apps/api`, env });
writeFileSync(`${root}packages/types/openapi.json`, spec);
execSync("pnpm --filter @quadraai/types generate", { cwd: root, stdio: "inherit" });
