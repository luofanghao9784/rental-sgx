-- CreateEnum
CREATE TYPE "TenantQualificationStage" AS ENUM ('PENDING_INITIAL', 'PENDING_FINAL', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "MaritalStatus" AS ENUM ('MARRIED', 'DIVORCED', 'UNMARRIED');

-- CreateTable
CREATE TABLE "tenant_households" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "household_key_cipher" TEXT NOT NULL,
    "household_blind_index" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "tenant_households_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "household_id" UUID NOT NULL,
    "archive_label" TEXT NOT NULL,
    "name_cipher" TEXT NOT NULL,
    "name_blind_index" TEXT NOT NULL,
    "id_card_cipher" TEXT NOT NULL,
    "id_card_blind_index" TEXT NOT NULL,
    "phone_cipher" TEXT NOT NULL,
    "phone_blind_index" TEXT NOT NULL,
    "gender" TEXT NOT NULL,
    "birth_date" DATE NOT NULL,
    "marital_status" "MaritalStatus" NOT NULL,
    "education" TEXT,
    "household_address_cipher" TEXT,
    "employer_cipher" TEXT,
    "work_city" TEXT NOT NULL,
    "owns_high_tech_zone_property" BOOLEAN NOT NULL,
    "contact_address_cipher" TEXT,
    "emergency_name_cipher" TEXT NOT NULL,
    "emergency_phone_cipher" TEXT NOT NULL,
    "emergency_relation" TEXT NOT NULL,
    "expected_move_in_date" DATE,
    "stage" "TenantQualificationStage" NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_cohabitants" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "tenant_ref_id" UUID NOT NULL,
    "name_cipher" TEXT NOT NULL,
    "name_blind_index" TEXT NOT NULL,
    "id_card_cipher" TEXT NOT NULL,
    "id_card_blind_index" TEXT NOT NULL,
    "phone_cipher" TEXT NOT NULL,
    "phone_blind_index" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "tenant_cohabitants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_households_project_id_household_blind_index_key" ON "tenant_households"("project_id", "household_blind_index");

-- CreateIndex
CREATE INDEX "tenant_households_household_blind_index_idx" ON "tenant_households"("household_blind_index");

-- CreateIndex
CREATE INDEX "tenants_project_id_stage_idx" ON "tenants"("project_id", "stage");

-- CreateIndex
CREATE INDEX "tenants_household_id_idx" ON "tenants"("household_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_cohabitants_project_id_id_card_blind_index_key" ON "tenant_cohabitants"("project_id", "id_card_blind_index");

-- CreateIndex
CREATE INDEX "tenant_cohabitants_tenant_ref_id_idx" ON "tenant_cohabitants"("tenant_ref_id");

-- AddForeignKey
ALTER TABLE "tenant_households" ADD CONSTRAINT "tenant_households_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "tenant_households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_cohabitants" ADD CONSTRAINT "tenant_cohabitants_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_cohabitants" ADD CONSTRAINT "tenant_cohabitants_tenant_ref_id_fkey" FOREIGN KEY ("tenant_ref_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
