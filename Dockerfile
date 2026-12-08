# ===== Stage 1: deps =====
FROM node:22-alpine AS deps
WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY packages/domain-rules/package.json ./packages/domain-rules/package.json

RUN pnpm install --frozen-lockfile

# ===== Stage 2: builder =====
FROM deps AS builder
WORKDIR /app

COPY tsconfig.base.json ./
COPY packages/domain-rules ./packages/domain-rules
COPY apps/web ./apps/web

ARG NEXT_PUBLIC_PROTOTYPE_MODE=true
ARG API_INTERNAL_URL=http://127.0.0.1:4000
ENV NEXT_PUBLIC_PROTOTYPE_MODE=${NEXT_PUBLIC_PROTOTYPE_MODE}
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
ENV NEXT_TELEMETRY_DISABLED=1

RUN pnpm --filter @sgx/domain-rules build && pnpm --filter @sgx/web build

# ===== Stage 3: runner =====
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static

USER nextjs

EXPOSE 3000

CMD ["node", "apps/web/server.js"]
