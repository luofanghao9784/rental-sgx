#!/bin/sh
# CloudBase 云托管测试环境启动脚本（Issue #294）。
#
# 单镜像内启动 PostgreSQL 16 + NestJS API + Next.js Web：
#   1) initdb（首次启动）/ pg_ctl start；
#   2) 建 sgx_migrator（超级用户，仅迁移/种子）+ sgx_app（NOSUPERUSER NOBYPASSRLS，API 运行角色）；
#   3) prisma migrate deploy（migrator）→ 种子管理员账号（migrator）；
#   4) API 以 sgx_app 连接（保留 RLS 口径）监听 4000，Web 监听 3000 并反代 /api/*；
#   5) 前台等待 Web 进程，容器退出即整机回收（测试环境数据随发布重建）。
#
# 必须在启动前注入的环境变量（由 .github/workflows/deploy-staging.yml 从 secrets 透传）：
#   AUTH_JWT_SECRET / AUTH_PII_KEY / STAGING_SEED_PASSWORD
set -eu

APP_DIR=/app
API_DIR="$APP_DIR/api-runtime"
# postgres 官方镜像内建 PGDATA=/var/lib/postgresql/data（postgres 用户所有），必须强制覆盖为 nextjs 可写目录。
PGDATA="$APP_DIR/.pgdata"
PGPORT="${PGPORT:-5432}"
DB_NAME="${STAGING_DB_NAME:-rental_sgx}"
MIGRATOR_ROLE=sgx_migrator
APP_ROLE=sgx_app
APP_PASSWORD=sgx_app_dev

fail() {
  echo "[entrypoint] $1" >&2
  exit 1
}

require_secret() {
  eval "value=\${$1:-}"
  if [ -z "$value" ]; then fail "缺少必需环境变量 $1"; fi
}

require_secret AUTH_JWT_SECRET
require_secret AUTH_PII_KEY
require_secret STAGING_SEED_PASSWORD

# 拒绝把仓库里的 dev 占位密钥带到测试环境。
if [ "$AUTH_JWT_SECRET" = "sgx-dev-internal-auth-jwt-secret-change-me" ]; then
  fail "AUTH_JWT_SECRET 仍是仓库 dev 占位值，拒绝启动"
fi
if [ "$AUTH_PII_KEY" = "sgx-dev-internal-pii-aes-256-key!" ]; then
  fail "AUTH_PII_KEY 仍是仓库 dev 占位值，拒绝启动"
fi

export PGDATA PGPORT

mkdir -p "$PGDATA"
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "[entrypoint] 初始化 PostgreSQL 数据目录 $PGDATA"
  initdb -D "$PGDATA" -U "$MIGRATOR_ROLE" --auth=trust --encoding=UTF8 --locale=C >/dev/null
  cat >>"$PGDATA/postgresql.conf" <<EOF
listen_addresses = '127.0.0.1'
port = $PGPORT
unix_socket_directories = '/tmp'
fsync = off
synchronous_commit = off
EOF
fi

pg_ctl -D "$PGDATA" -l /tmp/postgresql.log -w start >/dev/null

cleanup() {
  pg_ctl -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

if ! psql -h 127.0.0.1 -p "$PGPORT" -U "$MIGRATOR_ROLE" -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname = '$APP_ROLE'" | grep -q 1; then
  psql -h 127.0.0.1 -p "$PGPORT" -U "$MIGRATOR_ROLE" -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE ROLE $APP_ROLE LOGIN PASSWORD '$APP_PASSWORD' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;"
fi

if ! psql -h 127.0.0.1 -p "$PGPORT" -U "$MIGRATOR_ROLE" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'" | grep -q 1; then
  createdb -h 127.0.0.1 -p "$PGPORT" -U "$MIGRATOR_ROLE" -O "$MIGRATOR_ROLE" "$DB_NAME"
fi

psql -h 127.0.0.1 -p "$PGPORT" -U "$MIGRATOR_ROLE" -d "$DB_NAME" -v ON_ERROR_STOP=1 <<SQL >/dev/null
GRANT CONNECT ON DATABASE $DB_NAME TO $APP_ROLE;
GRANT USAGE ON SCHEMA public TO $APP_ROLE;
ALTER DEFAULT PRIVILEGES FOR ROLE $MIGRATOR_ROLE IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO $APP_ROLE;
ALTER DEFAULT PRIVILEGES FOR ROLE $MIGRATOR_ROLE IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO $APP_ROLE;
SQL

echo "[entrypoint] 执行数据库迁移"
(
  cd "$API_DIR"
  DATABASE_URL="postgresql://$MIGRATOR_ROLE@127.0.0.1:$PGPORT/$DB_NAME?schema=public" \
    ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma
)

echo "[entrypoint] 写入测试-勿用管理员账号"
(
  cd "$API_DIR"
  DATABASE_URL="postgresql://$MIGRATOR_ROLE@127.0.0.1:$PGPORT/$DB_NAME?schema=public" \
    node prisma/seed-staging.mjs
)

echo "[entrypoint] 启动 API（sgx_app / RLS 口径）与 Web"
export DATABASE_URL="postgresql://$APP_ROLE:$APP_PASSWORD@127.0.0.1:$PGPORT/$DB_NAME?schema=public"
export API_PORT="${API_PORT:-4000}"
node "$API_DIR/dist/main.js" &
API_PID=$!
cd "$APP_DIR"
node apps/web/server.js &
WEB_PID=$!

trap 'kill "$WEB_PID" "$API_PID" 2>/dev/null || true; cleanup; exit 0' INT TERM
wait "$WEB_PID"