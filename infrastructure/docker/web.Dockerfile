FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
RUN npm install --global pnpm@9.15.9
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY apps/web ./apps/web
COPY packages ./packages
RUN pnpm install --frozen-lockfile --offline --filter "@quadraai/web..." \
  && pnpm --filter @quadraai/web build \
  && pnpm --filter @quadraai/web deploy --prod /out

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
# Os gerenciadores de pacotes não são usados em execução e trazem dependências antigas embutidas.
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
    /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /out/package.json /out/server.js ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/web/build ./build
USER node
EXPOSE 3000
CMD ["node", "server.js"]
