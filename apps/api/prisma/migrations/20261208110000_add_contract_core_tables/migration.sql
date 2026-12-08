-- CreateEnum
CREATE TYPE "ContractLeaseMode" AS ENUM ('INDIVIDUAL', 'ENTERPRISE');

-- CreateEnum
CREATE TYPE "ContractStatus" AS ENUM ('ACTIVE', 'RENEWED', 'TERMINATED', 'RESCINDED');

-- CreateEnum
CREATE TYPE "HousingFilingStatus" AS ENUM ('PENDING_ENTRY', 'ENTERED', 'UNDER_FINAL_REVIEW', 'FILED', 'FINAL_REVIEW_REJECTED');

-- CreateEnum
CREATE TYPE "PoliceFilingStatus" AS ENUM ('REGISTERED', 'PENDING_ENTRY', 'ENTERED', 'UNDER_FINAL_REVIEW', 'FILED', 'FINAL_REVIEW_REJECTED');

-- CreateTable
CREATE TABLE "contracts" (
    "id" UUID NOT NULL,
    "contract_no" TEXT NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "tenant_ref_id" UUID NOT NULL,
    "entrust_party_id" UUID NOT NULL,
    "lease_mode" "ContractLeaseMode" NOT NULL,
    "enterprise_name" TEXT,
    "lessor_name_snapshot" TEXT NOT NULL,
    "sign_date" DATE NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "monthly_rent" DECIMAL(14,2) NOT NULL,
    "unit_price" DECIMAL(14,2),
    "lease_term_months" INTEGER NOT NULL,
    "payment_method" "ContractPaymentMethod" NOT NULL,
    "pay_ahead_days" INTEGER NOT NULL,
    "deposit_amount" DECIMAL(14,2) NOT NULL,
    "overdue_daily_rate" DECIMAL(14,4) NOT NULL,
    "termination_overdue_days" INTEGER NOT NULL,
    "deposit_refund_days" INTEGER NOT NULL,
    "round_partial_month_up" BOOLEAN NOT NULL,
    "parameter_config_version" INTEGER NOT NULL,
    "parent_contract_id" UUID,
    "status" "ContractStatus" NOT NULL DEFAULT 'ACTIVE',
    "housing_filing_status" "HousingFilingStatus" NOT NULL DEFAULT 'PENDING_ENTRY',
    "housing_filing_no" TEXT,
    "police_filing_status" "PoliceFilingStatus",
    "scan_file_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contracts_lease_term_months_positive_check" CHECK ("lease_term_months" > 0),
    CONSTRAINT "contracts_monthly_rent_non_negative_check" CHECK ("monthly_rent" >= 0),
    CONSTRAINT "contracts_unit_price_non_negative_check" CHECK ("unit_price" IS NULL OR "unit_price" >= 0),
    CONSTRAINT "contracts_deposit_amount_non_negative_check" CHECK ("deposit_amount" >= 0),
    CONSTRAINT "contracts_overdue_daily_rate_non_negative_check" CHECK ("overdue_daily_rate" >= 0),
    CONSTRAINT "contracts_pay_ahead_days_non_negative_check" CHECK ("pay_ahead_days" >= 0),
    CONSTRAINT "contracts_termination_overdue_days_positive_check" CHECK ("termination_overdue_days" > 0),
    CONSTRAINT "contracts_deposit_refund_days_positive_check" CHECK ("deposit_refund_days" > 0),
    CONSTRAINT "contracts_parameter_config_version_non_negative_check" CHECK ("parameter_config_version" >= 0),
    CONSTRAINT "contracts_version_non_negative_check" CHECK ("version" >= 0),

    CONSTRAINT "contracts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "contracts_contract_no_key" ON "contracts"("contract_no");

-- CreateIndex
CREATE UNIQUE INDEX "contracts_scan_file_id_key" ON "contracts"("scan_file_id");

-- CreateIndex
CREATE INDEX "contracts_project_id_status_housing_filing_status_idx" ON "contracts"("project_id", "status", "housing_filing_status");

-- CreateIndex
CREATE INDEX "contracts_room_id_status_idx" ON "contracts"("room_id", "status");

-- 同一房间至多一份 ACTIVE 合同（部分唯一索引，Prisma schema 无法表达，仅迁移 SQL 维护）
CREATE UNIQUE INDEX "contracts_active_room_id_key" ON "contracts"("room_id") WHERE "status" = 'ACTIVE';

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_tenant_ref_id_fkey" FOREIGN KEY ("tenant_ref_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_entrust_party_id_fkey" FOREIGN KEY ("entrust_party_id") REFERENCES "entrust_parties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_parent_contract_id_fkey" FOREIGN KEY ("parent_contract_id") REFERENCES "contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

