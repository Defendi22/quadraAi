import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Em outro ambiente, como o dos testes: HTTP_PORT=8090 pnpm --filter @quadraai/dashboard dev
const port = process.env.HTTP_PORT ?? "8080";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    dedupe: ["react", "react-dom"],
  },
  server: {
    // Abra http://app.localhost:5173. O Node do Windows não resolve *.localhost, então aqui vai o IP.
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${port}`,
        // A API confere a origem do painel ao renovar a sessão.
        headers: { origin: `http://app.localhost:${port}` },
      },
    },
  },
  build: {
    target: "es2022",
    // A CSP do painel só aceita letras em arquivo, nunca embutidas no CSS.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
  test: { environment: "jsdom", setupFiles: "./src/test-setup.ts", testTimeout: 15_000 },
});
