-- CreateEnum
CREATE TYPE "ContractLifecycleAction" AS ENUM ('CREATE', 'AMEND', 'RENEW', 'TERMINATE', 'RESCIND');

-- CreateTable
CREATE TABLE "contract_housing_filing_logs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "from_status" "HousingFilingStatus" NOT NULL,
    "to_status" "HousingFilingStatus" NOT NULL,
    "filing_no_snapshot" TEXT,
    "reason" TEXT,
    "actor_type" "ActorType" NOT NULL DEFAULT 'INTERNAL_STAFF',
    "actor_id" UUID NOT NULL,
    "actor_name_masked" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_housing_filing_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_police_filing_logs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "from_status" "PoliceFilingStatus",
    "to_status" "PoliceFilingStatus" NOT NULL,
    "reason" TEXT,
    "actor_type" "ActorType" NOT NULL DEFAULT 'INTERNAL_STAFF',
    "actor_id" UUID NOT NULL,
    "actor_name_masked" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_police_filing_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_lifecycle_logs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "action" "ContractLifecycleAction" NOT NULL,
    "from_status" "ContractStatus",
    "to_status" "ContractStatus" NOT NULL,
    "target_contract_id" UUID,
    "reason" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "actor_type" "ActorType" NOT NULL DEFAULT 'INTERNAL_STAFF',
    "actor_id" UUID NOT NULL,
    "actor_name_masked" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_lifecycle_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contract_housing_filing_logs_contract_id_occurred_at_idx" ON "contract_housing_filing_logs"("contract_id", "occurred_at" ASC);

-- CreateIndex
CREATE INDEX "contract_police_filing_logs_contract_id_occurred_at_idx" ON "contract_police_filing_logs"("contract_id", "occurred_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "contract_lifecycle_logs_contract_id_idempotency_key_key" ON "contract_lifecycle_logs"("contract_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "contract_housing_filing_logs" ADD CONSTRAINT "contract_housing_filing_logs_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_police_filing_logs" ADD CONSTRAINT "contract_police_filing_logs_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_lifecycle_logs" ADD CONSTRAINT "contract_lifecycle_logs_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

