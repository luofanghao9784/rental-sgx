-- CreateEnum
CREATE TYPE "RoomLayoutType" AS ENUM ('TWO_BEDROOM', 'THREE_BEDROOM');

-- CreateEnum
CREATE TYPE "RoomStatus" AS ENUM ('UNCLEARED', 'AVAILABLE', 'OCCUPIED', 'CHECKING_OUT');

-- CreateEnum
CREATE TYPE "BroadbandPaymentMethod" AS ENUM ('UNIFIED', 'TENANT_SELF');

-- CreateEnum
CREATE TYPE "BroadbandStatus" AS ENUM ('NOT_OPENED', 'ACTIVE', 'SUSPENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DoorLockStatus" AS ENUM ('NOT_PROVISIONED', 'ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "FurnitureCategory" AS ENUM ('FURNITURE', 'APPLIANCE');

-- CreateEnum
CREATE TYPE "FurnitureItemStatus" AS ENUM ('PENDING', 'CONFIGURED');

-- CreateEnum
CREATE TYPE "BroadbandAction" AS ENUM ('OPEN', 'SUSPEND', 'CANCEL');

-- CreateEnum
CREATE TYPE "DoorLockAction" AS ENUM ('GRANT', 'REVOKE');

-- CreateEnum
CREATE TYPE "DoorLockGatewayResult" AS ENUM ('SUCCESS', 'TIMEOUT', 'FAILED');

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contracted_area_sqm" DECIMAL(14,2) NOT NULL,
    "cumulative_handover_area_sqm" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "handover_date" DATE NOT NULL,
    "first_batch_price_low" DECIMAL(14,2),
    "first_batch_price_high" DECIMAL(14,2),
    "first_batch_release_count" INTEGER,
    "occupancy_target" DECIMAL(14,4),
    "electricity_unit_price" DECIMAL(14,2),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "buildings" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "floor_count" INTEGER NOT NULL,
    "rooms_per_floor" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "buildings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rooms" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "building_id" UUID NOT NULL,
    "room_number" TEXT NOT NULL,
    "floor" INTEGER NOT NULL,
    "unit_no" INTEGER NOT NULL,
    "layout_type" "RoomLayoutType" NOT NULL,
    "area_sqm" DECIMAL(14,2) NOT NULL,
    "area_pending" BOOLEAN NOT NULL DEFAULT true,
    "is_furnished_decoration" BOOLEAN NOT NULL DEFAULT true,
    "status" "RoomStatus" NOT NULL DEFAULT 'UNCLEARED',
    "readiness" BOOLEAN NOT NULL DEFAULT false,
    "furniture_version" INTEGER NOT NULL DEFAULT 0,
    "broadband_payment_method" "BroadbandPaymentMethod",
    "broadband_status" "BroadbandStatus" NOT NULL DEFAULT 'NOT_OPENED',
    "door_lock_status" "DoorLockStatus" NOT NULL DEFAULT 'NOT_PROVISIONED',
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_furniture_items" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" "FurnitureCategory" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "brand_model" TEXT,
    "status" "FurnitureItemStatus" NOT NULL DEFAULT 'PENDING',
    "reference_value" DECIMAL(14,2),
    "is_draft_sample" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "room_furniture_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_broadband_events" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "action" "BroadbandAction" NOT NULL,
    "payment_method" "BroadbandPaymentMethod" NOT NULL,
    "account_no" TEXT,
    "operator_id" UUID NOT NULL,
    "operated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "remark" TEXT,

    CONSTRAINT "room_broadband_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_door_lock_events" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "contract_id" UUID,
    "action" "DoorLockAction" NOT NULL,
    "gateway_result" "DoorLockGatewayResult" NOT NULL,
    "gateway_ref_id" TEXT,
    "credential_digest" TEXT,
    "operator_id" UUID NOT NULL,
    "operated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "remark" TEXT,

    CONSTRAINT "room_door_lock_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_handover_batches" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "batch_no" TEXT NOT NULL,
    "handover_date" DATE NOT NULL,
    "area_sqm" DECIMAL(14,2) NOT NULL,
    "cumulative_area_sqm" DECIMAL(14,2) NOT NULL,
    "attachment_file_id" UUID,
    "operator_id" UUID NOT NULL,
    "remark" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_handover_batches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "projects_code_key" ON "projects"("code");

-- CreateIndex
CREATE INDEX "buildings_project_id_idx" ON "buildings"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "buildings_project_id_code_key" ON "buildings"("project_id", "code");

-- CreateIndex
CREATE INDEX "rooms_project_id_building_id_idx" ON "rooms"("project_id", "building_id");

-- CreateIndex
CREATE UNIQUE INDEX "rooms_project_id_room_number_key" ON "rooms"("project_id", "room_number");

-- CreateIndex
CREATE UNIQUE INDEX "rooms_building_id_floor_unit_no_key" ON "rooms"("building_id", "floor", "unit_no");

-- CreateIndex
CREATE INDEX "room_furniture_items_project_id_room_id_idx" ON "room_furniture_items"("project_id", "room_id");

-- CreateIndex
CREATE UNIQUE INDEX "room_furniture_items_room_id_name_key" ON "room_furniture_items"("room_id", "name");

-- CreateIndex
CREATE INDEX "room_broadband_events_project_id_room_id_operated_at_idx" ON "room_broadband_events"("project_id", "room_id", "operated_at");

-- CreateIndex
CREATE INDEX "room_door_lock_events_project_id_room_id_operated_at_idx" ON "room_door_lock_events"("project_id", "room_id", "operated_at");

-- CreateIndex
CREATE UNIQUE INDEX "project_handover_batches_attachment_file_id_key" ON "project_handover_batches"("attachment_file_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_handover_batches_project_id_handover_date_key" ON "project_handover_batches"("project_id", "handover_date");

-- CreateIndex
CREATE UNIQUE INDEX "project_handover_batches_project_id_batch_no_key" ON "project_handover_batches"("project_id", "batch_no");

-- AddForeignKey
ALTER TABLE "buildings" ADD CONSTRAINT "buildings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_furniture_items" ADD CONSTRAINT "room_furniture_items_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_broadband_events" ADD CONSTRAINT "room_broadband_events_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_door_lock_events" ADD CONSTRAINT "room_door_lock_events_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_handover_batches" ADD CONSTRAINT "project_handover_batches_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

