# syntax=docker/dockerfile:1
#
# CloudBase 云托管测试环境镜像（Issue #294）：
# 单镜像内同时运行 PostgreSQL 16 + NestJS API + Next.js Web，
# 由 deploy/staging-entrypoint.sh 编排启动（迁移 + 测试-勿用管理员种子 + 双进程）。
# 真实登录要求 Web 构建期 NEXT_PUBLIC_PROTOTYPE_MODE=false 且 /api/* 反代到同机 API（127.0.0.1:4000）。

FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY packages/domain-rules/package.json ./packages/domain-rules/package.json
RUN pnpm install --frozen-lockfile

FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=deps /app/packages/domain-rules/node_modules ./packages/domain-rules/node_modules
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/domain-rules ./packages/domain-rules
COPY apps/web ./apps/web
COPY apps/api ./apps/api
ARG NEXT_PUBLIC_PROTOTYPE_MODE=false
ARG API_INTERNAL_URL=http://127.0.0.1:4000
ENV NEXT_PUBLIC_PROTOTYPE_MODE=${NEXT_PUBLIC_PROTOTYPE_MODE}
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
RUN pnpm --filter @sgx/domain-rules build && pnpm --filter @sgx/web build
RUN pnpm --filter @sgx/api build
RUN pnpm --filter @sgx/api deploy --prod=false /out/api-runtime
RUN cp -r apps/api/dist /out/api-runtime/dist \
  && rm -rf /out/api-runtime/src /out/api-runtime/test \
  && mkdir -p /out/api-runtime/node_modules/@sgx/domain-rules \
  && cp -r packages/domain-rules/dist /out/api-runtime/node_modules/@sgx/domain-rules/dist \
  && cd /out/api-runtime && ./node_modules/.bin/prisma generate --schema prisma/schema.prisma

FROM node:22-alpine AS node-runtime

FROM postgres:16-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
RUN apk add --no-cache libstdc++ openssl tzdata \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=nextjs:nodejs /out/api-runtime /app/api-runtime
COPY --chown=nextjs:nodejs deploy/staging-entrypoint.sh /app/deploy/staging-entrypoint.sh
RUN chmod +x /app/deploy/staging-entrypoint.sh \
  && mkdir -p /app/.pgdata \
  && chown -R nextjs:nodejs /app
USER nextjs
EXPOSE 3000
ENTRYPOINT ["/app/deploy/staging-entrypoint.sh"]
CMD ["node", "apps/web/server.js"]