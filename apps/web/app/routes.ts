import { index, type RouteConfig, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("robots.txt", "routes/robots.ts"),
  route("sitemap.xml", "routes/sitemap.ts"),
  route("saude", "routes/health.ts"),
  route("*", "routes/missing.tsx"),
] satisfies RouteConfig;
