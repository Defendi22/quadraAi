FROM node:24-alpine AS build
RUN npm install --global pnpm@9.15.9
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY apps/dashboard ./apps/dashboard
COPY packages ./packages
RUN pnpm install --frozen-lockfile --offline --filter "@quadraai/dashboard..." \
  && pnpm --filter @quadraai/dashboard build

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY infrastructure/nginx/snippets /etc/nginx/snippets
COPY infrastructure/nginx/default.conf.template /etc/nginx/templates/
COPY --from=build /repo/apps/dashboard/dist /usr/share/nginx/dashboard
# O primeiro contêiner a usar o volume define o dono dele: o mesmo usuário nas duas imagens.
USER root
RUN install -d -o 101 -g 101 /certificates /acme
USER 101
EXPOSE 8080 8443
