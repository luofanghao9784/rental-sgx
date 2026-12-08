-- CreateEnum
CREATE TYPE "EarnestDepositStatus" AS ENUM ('HELD', 'OFFSET', 'REFUNDED', 'FORFEITED');

-- CreateEnum
CREATE TYPE "EarnestOffsetMode" AS ENUM ('RENT', 'DEPOSIT');

-- CreateEnum
CREATE TYPE "HandoverDoorLockStatus" AS ENUM ('PROVISIONED', 'FAILED_WITH_REMARK');

-- CreateEnum
CREATE TYPE "HandoverItemCondition" AS ENUM ('INTACT', 'DAMAGED');

-- CreateEnum
CREATE TYPE "ExchangeReasonCategory" AS ENUM ('HOUSE_ISSUE');

-- CreateEnum
CREATE TYPE "ExchangeChainStatus" AS ENUM ('INITIATED', 'APPROVED', 'SETTLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CheckoutSettlementBranch" AS ENUM ('CONTRACT_EXPIRY', 'EARLY_TENANT_REASON', 'EARLY_HOUSE_ISSUE');

-- CreateTable
CREATE TABLE "room_status_histories" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "from_status" "RoomStatus" NOT NULL,
    "to_status" "RoomStatus" NOT NULL,
    "event_type" TEXT NOT NULL,
    "contract_id" UUID,
    "checkout_id" UUID,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_name_masked" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "room_status_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_earnest_deposits" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "tenant_ref_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "status" "EarnestDepositStatus" NOT NULL,
    "offset_mode" "EarnestOffsetMode",
    "offset_contract_id" UUID,
    "forfeit_reason" TEXT,
    "received_at" TIMESTAMPTZ NOT NULL,
    "settled_at" TIMESTAMPTZ,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "room_earnest_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "move_in_handovers" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "signed_date" DATE NOT NULL,
    "meter_reading" DECIMAL(14,2) NOT NULL,
    "door_lock_status" "HandoverDoorLockStatus" NOT NULL,
    "gateway_ref_id" TEXT,
    "remark" TEXT,
    "attachment_file_id" UUID,
    "signer_id" UUID NOT NULL,
    "signer_name_masked" TEXT NOT NULL,
    "signed_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "move_in_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "move_in_handover_items" (
    "id" UUID NOT NULL,
    "handover_id" UUID NOT NULL,
    "source_item_id" UUID,
    "name" TEXT NOT NULL,
    "category" "FurnitureCategory" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "brand_model" TEXT,
    "condition" "HandoverItemCondition" NOT NULL,
    "note" TEXT,

    CONSTRAINT "move_in_handover_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_exchange_chains" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "source_contract_id" UUID NOT NULL,
    "source_room_id" UUID NOT NULL,
    "target_room_id" UUID NOT NULL,
    "target_contract_id" UUID,
    "checkout_trigger_id" UUID,
    "reason_category" "ExchangeReasonCategory" NOT NULL,
    "house_issue_reason" TEXT NOT NULL,
    "evidence_file_id" UUID,
    "service_fee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "chain_status" "ExchangeChainStatus" NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "room_exchange_chains_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_exchange_chains_service_fee_non_negative_check" CHECK ("service_fee" >= 0)
);

-- CreateTable
CREATE TABLE "checkout_trigger_records" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "apply_date" DATE NOT NULL,
    "expected_date" DATE NOT NULL,
    "notice_days" INTEGER NOT NULL,
    "early_termination" BOOLEAN NOT NULL,
    "settlement_branch" "CheckoutSettlementBranch" NOT NULL,
    "house_issue_reason" TEXT,
    "amount_pending_confirm" BOOLEAN NOT NULL,
    "triggered_by_actor_type" "ActorType" NOT NULL,
    "triggered_by_actor_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkout_trigger_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "room_status_histories_room_id_idempotency_key_key" ON "room_status_histories"("room_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "room_status_histories_project_id_room_id_occurred_at_idx" ON "room_status_histories"("project_id", "room_id", "occurred_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "room_earnest_deposits_offset_contract_id_key" ON "room_earnest_deposits"("offset_contract_id");

-- CreateIndex
CREATE INDEX "room_earnest_deposits_project_id_room_id_status_idx" ON "room_earnest_deposits"("project_id", "room_id", "status");

-- 同一房间至多一笔 HELD 有效留房定金（部分唯一索引，Prisma schema 无法表达）
CREATE UNIQUE INDEX "room_earnest_deposits_room_id_held_key" ON "room_earnest_deposits"("room_id") WHERE "status" = 'HELD';

-- CreateIndex
CREATE UNIQUE INDEX "move_in_handovers_contract_id_key" ON "move_in_handovers"("contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "move_in_handovers_attachment_file_id_key" ON "move_in_handovers"("attachment_file_id");

-- CreateIndex
CREATE INDEX "move_in_handover_items_handover_id_idx" ON "move_in_handover_items"("handover_id");

-- CreateIndex
CREATE UNIQUE INDEX "room_exchange_chains_source_contract_id_key" ON "room_exchange_chains"("source_contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "room_exchange_chains_target_contract_id_key" ON "room_exchange_chains"("target_contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "room_exchange_chains_evidence_file_id_key" ON "room_exchange_chains"("evidence_file_id");

-- CreateIndex
CREATE INDEX "room_exchange_chains_project_id_chain_status_idx" ON "room_exchange_chains"("project_id", "chain_status");

-- 同一目标房间至多一条未结换房链（INITIATED/APPROVED），防并发占用
CREATE UNIQUE INDEX "room_exchange_chains_target_room_id_active_key" ON "room_exchange_chains"("target_room_id") WHERE "chain_status" IN ('INITIATED', 'APPROVED');

-- CreateIndex
CREATE UNIQUE INDEX "checkout_trigger_records_contract_id_key" ON "checkout_trigger_records"("contract_id");

-- CreateIndex
CREATE INDEX "checkout_trigger_records_project_id_room_id_idx" ON "checkout_trigger_records"("project_id", "room_id");

-- AddForeignKey
ALTER TABLE "room_status_histories" ADD CONSTRAINT "room_status_histories_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_status_histories" ADD CONSTRAINT "room_status_histories_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_earnest_deposits" ADD CONSTRAINT "room_earnest_deposits_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_earnest_deposits" ADD CONSTRAINT "room_earnest_deposits_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_earnest_deposits" ADD CONSTRAINT "room_earnest_deposits_tenant_ref_id_fkey" FOREIGN KEY ("tenant_ref_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "move_in_handovers" ADD CONSTRAINT "move_in_handovers_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "move_in_handovers" ADD CONSTRAINT "move_in_handovers_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "move_in_handover_items" ADD CONSTRAINT "move_in_handover_items_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "move_in_handovers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_exchange_chains" ADD CONSTRAINT "room_exchange_chains_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_trigger_records" ADD CONSTRAINT "checkout_trigger_records_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
