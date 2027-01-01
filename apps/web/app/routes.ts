import { index, type RouteConfig, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("reservar", "routes/book.tsx"),
  route("reservar/confirmar", "routes/confirm.tsx"),
  route("reserva", "routes/reservation.tsx"),
  route("privacidade", "routes/privacy.tsx"),
  route("robots.txt", "routes/robots.ts"),
  route("sitemap.xml", "routes/sitemap.ts"),
  route("saude", "routes/health.ts"),
  route("*", "routes/missing.tsx"),
] satisfies RouteConfig;
