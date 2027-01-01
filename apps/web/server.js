import { fileURLToPath } from "node:url";
import { createRequestHandler } from "@react-router/express";
import compression from "compression";
import express from "express";
import * as build from "./build/server/index.js";

// No lugar do react-router-serve, que registra o endereço inteiro de cada visita:
// o link da reserva (/reserva?c=...) é um segredo do cliente e não pode ir para o log.
// As visitas já ficam no log do Nginx, sem os parâmetros.
const client = new URL("./build/client/", import.meta.url);
const files = (folder, options) => express.static(fileURLToPath(new URL(folder, client)), options);

const app = express();
app.disable("x-powered-by");
// O HTTPS termina no Nginx, que sempre escreve X-Forwarded-Proto. Sem confiar nele, o site se vê
// em http e o React Router recusa os formulários, porque o Origin do navegador diz https.
app.set("trust proxy", 1);
// X-Forwarded-Host o Nginx não escreve, então só pode ter vindo de fora. Vale o Host.
app.use((request, _response, next) => {
  delete request.headers["x-forwarded-host"];
  next();
});
app.use(compression());
app.use("/assets", files("assets", { immutable: true, maxAge: "1y" }));
app.use(files("."));
app.all("/{*splat}", createRequestHandler({ build, mode: process.env.NODE_ENV }));

const server = app.listen(Number(process.env.PORT ?? 3000), (error) => {
  if (error) throw error;
  console.log("site no ar");
});
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
