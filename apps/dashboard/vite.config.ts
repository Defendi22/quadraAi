import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: "app.localhost",
    port: 5173,
    // A API confere a origem do painel ao renovar a sessão.
    proxy: {
      "/api": {
        target: "http://app.localhost:8080",
        headers: { origin: "http://app.localhost:8080" },
      },
    },
  },
  build: { target: "es2022" },
  test: { environment: "jsdom", setupFiles: "./src/test-setup.ts" },
});
