-- CreateEnum
CREATE TYPE "TenantMaterialType" AS ENUM ('ID_CARD_FRONT', 'ID_CARD_BACK', 'HOUSEHOLD_COVER', 'HOUSEHOLD_SELF', 'EMPLOYMENT_CERT', 'MARRIAGE_CERT', 'DIVORCE_CERT', 'UNMARRIED_COMMITMENT');

-- CreateEnum
CREATE TYPE "TenantReviewStage" AS ENUM ('INITIAL', 'FINAL');

-- CreateEnum
CREATE TYPE "ReviewConclusion" AS ENUM ('PASS', 'REJECT');

-- CreateEnum
CREATE TYPE "IdentityCardHolderType" AS ENUM ('TENANT', 'COHABITANT');

-- CreateTable
CREATE TABLE "tenant_materials" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "material_type" "TenantMaterialType" NOT NULL,
    "file_id" UUID NOT NULL,
    "file_biz_type" "FileBizType" NOT NULL,
    "seal_verified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "tenant_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_review_records" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "review_stage" "TenantReviewStage" NOT NULL,
    "conclusion" "ReviewConclusion" NOT NULL,
    "opinion" TEXT NOT NULL,
    "reviewer_id" UUID NOT NULL,
    "reviewer_role" "InternalRoleCode" NOT NULL,
    "reviewer_name_masked" TEXT NOT NULL,
    "external_ref_no" TEXT,
    "reviewed_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "tenant_review_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity_card_registries" (
    "id" UUID NOT NULL,
    "id_card_blind_index" TEXT NOT NULL,
    "project_id" UUID NOT NULL,
    "holder_type" "IdentityCardHolderType" NOT NULL,
    "holder_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_card_registries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_materials_file_id_key" ON "tenant_materials"("file_id");

-- CreateIndex
CREATE INDEX "tenant_materials_tenant_id_material_type_idx" ON "tenant_materials"("tenant_id", "material_type");

-- CreateIndex
CREATE INDEX "tenant_review_records_tenant_id_reviewed_at_idx" ON "tenant_review_records"("tenant_id", "reviewed_at");

-- CreateIndex
CREATE UNIQUE INDEX "identity_card_registries_id_card_blind_index_key" ON "identity_card_registries"("id_card_blind_index");

-- CreateIndex
CREATE INDEX "identity_card_registries_tenant_id_idx" ON "identity_card_registries"("tenant_id");

-- AddForeignKey
ALTER TABLE "tenant_materials" ADD CONSTRAINT "tenant_materials_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_materials" ADD CONSTRAINT "tenant_materials_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_materials" ADD CONSTRAINT "tenant_materials_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_review_records" ADD CONSTRAINT "tenant_review_records_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_review_records" ADD CONSTRAINT "tenant_review_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_card_registries" ADD CONSTRAINT "identity_card_registries_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
