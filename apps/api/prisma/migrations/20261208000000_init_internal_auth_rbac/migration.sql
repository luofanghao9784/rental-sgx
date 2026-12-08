-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "StaffAccountStatus" AS ENUM ('ACTIVE', 'DISABLED', 'RESIGNED');

-- CreateEnum
CREATE TYPE "DataScopeMode" AS ENUM ('ALL_PROJECTS', 'ASSIGNED_PROJECTS');

-- CreateEnum
CREATE TYPE "InternalRoleCode" AS ENUM ('LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER');

-- CreateEnum
CREATE TYPE "StaffSessionStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "staff_accounts" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "name_cipher" TEXT NOT NULL,
    "name_blind_index" TEXT NOT NULL,
    "phone_cipher" TEXT NOT NULL,
    "phone_blind_index" TEXT NOT NULL,
    "status" "StaffAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "data_scope_mode" "DataScopeMode" NOT NULL DEFAULT 'ASSIGNED_PROJECTS',
    "token_version" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "disabled_at" TIMESTAMPTZ,
    "resigned_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "staff_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_role_bindings" (
    "id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "role_code" "InternalRoleCode" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT NOT NULL,

    CONSTRAINT "staff_role_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_project_scopes" (
    "id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT NOT NULL,

    CONSTRAINT "staff_project_scopes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_sessions" (
    "id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "previous_token_hash" TEXT,
    "status" "StaffSessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "revoke_reason" TEXT,
    "issued_at" TIMESTAMPTZ NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "last_refreshed_at" TIMESTAMPTZ,

    CONSTRAINT "staff_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "staff_accounts_username_key" ON "staff_accounts"("username");

-- CreateIndex
CREATE UNIQUE INDEX "staff_accounts_phone_blind_index_key" ON "staff_accounts"("phone_blind_index");

-- CreateIndex
CREATE UNIQUE INDEX "staff_role_bindings_staff_id_role_code_key" ON "staff_role_bindings"("staff_id", "role_code");

-- CreateIndex
CREATE INDEX "staff_project_scopes_project_id_idx" ON "staff_project_scopes"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_project_scopes_staff_id_project_id_key" ON "staff_project_scopes"("staff_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_sessions_refresh_token_hash_key" ON "staff_sessions"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "staff_sessions_staff_id_status_idx" ON "staff_sessions"("staff_id", "status");

-- AddForeignKey
ALTER TABLE "staff_role_bindings" ADD CONSTRAINT "staff_role_bindings_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_project_scopes" ADD CONSTRAINT "staff_project_scopes_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_sessions" ADD CONSTRAINT "staff_sessions_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

