FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
RUN npm install --global pnpm@9.15.9
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY apps/dashboard ./apps/dashboard
COPY packages ./packages
RUN pnpm install --frozen-lockfile --offline --filter "@quadraai/dashboard..." \
  && pnpm --filter @quadraai/dashboard build

# A imagem oficial, e não a "unprivileged", que demora semanas para receber correções. As trocas
# abaixo são as que ela faz para rodar sem root.
FROM nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
RUN apk upgrade --no-cache \
  && sed -i -e '/^user /d' -e 's#^pid .*#pid /tmp/nginx.pid;#' \
    -e 's#^http {#&\n    proxy_temp_path /tmp/proxy_temp;\n    client_body_temp_path /tmp/client_temp;\n    fastcgi_temp_path /tmp/fastcgi_temp;\n    uwsgi_temp_path /tmp/uwsgi_temp;\n    scgi_temp_path /tmp/scgi_temp;#' \
    /etc/nginx/nginx.conf \
  && rm /etc/nginx/conf.d/default.conf && chown -R 101:101 /etc/nginx/conf.d
COPY infrastructure/nginx/snippets /etc/nginx/snippets
COPY infrastructure/nginx/default.conf.template /etc/nginx/templates/
COPY --chmod=755 infrastructure/nginx/10-quadraai.envsh /docker-entrypoint.d/
COPY --from=build /repo/apps/dashboard/dist /usr/share/nginx/dashboard
# O primeiro contêiner a usar o volume define o dono dele: o mesmo usuário nas duas imagens.
RUN install -d -o 101 -g 101 /certificates /acme
USER 101
EXPOSE 8080 8443
