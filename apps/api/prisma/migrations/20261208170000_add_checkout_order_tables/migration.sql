-- CreateEnum
CREATE TYPE "CheckoutType" AS ENUM ('NORMAL', 'EARLY_TENANT', 'EARLY_HOUSE_ISSUE', 'EXCHANGE');

-- CreateEnum
CREATE TYPE "CheckoutOrderStatus" AS ENUM ('APPLIED', 'INSPECTED', 'SETTLED', 'IN_APPROVAL', 'APPROVED', 'REJECTED', 'REFUNDED', 'CLOSED');

-- CreateTable
CREATE TABLE "checkout_orders" (
    "id" UUID NOT NULL,
    "checkout_no" TEXT NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "trigger_record_id" UUID,
    "checkout_type" "CheckoutType" NOT NULL,
    "apply_date" DATE NOT NULL,
    "expected_date" DATE NOT NULL,
    "notice_days" INTEGER NOT NULL,
    "early_termination" BOOLEAN NOT NULL,
    "amount_pending_confirm" BOOLEAN NOT NULL,
    "status" "CheckoutOrderStatus" NOT NULL DEFAULT 'APPLIED',
    "current_approval_node" INTEGER,
    "current_inspection_id" UUID,
    "refund_deadline" DATE,
    "replenish_deadline" DATE,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "checkout_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_inspections" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "checkout_id" UUID NOT NULL,
    "inspection_version" INTEGER NOT NULL,
    "inspected_date" DATE NOT NULL,
    "meter_reading" DECIMAL(14,2) NOT NULL,
    "is_latest" BOOLEAN NOT NULL,
    "reinspect_reason" TEXT,
    "inspector_id" UUID NOT NULL,
    "inspector_name_masked" TEXT NOT NULL,
    "confirmed_at" TIMESTAMPTZ(6) NOT NULL,
    "idempotency_key" TEXT NOT NULL,

    CONSTRAINT "checkout_inspections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_inspection_items" (
    "id" UUID NOT NULL,
    "inspection_id" UUID NOT NULL,
    "handover_item_id" UUID,
    "item_name" TEXT NOT NULL,
    "is_intact" BOOLEAN NOT NULL,
    "damage_amount" DECIMAL(14,2) NOT NULL,
    "evidence_file_id" UUID,
    "remark" TEXT,

    CONSTRAINT "checkout_inspection_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "checkout_orders_checkout_no_key" ON "checkout_orders"("checkout_no");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_orders_contract_id_key" ON "checkout_orders"("contract_id");

-- CreateIndex
CREATE INDEX "checkout_orders_project_id_status_idx" ON "checkout_orders"("project_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_inspections_checkout_id_inspection_version_key" ON "checkout_inspections"("checkout_id", "inspection_version");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_inspections_checkout_id_idempotency_key_key" ON "checkout_inspections"("checkout_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_inspection_items_evidence_file_id_key" ON "checkout_inspection_items"("evidence_file_id");

-- AddForeignKey
ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_trigger_record_id_fkey" FOREIGN KEY ("trigger_record_id") REFERENCES "checkout_trigger_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_inspections" ADD CONSTRAINT "checkout_inspections_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_inspection_items" ADD CONSTRAINT "checkout_inspection_items_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "checkout_inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_inspection_items" ADD CONSTRAINT "checkout_inspection_items_handover_item_id_fkey" FOREIGN KEY ("handover_item_id") REFERENCES "move_in_handover_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

