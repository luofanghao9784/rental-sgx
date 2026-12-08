-- CreateEnum
CREATE TYPE "CheckoutApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CheckoutApprovalAction" AS ENUM ('APPROVE', 'REJECT', 'RESUBMIT');

-- CreateEnum
CREATE TYPE "CheckoutRefundMode" AS ENUM ('ORIGINAL_ACCOUNT', 'EXCHANGE_TRANSFER');

-- CreateTable
CREATE TABLE "checkout_settlements" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "checkout_id" UUID NOT NULL,
    "inspection_version" INTEGER NOT NULL,
    "deposit_amount" DECIMAL(14,2) NOT NULL,
    "unpaid_rent_fee" DECIMAL(14,2) NOT NULL,
    "overdue_fee" DECIMAL(14,2) NOT NULL,
    "cleaning_fee" DECIMAL(14,2) NOT NULL,
    "damage_fee" DECIMAL(14,2) NOT NULL,
    "exchange_service_fee" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "deduction_total" DECIMAL(14,2) NOT NULL,
    "electric_balance" DECIMAL(14,2) NOT NULL,
    "unearned_rent_refund" DECIMAL(14,2) NOT NULL,
    "refundable_amount" DECIMAL(14,2) NOT NULL,
    "supplement_amount" DECIMAL(14,2) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "checkout_settlements_exchange_service_fee_zero_check" CHECK ("exchange_service_fee" = 0),

    CONSTRAINT "checkout_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_approval_nodes" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "checkout_id" UUID NOT NULL,
    "node_order" INTEGER NOT NULL,
    "role_code" "InternalRoleCode" NOT NULL,
    "status" "CheckoutApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "actor_id" UUID,
    "actor_name_masked" TEXT,
    "comment" TEXT,
    "acted_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "checkout_approval_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_approval_logs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "checkout_id" UUID NOT NULL,
    "node_order" INTEGER NOT NULL,
    "action" "CheckoutApprovalAction" NOT NULL,
    "actor_id" UUID NOT NULL,
    "actor_name_masked" TEXT NOT NULL,
    "comment" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "checkout_approval_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_refund_records" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "checkout_id" UUID NOT NULL,
    "refund_mode" "CheckoutRefundMode" NOT NULL,
    "refund_amount" DECIMAL(14,2) NOT NULL,
    "transfer_deposit_amount" DECIMAL(14,2) NOT NULL,
    "transfer_rent_amount" DECIMAL(14,2) NOT NULL,
    "actual_collect_amount" DECIMAL(14,2) NOT NULL,
    "original_account_snapshot" TEXT NOT NULL,
    "operator_id" UUID NOT NULL,
    "operator_name_masked" TEXT NOT NULL,
    "refunded_at" TIMESTAMPTZ(6) NOT NULL,
    "idempotency_key" TEXT NOT NULL,

    CONSTRAINT "checkout_refund_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "checkout_settlements_checkout_id_key" ON "checkout_settlements"("checkout_id");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_approval_nodes_checkout_id_node_order_key" ON "checkout_approval_nodes"("checkout_id", "node_order");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_approval_logs_checkout_id_idempotency_key_key" ON "checkout_approval_logs"("checkout_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_refund_records_checkout_id_key" ON "checkout_refund_records"("checkout_id");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_refund_records_idempotency_key_key" ON "checkout_refund_records"("idempotency_key");

-- AddForeignKey
ALTER TABLE "checkout_settlements" ADD CONSTRAINT "checkout_settlements_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_approval_nodes" ADD CONSTRAINT "checkout_approval_nodes_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_approval_logs" ADD CONSTRAINT "checkout_approval_logs_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_refund_records" ADD CONSTRAINT "checkout_refund_records_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

