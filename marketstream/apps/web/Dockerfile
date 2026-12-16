FROM node:22-alpine AS base
WORKDIR /app
RUN apk add --no-cache wget
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile
RUN pnpm build:packages
WORKDIR /app/apps/web
ARG NEXT_PUBLIC_API_URL=http://localhost:3001
ARG NEXT_PUBLIC_WS_URL=ws://localhost:3002
ARG NEXT_PUBLIC_INGESTION_URL=http://localhost:3003
ARG NEXT_PUBLIC_GRAFANA_URL=http://localhost:3005
ARG NEXT_PUBLIC_ALERTMANAGER_URL=http://localhost:9093
ARG NEXT_PUBLIC_PROMETHEUS_URL=http://localhost:9090
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_WS_URL=$NEXT_PUBLIC_WS_URL
ENV NEXT_PUBLIC_INGESTION_URL=$NEXT_PUBLIC_INGESTION_URL
ENV NEXT_PUBLIC_GRAFANA_URL=$NEXT_PUBLIC_GRAFANA_URL
ENV NEXT_PUBLIC_ALERTMANAGER_URL=$NEXT_PUBLIC_ALERTMANAGER_URL
ENV NEXT_PUBLIC_PROMETHEUS_URL=$NEXT_PUBLIC_PROMETHEUS_URL
RUN pnpm build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app /app
WORKDIR /app/apps/web
EXPOSE 3000
CMD ["pnpm", "start"]
