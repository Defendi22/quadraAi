import { useState } from "react";

/** O token do e-mail vem depois do "#": o navegador não o envia a nenhum servidor. */
export function useLinkToken(): string {
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get("token") ?? "");
  return token;
}
