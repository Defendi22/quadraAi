FROM node:24-alpine AS build
RUN npm install --global pnpm@9.15.9
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY apps/web ./apps/web
COPY packages ./packages
RUN pnpm install --frozen-lockfile --offline --filter "@quadraai/web..." \
  && pnpm --filter @quadraai/web build \
  && pnpm --filter @quadraai/web deploy --prod /out

FROM node:24-alpine
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/web/build ./build
USER node
EXPOSE 3000
CMD ["node_modules/.bin/react-router-serve", "./build/server/index.js"]
