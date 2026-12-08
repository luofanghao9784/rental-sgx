CREATE TYPE "ExternalSubjectRoleCode" AS ENUM ('CLIENT_READONLY', 'TENANT');
CREATE TYPE "ExternalAccountStatus" AS ENUM ('ACTIVE', 'DISABLED', 'REVOKED');
CREATE TYPE "ExternalSessionStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');
CREATE TYPE "EntrustVerificationStatus" AS ENUM ('PENDING_VERIFICATION', 'VERIFIED');

CREATE TABLE "entrust_parties" (
    "id" UUID NOT NULL, "oral_name" TEXT NOT NULL, "agreement_party_name" TEXT NOT NULL, "legal_name" TEXT,
    "verification_status" "EntrustVerificationStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "version" INTEGER NOT NULL DEFAULT 0, "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "entrust_parties_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "external_subject_accounts" (
    "id" UUID NOT NULL, "subject_type" "ExternalSubjectRoleCode" NOT NULL, "username" TEXT, "password_hash" TEXT,
    "external_oauth_blind_index" TEXT, "display_name_cipher" TEXT NOT NULL, "display_name_blind_index" TEXT NOT NULL,
    "phone_cipher" TEXT NOT NULL, "phone_blind_index" TEXT NOT NULL, "tenant_profile_id" UUID, "entrust_party_id" UUID,
    "status" "ExternalAccountStatus" NOT NULL DEFAULT 'ACTIVE', "token_version" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0, "disabled_at" TIMESTAMPTZ, "revoked_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "external_subject_accounts_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "external_subject_project_scopes" (
    "id" UUID NOT NULL, "subject_id" UUID NOT NULL, "project_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "created_by" TEXT NOT NULL,
    CONSTRAINT "external_subject_project_scopes_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "external_subject_sessions" (
    "id" UUID NOT NULL, "subject_id" UUID NOT NULL, "refresh_token_hash" TEXT NOT NULL, "previous_token_hash" TEXT,
    "status" "ExternalSessionStatus" NOT NULL DEFAULT 'ACTIVE', "revoke_reason" TEXT,
    "issued_at" TIMESTAMPTZ NOT NULL, "expires_at" TIMESTAMPTZ NOT NULL, "revoked_at" TIMESTAMPTZ, "last_refreshed_at" TIMESTAMPTZ,
    CONSTRAINT "external_subject_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "external_subject_accounts_username_key" ON "external_subject_accounts"("username");
CREATE UNIQUE INDEX "external_subject_accounts_external_oauth_blind_index_key" ON "external_subject_accounts"("external_oauth_blind_index");
CREATE UNIQUE INDEX "external_subject_accounts_tenant_profile_id_key" ON "external_subject_accounts"("tenant_profile_id");
CREATE UNIQUE INDEX "external_subject_accounts_subject_type_phone_blind_index_key" ON "external_subject_accounts"("subject_type", "phone_blind_index");
CREATE INDEX "external_subject_accounts_subject_type_status_idx" ON "external_subject_accounts"("subject_type", "status");
CREATE INDEX "external_subject_accounts_entrust_party_id_idx" ON "external_subject_accounts"("entrust_party_id");
CREATE UNIQUE INDEX "external_subject_project_scopes_subject_id_project_id_key" ON "external_subject_project_scopes"("subject_id", "project_id");
CREATE INDEX "external_subject_project_scopes_project_id_idx" ON "external_subject_project_scopes"("project_id");
CREATE UNIQUE INDEX "external_subject_sessions_refresh_token_hash_key" ON "external_subject_sessions"("refresh_token_hash");
CREATE INDEX "external_subject_sessions_subject_id_status_idx" ON "external_subject_sessions"("subject_id", "status");

ALTER TABLE "external_subject_accounts" ADD CONSTRAINT "external_subject_accounts_entrust_party_id_fkey" FOREIGN KEY ("entrust_party_id") REFERENCES "entrust_parties"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "external_subject_project_scopes" ADD CONSTRAINT "external_subject_project_scopes_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "external_subject_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_subject_sessions" ADD CONSTRAINT "external_subject_sessions_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "external_subject_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
