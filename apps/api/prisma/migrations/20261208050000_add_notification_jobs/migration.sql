-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('RENT_PRE_DUE', 'RENT_OVERDUE_DAILY', 'METER_LOW_BALANCE', 'METER_DEPLETED_POWER_OFF', 'CONTRACT_EXPIRING_RENEWAL', 'CHECKOUT_ADVANCE_NOTICE', 'DEPOSIT_REFUND_DUE', 'DEPOSIT_REPLENISH_DUE', 'HOUSING_FILING_UNREGISTERED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP_TODO', 'SMS', 'WECHAT_TEMPLATE');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENDING', 'DELIVERED', 'FAILED_RETRYING', 'DEAD_LETTER', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AlertSeverity" AS ENUM ('WARN', 'CRITICAL');

-- CreateEnum
CREATE TYPE "AlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "MeterEpisodeStatus" AS ENUM ('ACTIVE', 'RESOLVED');

-- CreateTable
CREATE TABLE "notification_rule_configs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "channel" "NotificationChannel" NOT NULL,
    "params" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "notification_rule_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_dispatches" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID,
    "type" "NotificationType" NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "recipient_actor_type" "ActorType" NOT NULL,
    "recipient_id" TEXT NOT NULL,
    "recipient_name_masked" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "window_key" TEXT NOT NULL,
    "dedup_key" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "delivered" BOOLEAN NOT NULL DEFAULT false,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "max_retries" INTEGER NOT NULL,
    "next_retry_at" TIMESTAMPTZ(6),
    "scheduled_at" TIMESTAMPTZ(6) NOT NULL,
    "sent_at" TIMESTAMPTZ(6),
    "last_error_code" TEXT,
    "payload_summary" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "notification_dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_alerts" (
    "id" UUID NOT NULL,
    "dispatch_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID,
    "type" "NotificationType" NOT NULL,
    "severity" "AlertSeverity" NOT NULL,
    "status" "AlertStatus" NOT NULL DEFAULT 'OPEN',
    "reason_code" TEXT NOT NULL,
    "acked_by" UUID,
    "acked_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "notification_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meter_alert_episodes" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "meter_id" UUID NOT NULL,
    "low_balance_sent_count" INTEGER NOT NULL DEFAULT 0,
    "power_off_sent" BOOLEAN NOT NULL DEFAULT false,
    "status" "MeterEpisodeStatus" NOT NULL DEFAULT 'ACTIVE',
    "last_triggered_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "meter_alert_episodes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_rule_configs_project_id_type_channel_key" ON "notification_rule_configs"("project_id", "type", "channel");
CREATE UNIQUE INDEX "notification_dispatches_dedup_key_key" ON "notification_dispatches"("dedup_key");
CREATE INDEX "notification_dispatches_project_id_type_scheduled_at_idx" ON "notification_dispatches"("project_id", "type", "scheduled_at" DESC);
CREATE INDEX "notification_dispatches_status_next_retry_at_idx" ON "notification_dispatches"("status", "next_retry_at");
CREATE INDEX "notification_dispatches_target_type_target_id_status_idx" ON "notification_dispatches"("target_type", "target_id", "status");
CREATE INDEX "notification_alerts_project_id_status_created_at_idx" ON "notification_alerts"("project_id", "status", "created_at" DESC);
CREATE INDEX "meter_alert_episodes_meter_id_status_idx" ON "meter_alert_episodes"("meter_id", "status");

-- AddForeignKey
ALTER TABLE "notification_alerts" ADD CONSTRAINT "notification_alerts_dispatch_id_fkey" FOREIGN KEY ("dispatch_id") REFERENCES "notification_dispatches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
