-- CreateEnum
CREATE TYPE "WorkOrderCategory" AS ENUM ('REPAIR');

-- CreateEnum
CREATE TYPE "WorkOrderSource" AS ENUM ('WECHAT_TENANT', 'INTERNAL_STAFF');

-- CreateEnum
CREATE TYPE "WorkOrderStatus" AS ENUM ('PENDING_ACCEPTANCE', 'IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "WorkOrderResponsibility" AS ENUM ('TENANT_LIABILITY', 'LANDLORD_LIABILITY');

-- CreateEnum
CREATE TYPE "WorkOrderAttachmentStage" AS ENUM ('REPORT', 'COMPLETION');

-- CreateTable
CREATE TABLE "work_orders" (
    "id" UUID NOT NULL,
    "order_no" TEXT NOT NULL,
    "order_category" "WorkOrderCategory" NOT NULL DEFAULT 'REPAIR',
    "source" "WorkOrderSource" NOT NULL,
    "status" "WorkOrderStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "project_id" UUID NOT NULL,
    "building_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "contract_id" UUID,
    "tenant_profile_id" UUID,
    "description" TEXT NOT NULL,
    "responsibility_type" "WorkOrderResponsibility",
    "responsibility_reason" TEXT,
    "judged_by_actor_type" "ActorType",
    "judged_by_actor_id" TEXT,
    "judged_by_name_masked" TEXT,
    "judged_at" TIMESTAMPTZ(6),
    "repair_fee_amount" DECIMAL(14,2),
    "assigned_staff_id" UUID,
    "submitted_by_actor_type" "ActorType" NOT NULL,
    "submitted_by_actor_id" TEXT NOT NULL,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "completion_note" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "work_orders_repair_fee_amount_non_negative_check" CHECK ("repair_fee_amount" IS NULL OR "repair_fee_amount" >= 0),
    CONSTRAINT "work_orders_version_non_negative_check" CHECK ("version" >= 0),

    CONSTRAINT "work_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_order_attachments" (
    "id" UUID NOT NULL,
    "work_order_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "stage" "WorkOrderAttachmentStage" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_order_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "work_orders_order_no_key" ON "work_orders"("order_no");

-- CreateIndex
CREATE INDEX "work_orders_project_id_status_submitted_at_idx" ON "work_orders"("project_id", "status", "submitted_at");

-- CreateIndex
CREATE INDEX "work_orders_room_id_status_idx" ON "work_orders"("room_id", "status");

-- CreateIndex
CREATE INDEX "work_orders_tenant_profile_id_submitted_at_idx" ON "work_orders"("tenant_profile_id", "submitted_at");

-- CreateIndex
CREATE UNIQUE INDEX "work_orders_project_id_submitted_by_actor_type_submitted_by_key" ON "work_orders"("project_id", "submitted_by_actor_type", "submitted_by_actor_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "work_order_attachments_file_id_key" ON "work_order_attachments"("file_id");

-- CreateIndex
CREATE INDEX "work_order_attachments_work_order_id_stage_idx" ON "work_order_attachments"("work_order_id", "stage");

-- AddForeignKey
ALTER TABLE "work_order_attachments" ADD CONSTRAINT "work_order_attachments_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

