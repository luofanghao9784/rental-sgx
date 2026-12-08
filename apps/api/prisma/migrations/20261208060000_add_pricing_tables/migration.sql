-- CreateEnum
CREATE TYPE "ScopeTier" AS ENUM ('PROJECT', 'BUILDING', 'ROOM');

-- CreateEnum
CREATE TYPE "RoomPricingStatus" AS ENUM ('UNPRICED', 'PRICED', 'LOCKED_BY_CONTRACT');

-- CreateTable
CREATE TABLE "pricing_rules" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "scope_type" "ScopeTier" NOT NULL,
    "scope_id" UUID NOT NULL,
    "rule_key" TEXT NOT NULL DEFAULT 'rent_price_cap',
    "layout_scope_key" TEXT NOT NULL,
    "unit_price_min" DECIMAL(14,2),
    "unit_price_max" DECIMAL(14,2),
    "public_unit_price" DECIMAL(14,2),
    "assessed_rent" DECIMAL(14,2),
    "refined_rent_cap_ratio" DECIMAL(14,4),
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pricing_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pricing_rules_unit_price_min_positive_check" CHECK ("unit_price_min" IS NULL OR "unit_price_min" > 0),
    CONSTRAINT "pricing_rules_unit_price_max_positive_check" CHECK ("unit_price_max" IS NULL OR "unit_price_max" > 0),
    CONSTRAINT "pricing_rules_public_unit_price_positive_check" CHECK ("public_unit_price" IS NULL OR "public_unit_price" > 0),
    CONSTRAINT "pricing_rules_assessed_rent_positive_check" CHECK ("assessed_rent" IS NULL OR "assessed_rent" > 0),
    CONSTRAINT "pricing_rules_unit_price_range_check" CHECK ("unit_price_min" IS NULL OR "unit_price_max" IS NULL OR "unit_price_max" >= "unit_price_min"),
    CONSTRAINT "pricing_rules_refined_rent_cap_ratio_range_check" CHECK ("refined_rent_cap_ratio" IS NULL OR ("refined_rent_cap_ratio" > 0 AND "refined_rent_cap_ratio" <= 1.0000))
);

-- CreateTable
CREATE TABLE "room_pricings" (
    "id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "unit_price" DECIMAL(14,2),
    "monthly_rent" DECIMAL(14,2),
    "applied_public_unit_price" DECIMAL(14,2),
    "applied_assessed_rent" DECIMAL(14,2),
    "applied_refined_cap_ratio" DECIMAL(14,4),
    "pricing_status" "RoomPricingStatus" NOT NULL DEFAULT 'UNPRICED',
    "version" INTEGER NOT NULL DEFAULT 0,
    "priced_by" UUID,
    "priced_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "room_pricings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_pricings_unit_price_positive_check" CHECK ("unit_price" IS NULL OR "unit_price" > 0),
    CONSTRAINT "room_pricings_monthly_rent_positive_check" CHECK ("monthly_rent" IS NULL OR "monthly_rent" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "pricing_rules_scope_rule_layout_key" ON "pricing_rules"("project_id", "scope_type", "scope_id", "rule_key", "layout_scope_key");

-- CreateIndex
CREATE INDEX "pricing_rules_project_id_rule_key_idx" ON "pricing_rules"("project_id", "rule_key");

-- CreateIndex
CREATE UNIQUE INDEX "room_pricings_room_id_key" ON "room_pricings"("room_id");

-- CreateIndex
CREATE INDEX "room_pricings_project_id_pricing_status_idx" ON "room_pricings"("project_id", "pricing_status");

-- AddForeignKey
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_pricings" ADD CONSTRAINT "room_pricings_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_pricings" ADD CONSTRAINT "room_pricings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
