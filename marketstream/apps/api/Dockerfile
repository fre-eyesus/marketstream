FROM node:22-alpine AS base
WORKDIR /app
RUN apk add --no-cache wget
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY docs/openapi.yaml ./docs/openapi.yaml
RUN pnpm install --frozen-lockfile
RUN pnpm build:packages

FROM deps AS runner
WORKDIR /app/apps/api
ENV NODE_ENV=production
CMD ["pnpm", "start"]
