-- CreateEnum
CREATE TYPE "CollectionChannel" AS ENUM ('CORPORATE_TRANSFER', 'ONLINE_PAYMENT', 'CORPORATE_QR');

-- CreateTable
CREATE TABLE "collections" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "bill_id" UUID,
    "enterprise_bill_id" UUID,
    "amount" DECIMAL(14,2) NOT NULL,
    "collection_channel" "CollectionChannel" NOT NULL,
    "exempt_approval" BOOLEAN NOT NULL DEFAULT false,
    "idempotency_key" TEXT NOT NULL,
    "operator_type" "ActorType" NOT NULL,
    "operator_id" UUID NOT NULL,
    "operator_name_masked" TEXT NOT NULL,
    "collected_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "collections_amount_positive_check" CHECK ("amount" > 0),

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_waivers" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID NOT NULL,
    "actor_name_masked" TEXT NOT NULL,
    "waived_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bill_waivers_amount_positive_check" CHECK ("amount" > 0),

    CONSTRAINT "bill_waivers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "collections_contract_id_collected_at_idx" ON "collections"("contract_id", "collected_at");

-- CreateIndex
CREATE UNIQUE INDEX "collections_project_id_idempotency_key_key" ON "collections"("project_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "bill_waivers_bill_id_idempotency_key_key" ON "bill_waivers"("bill_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_waivers" ADD CONSTRAINT "bill_waivers_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

