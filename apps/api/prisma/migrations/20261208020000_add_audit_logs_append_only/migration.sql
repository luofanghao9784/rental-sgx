-- CreateEnum
CREATE TYPE "AuditOutcome" AS ENUM ('SUCCESS', 'FAILURE');

-- CreateEnum
CREATE TYPE "AuditIntegrityStatus" AS ENUM ('PASSED', 'MISMATCH', 'GAP_DETECTED');

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "seq_no" BIGSERIAL NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_name_masked" TEXT NOT NULL,
    "actor_roles_snapshot" TEXT[],
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "action_code" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "project_id" UUID,
    "room_id" UUID,
    "before_snapshot" JSONB,
    "after_snapshot" JSONB,
    "amount_before" DECIMAL(14,2),
    "amount_after" DECIMAL(14,2),
    "delta_amount" DECIMAL(14,2),
    "request_id" TEXT NOT NULL,
    "trace_id" TEXT,
    "idempotency_key" TEXT,
    "outcome" "AuditOutcome" NOT NULL,
    "reason" TEXT,
    "payload_hash" TEXT NOT NULL,
    "chain_scope_key" TEXT NOT NULL,
    "chain_seq" BIGINT,
    "prev_hash" TEXT,
    "entry_hash" TEXT,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_integrity_checks" (
    "id" UUID NOT NULL,
    "checked_at" TIMESTAMPTZ(6) NOT NULL,
    "chain_scope_key" TEXT NOT NULL,
    "from_seq_no" BIGINT NOT NULL,
    "to_seq_no" BIGINT NOT NULL,
    "checked_count" INTEGER NOT NULL,
    "status" "AuditIntegrityStatus" NOT NULL,
    "first_broken_seq_no" BIGINT,
    "batch_seal_hash" TEXT,
    "details" JSONB,

    CONSTRAINT "audit_integrity_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "audit_logs_seq_no_key" ON "audit_logs"("seq_no");

-- CreateIndex
CREATE INDEX "audit_logs_project_id_occurred_at_idx" ON "audit_logs"("project_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_resource_type_resource_id_occurred_at_idx" ON "audit_logs"("resource_type", "resource_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_actor_type_actor_id_occurred_at_idx" ON "audit_logs"("actor_type", "actor_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_action_code_occurred_at_idx" ON "audit_logs"("action_code", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_project_id_delta_amount_idx" ON "audit_logs"("project_id", "delta_amount");

-- CreateIndex
CREATE INDEX "audit_logs_chain_scope_key_seq_no_idx" ON "audit_logs"("chain_scope_key", "seq_no");

-- CreateIndex
CREATE UNIQUE INDEX "audit_logs_chain_scope_key_chain_seq_key" ON "audit_logs"("chain_scope_key", "chain_seq");

-- CreateIndex
CREATE INDEX "audit_integrity_checks_chain_scope_key_checked_at_idx" ON "audit_integrity_checks"("chain_scope_key", "checked_at" DESC);

-- AppendOnlyTrigger: prohibit UPDATE / DELETE on audit_logs (P-03 §5.2)
CREATE OR REPLACE FUNCTION "prevent_audit_log_mutation"()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'AUDIT_IMMUTABLE_VIOLATION' USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_audit_logs_prevent_mutation"
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION "prevent_audit_log_mutation"();

-- RolePermissionConvergence: restrict sgx_app to INSERT/SELECT on audit_logs (P-03 §5.2)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgx_app') THEN
        REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_logs" FROM "sgx_app";
        GRANT INSERT, SELECT ON TABLE "audit_logs" TO "sgx_app";
        GRANT USAGE, SELECT ON SEQUENCE "audit_logs_seq_no_seq" TO "sgx_app";
        GRANT INSERT, SELECT ON TABLE "audit_integrity_checks" TO "sgx_app";
    END IF;
END
$$;
