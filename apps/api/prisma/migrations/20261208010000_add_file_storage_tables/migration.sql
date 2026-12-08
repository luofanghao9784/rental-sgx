-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('INTERNAL_STAFF', 'EXTERNAL_SUBJECT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "FileBizType" AS ENUM ('TENANT_ID_ORIGINAL', 'TENANT_QUALIFICATION_DOC', 'CONTRACT_SCAN', 'REPAIR_PHOTO', 'CHECKOUT_INSPECTION_PHOTO', 'PROPERTY_ATTACHMENT');

-- CreateEnum
CREATE TYPE "FileSensitivity" AS ENUM ('GENERAL_ATTACHMENT', 'ORIGINAL_DOCUMENT');

-- CreateEnum
CREATE TYPE "FileScanStatus" AS ENUM ('PENDING_SCAN', 'CLEAN', 'INFECTED', 'QUARANTINED');

-- CreateEnum
CREATE TYPE "FileLifecycleStatus" AS ENUM ('ACTIVE', 'SOFT_DELETED', 'EXPIRED_ARCHIVED', 'PURGED');

-- CreateEnum
CREATE TYPE "OriginalGrantStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'EXPIRED', 'REVOKED');

-- CreateTable
CREATE TABLE "file_assets" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID,
    "biz_type" "FileBizType" NOT NULL,
    "biz_ref_id" UUID,
    "sensitivity" "FileSensitivity" NOT NULL,
    "original_filename_cipher" TEXT NOT NULL,
    "safe_display_name" TEXT NOT NULL,
    "storage_provider" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "quarantine_object_key" TEXT,
    "mime_type" TEXT NOT NULL,
    "extension" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "encryption_mode" TEXT NOT NULL,
    "kms_key_id" TEXT,
    "scan_status" "FileScanStatus" NOT NULL DEFAULT 'PENDING_SCAN',
    "scan_engine" TEXT,
    "scanned_at" TIMESTAMPTZ,
    "scan_detail_code" TEXT,
    "lifecycle_status" "FileLifecycleStatus" NOT NULL DEFAULT 'ACTIVE',
    "retention_expires_at" TIMESTAMPTZ,
    "legal_hold" BOOLEAN NOT NULL DEFAULT false,
    "legal_hold_reason" TEXT,
    "uploaded_by_actor_type" "ActorType" NOT NULL,
    "uploaded_by_actor_id" TEXT NOT NULL,
    "uploaded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ,
    "deleted_by_actor_id" TEXT,
    "purged_at" TIMESTAMPTZ,
    "idempotency_key" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "file_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_original_access_grants" (
    "id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "grantee_actor_type" "ActorType" NOT NULL DEFAULT 'EXTERNAL_SUBJECT',
    "grantee_actor_id" TEXT NOT NULL,
    "granted_by_staff_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "OriginalGrantStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ NOT NULL,
    "consumed_at" TIMESTAMPTZ,
    "revoked_at" TIMESTAMPTZ,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "file_original_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "file_assets_object_key_key" ON "file_assets"("object_key");

-- CreateIndex
CREATE INDEX "file_assets_project_id_biz_type_lifecycle_status_idx" ON "file_assets"("project_id", "biz_type", "lifecycle_status");

-- CreateIndex
CREATE INDEX "file_assets_project_id_room_id_idx" ON "file_assets"("project_id", "room_id");

-- CreateIndex
CREATE INDEX "file_assets_lifecycle_status_legal_hold_retention_expires_a_idx" ON "file_assets"("lifecycle_status", "legal_hold", "retention_expires_at");

-- CreateIndex
CREATE INDEX "file_assets_scan_status_uploaded_at_idx" ON "file_assets"("scan_status", "uploaded_at");

-- CreateIndex
CREATE UNIQUE INDEX "file_assets_project_id_uploaded_by_actor_type_uploaded_by_a_key" ON "file_assets"("project_id", "uploaded_by_actor_type", "uploaded_by_actor_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "file_original_access_grants_file_id_grantee_actor_id_status_idx" ON "file_original_access_grants"("file_id", "grantee_actor_id", "status");

-- CreateIndex
CREATE INDEX "file_original_access_grants_project_id_status_expires_at_idx" ON "file_original_access_grants"("project_id", "status", "expires_at");

-- AddForeignKey
ALTER TABLE "file_original_access_grants" ADD CONSTRAINT "file_original_access_grants_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

