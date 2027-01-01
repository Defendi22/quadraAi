/** Entrega ao navegador um arquivo montado aqui, sem passar por servidor nenhum. */
export function saveFile(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Alguns navegadores só leem o endereço depois do clique.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
