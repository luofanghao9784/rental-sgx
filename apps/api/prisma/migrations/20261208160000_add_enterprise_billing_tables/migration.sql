-- CreateTable
CREATE TABLE "enterprise_settlement_subjects" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "subject_name" TEXT NOT NULL,
    "billing_cycle" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "enterprise_settlement_subjects_version_non_negative_check" CHECK ("version" >= 0),

    CONSTRAINT "enterprise_settlement_subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enterprise_consolidated_bills" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "total_rent" DECIMAL(14,2) NOT NULL,
    "total_deposit" DECIMAL(14,2) NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "received_amount" DECIMAL(14,2) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "enterprise_consolidated_bills_total_rent_non_negative_check" CHECK ("total_rent" >= 0),
    CONSTRAINT "enterprise_consolidated_bills_total_deposit_non_negative_check" CHECK ("total_deposit" >= 0),
    CONSTRAINT "enterprise_consolidated_bills_total_amount_non_negative_check" CHECK ("total_amount" >= 0),
    CONSTRAINT "enterprise_consolidated_bills_received_non_negative_check" CHECK ("received_amount" >= 0),
    CONSTRAINT "enterprise_consolidated_bills_version_non_negative_check" CHECK ("version" >= 0),

    CONSTRAINT "enterprise_consolidated_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enterprise_consolidated_bill_items" (
    "id" UUID NOT NULL,
    "consolidated_bill_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "tenant_ref_id" UUID NOT NULL,
    "employee_name_masked" TEXT NOT NULL,
    "rent_amount" DECIMAL(14,2) NOT NULL,
    "deposit_amount" DECIMAL(14,2) NOT NULL,
    "received_amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "enterprise_consolidated_bill_items_rent_non_negative_check" CHECK ("rent_amount" >= 0),
    CONSTRAINT "enterprise_consolidated_bill_items_deposit_non_negative_check" CHECK ("deposit_amount" >= 0),
    CONSTRAINT "enterprise_consolidated_bill_items_received_non_negative_check" CHECK ("received_amount" >= 0),

    CONSTRAINT "enterprise_consolidated_bill_items_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "enterprise_settlement_subjects" ADD CONSTRAINT "enterprise_settlement_subjects_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_consolidated_bills" ADD CONSTRAINT "enterprise_consolidated_bills_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_consolidated_bills" ADD CONSTRAINT "enterprise_consolidated_bills_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "enterprise_settlement_subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_consolidated_bill_items" ADD CONSTRAINT "enterprise_consolidated_bill_items_consolidated_bill_id_fkey" FOREIGN KEY ("consolidated_bill_id") REFERENCES "enterprise_consolidated_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

