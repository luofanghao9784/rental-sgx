-- CreateEnum
CREATE TYPE "ContractPaymentMethod" AS ENUM ('QUARTERLY');

-- CreateTable
CREATE TABLE "contract_parameter_configs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "lessor_name" TEXT NOT NULL,
    "entrust_party_id" UUID,
    "lease_term_months" INTEGER NOT NULL,
    "payment_method" "ContractPaymentMethod" NOT NULL,
    "pay_ahead_days" INTEGER NOT NULL,
    "deposit_amount" DECIMAL(14,2) NOT NULL,
    "overdue_daily_rate" DECIMAL(14,4) NOT NULL,
    "termination_overdue_days" INTEGER NOT NULL,
    "deposit_refund_days" INTEGER NOT NULL,
    "round_partial_month_up" BOOLEAN NOT NULL,
    "earnest_amount" DECIMAL(14,2) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contract_parameter_configs_lease_term_months_positive_check" CHECK ("lease_term_months" > 0),
    CONSTRAINT "contract_parameter_configs_deposit_amount_non_negative_check" CHECK ("deposit_amount" >= 0),
    CONSTRAINT "contract_parameter_configs_overdue_daily_rate_check" CHECK ("overdue_daily_rate" >= 0),
    CONSTRAINT "contract_parameter_configs_earnest_amount_non_negative_check" CHECK ("earnest_amount" >= 0),
    CONSTRAINT "contract_parameter_configs_version_non_negative_check" CHECK ("version" >= 0),

    CONSTRAINT "contract_parameter_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_parameter_revisions" (
    "id" UUID NOT NULL,
    "config_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT,
    "actor_type" "ActorType" NOT NULL DEFAULT 'INTERNAL_STAFF',
    "actor_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_parameter_revisions_version_positive_check" CHECK ("version" > 0),

    CONSTRAINT "contract_parameter_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "contract_parameter_configs_project_id_key" ON "contract_parameter_configs"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_parameter_revisions_config_id_version_key" ON "contract_parameter_revisions"("config_id", "version");

-- AddForeignKey
ALTER TABLE "contract_parameter_configs" ADD CONSTRAINT "contract_parameter_configs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_parameter_configs" ADD CONSTRAINT "contract_parameter_configs_entrust_party_id_fkey" FOREIGN KEY ("entrust_party_id") REFERENCES "entrust_parties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_parameter_revisions" ADD CONSTRAINT "contract_parameter_revisions_config_id_fkey" FOREIGN KEY ("config_id") REFERENCES "contract_parameter_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

