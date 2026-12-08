-- CreateEnum
CREATE TYPE "LandlordPayablePhaseCode" AS ENUM ('CULTIVATION', 'TWO_MONTH', 'FOUR_MONTH', 'MONTHLY');

-- CreateEnum
CREATE TYPE "PayableItemKind" AS ENUM ('RENT', 'PROPERTY_FEE', 'WELFARE_DEDUCTION');

-- CreateTable
CREATE TABLE "landlord_payable_settlements" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "entrust_party_id" UUID NOT NULL,
    "phase_code" "LandlordPayablePhaseCode" NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "effective_from" DATE NOT NULL,
    "cumulative_area_sqm" DECIMAL(14,2) NOT NULL,
    "rent_unit_price" DECIMAL(14,2) NOT NULL,
    "property_unit_price" DECIMAL(14,2) NOT NULL,
    "total_payable" DECIMAL(14,2) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "landlord_payable_settlements_area_non_negative_check" CHECK ("cumulative_area_sqm" >= 0),
    CONSTRAINT "landlord_payable_settlements_rent_price_non_negative_check" CHECK ("rent_unit_price" >= 0),
    CONSTRAINT "landlord_payable_settlements_property_price_non_negative_check" CHECK ("property_unit_price" >= 0),
    CONSTRAINT "landlord_payable_settlements_total_payable_non_negative_check" CHECK ("total_payable" >= 0),
    CONSTRAINT "landlord_payable_settlements_version_non_negative_check" CHECK ("version" >= 0),

    CONSTRAINT "landlord_payable_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "landlord_payable_items" (
    "id" UUID NOT NULL,
    "settlement_id" UUID NOT NULL,
    "item_kind" "PayableItemKind" NOT NULL,
    "months_count" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "note" TEXT,

    CONSTRAINT "landlord_payable_items_months_count_positive_check" CHECK ("months_count" > 0),
    CONSTRAINT "landlord_payable_items_amount_non_negative_check" CHECK ("amount" >= 0),

    CONSTRAINT "landlord_payable_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "landlord_payable_settlements_period_key" ON "landlord_payable_settlements"("project_id", "period_start", "period_end");

-- AddForeignKey
ALTER TABLE "landlord_payable_settlements" ADD CONSTRAINT "landlord_payable_settlements_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landlord_payable_settlements" ADD CONSTRAINT "landlord_payable_settlements_entrust_party_id_fkey" FOREIGN KEY ("entrust_party_id") REFERENCES "entrust_parties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landlord_payable_items" ADD CONSTRAINT "landlord_payable_items_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "landlord_payable_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

