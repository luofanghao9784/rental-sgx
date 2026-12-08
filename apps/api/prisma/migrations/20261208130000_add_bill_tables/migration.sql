-- CreateEnum
CREATE TYPE "BillKind" AS ENUM ('RENT', 'DEPOSIT', 'OTHER');

-- CreateEnum
CREATE TYPE "BillStatus" AS ENUM ('UNPAID', 'PARTIAL', 'PAID', 'OVERDUE');

-- CreateEnum
CREATE TYPE "BillLineKind" AS ENUM ('RENT', 'DEPOSIT', 'LATE_FEE', 'PARKING_FEE', 'OTHER');

-- CreateTable
CREATE TABLE "bills" (
    "id" UUID NOT NULL,
    "bill_no" TEXT NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "tenant_ref_id" UUID NOT NULL,
    "bill_kind" "BillKind" NOT NULL,
    "period_no" INTEGER NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "monthly_rent" DECIMAL(14,2) NOT NULL,
    "receivable_amount" DECIMAL(14,2) NOT NULL,
    "received_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "waived_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "status" "BillStatus" NOT NULL,
    "invoice_required" BOOLEAN NOT NULL DEFAULT false,
    "invoice_type" TEXT,
    "invoice_issued" BOOLEAN NOT NULL DEFAULT false,
    "invoice_record_id" UUID,
    "terminated" BOOLEAN NOT NULL DEFAULT false,
    "terminated_at" DATE,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "bills_monthly_rent_non_negative_check" CHECK ("monthly_rent" >= 0),
    CONSTRAINT "bills_receivable_amount_non_negative_check" CHECK ("receivable_amount" >= 0),
    CONSTRAINT "bills_received_amount_non_negative_check" CHECK ("received_amount" >= 0),
    CONSTRAINT "bills_waived_amount_non_negative_check" CHECK ("waived_amount" >= 0),
    CONSTRAINT "bills_version_non_negative_check" CHECK ("version" >= 0),

    CONSTRAINT "bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_lines" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "line_kind" "BillLineKind" NOT NULL,
    "label" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "accrued_for_date" DATE,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bill_lines_amount_non_negative_check" CHECK ("amount" >= 0),

    CONSTRAINT "bill_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bills_bill_no_key" ON "bills"("bill_no");

-- CreateIndex
CREATE INDEX "bills_project_id_status_due_date_idx" ON "bills"("project_id", "status", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "bills_contract_id_bill_kind_period_no_key" ON "bills"("contract_id", "bill_kind", "period_no");

-- CreateIndex
CREATE INDEX "bill_lines_bill_id_line_kind_idx" ON "bill_lines"("bill_id", "line_kind");

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_tenant_ref_id_fkey" FOREIGN KEY ("tenant_ref_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

