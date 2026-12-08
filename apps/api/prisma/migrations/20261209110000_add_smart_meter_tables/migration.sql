-- CreateEnum
CREATE TYPE "MeterVendorCode" AS ENUM ('ZHIFANG_TECH', 'SIMULATED');

-- CreateEnum
CREATE TYPE "MeterGatewayMode" AS ENUM ('SIMULATED_STUB', 'REAL_GATEWAY');

-- CreateEnum
CREATE TYPE "MeterPowerState" AS ENUM ('ON', 'OFF');

-- CreateEnum
CREATE TYPE "MeterStatus" AS ENUM ('ACTIVE', 'MAINTENANCE', 'DECOMMISSIONED');

-- CreateEnum
CREATE TYPE "MeterTariffScopeType" AS ENUM ('PROJECT', 'BUILDING', 'ROOM');

-- CreateEnum
CREATE TYPE "MeterReadingSource" AS ENUM ('GATEWAY_SYNC', 'SIMULATED_STUB');

-- CreateEnum
CREATE TYPE "MeterPowerCommandType" AS ENUM ('CUT_OFF', 'RESTORE');

-- CreateEnum
CREATE TYPE "MeterPowerCommandReason" AS ENUM ('BALANCE_DEPLETED', 'RECHARGED', 'MANUAL');

-- CreateEnum
CREATE TYPE "MeterPowerCommandStatus" AS ENUM ('SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "smart_meters" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "building_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "meter_no" TEXT NOT NULL,
    "vendor_code" "MeterVendorCode" NOT NULL,
    "gateway_mode" "MeterGatewayMode" NOT NULL,
    "balance_yuan" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "last_reading_kwh" DECIMAL(14,4) NOT NULL DEFAULT 0.0000,
    "last_read_at" TIMESTAMPTZ(6),
    "power_state" "MeterPowerState" NOT NULL DEFAULT 'ON',
    "status" "MeterStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "smart_meters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meter_tariff_rules" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "scope_type" "MeterTariffScopeType" NOT NULL,
    "scope_id" UUID NOT NULL,
    "utility_base_price" DECIMAL(14,4),
    "markup_per_kwh" DECIMAL(14,4),
    "low_balance_threshold" DECIMAL(14,2),
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "meter_tariff_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "meter_tariff_rules_utility_base_price_positive_check" CHECK ("utility_base_price" IS NULL OR "utility_base_price" > 0),
    CONSTRAINT "meter_tariff_rules_markup_per_kwh_non_negative_check" CHECK ("markup_per_kwh" IS NULL OR "markup_per_kwh" >= 0),
    CONSTRAINT "meter_tariff_rules_low_balance_threshold_positive_check" CHECK ("low_balance_threshold" IS NULL OR "low_balance_threshold" > 0)
);

-- CreateTable
CREATE TABLE "meter_reading_records" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "meter_id" UUID NOT NULL,
    "prev_reading_kwh" DECIMAL(14,4) NOT NULL,
    "curr_reading_kwh" DECIMAL(14,4) NOT NULL,
    "delta_kwh" DECIMAL(14,4) NOT NULL,
    "effective_unit_price" DECIMAL(14,4) NOT NULL,
    "deducted_amount" DECIMAL(14,2) NOT NULL,
    "balance_before" DECIMAL(14,2) NOT NULL,
    "balance_after" DECIMAL(14,2) NOT NULL,
    "source" "MeterReadingSource" NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "meter_reading_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meter_recharge_records" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "meter_id" UUID NOT NULL,
    "tenant_profile_id" UUID,
    "amount" DECIMAL(14,2) NOT NULL,
    "balance_before" DECIMAL(14,2) NOT NULL,
    "balance_after" DECIMAL(14,2) NOT NULL,
    "channel" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "operator_type" "ActorType" NOT NULL,
    "operator_id" UUID NOT NULL,
    "recharged_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "meter_recharge_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meter_power_commands" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "meter_id" UUID NOT NULL,
    "command_type" "MeterPowerCommandType" NOT NULL,
    "trigger_reason" "MeterPowerCommandReason" NOT NULL,
    "gateway_mode" "MeterGatewayMode" NOT NULL,
    "status" "MeterPowerCommandStatus" NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "error_code" TEXT,
    "executed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "meter_power_commands_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "smart_meters_room_id_key" ON "smart_meters"("room_id");

-- CreateIndex
CREATE UNIQUE INDEX "smart_meters_meter_no_key" ON "smart_meters"("meter_no");

-- CreateIndex
CREATE INDEX "smart_meters_project_id_power_state_idx" ON "smart_meters"("project_id", "power_state");

-- CreateIndex
CREATE UNIQUE INDEX "meter_tariff_rules_project_id_scope_type_scope_id_key" ON "meter_tariff_rules"("project_id", "scope_type", "scope_id");

-- CreateIndex
CREATE UNIQUE INDEX "meter_reading_records_meter_id_idempotency_key_key" ON "meter_reading_records"("meter_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "meter_reading_records_meter_id_read_at_idx" ON "meter_reading_records"("meter_id", "read_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "meter_recharge_records_meter_id_idempotency_key_key" ON "meter_recharge_records"("meter_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "meter_recharge_records_meter_id_recharged_at_idx" ON "meter_recharge_records"("meter_id", "recharged_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "meter_power_commands_meter_id_idempotency_key_key" ON "meter_power_commands"("meter_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "smart_meters" ADD CONSTRAINT "smart_meters_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_meters" ADD CONSTRAINT "smart_meters_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_meters" ADD CONSTRAINT "smart_meters_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meter_tariff_rules" ADD CONSTRAINT "meter_tariff_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meter_reading_records" ADD CONSTRAINT "meter_reading_records_meter_id_fkey" FOREIGN KEY ("meter_id") REFERENCES "smart_meters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meter_recharge_records" ADD CONSTRAINT "meter_recharge_records_meter_id_fkey" FOREIGN KEY ("meter_id") REFERENCES "smart_meters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meter_power_commands" ADD CONSTRAINT "meter_power_commands_meter_id_fkey" FOREIGN KEY ("meter_id") REFERENCES "smart_meters"("id") ON DELETE CASCADE ON UPDATE CASCADE;
