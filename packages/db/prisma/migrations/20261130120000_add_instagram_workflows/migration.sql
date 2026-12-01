-- Instagram workflows. Existing email/WhatsApp rows keep working: contactId only becomes nullable.

-- CreateEnum
CREATE TYPE "InstagramAutomationMode" AS ENUM ('OFF', 'SHADOW', 'ACTIVE');

-- CreateEnum
CREATE TYPE "DmStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED_DEDUP', 'SKIPPED_RATE_LIMIT', 'SKIPPED_PLAN_LIMIT', 'SKIPPED_NO_MATCH');

-- CreateEnum
CREATE TYPE "InstagramSendKind" AS ENUM ('PUBLIC_REPLY', 'PRIVATE_REPLY', 'DM');

-- CreateEnum
CREATE TYPE "InstagramSendStatus" AS ENUM ('SCHEDULED', 'RESERVED', 'SENT', 'FAILED', 'UNCERTAIN', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "WorkflowStepType" ADD VALUE 'INSTAGRAM_DM';
ALTER TYPE "WorkflowStepType" ADD VALUE 'INSTAGRAM_PUBLIC_REPLY';
ALTER TYPE "WorkflowStepType" ADD VALUE 'INSTAGRAM_FOLLOW_GATE';

-- AlterEnum
ALTER TYPE "WorkflowTriggerType" ADD VALUE 'INSTAGRAM';

-- AlterTable
ALTER TABLE "social_accounts" ADD COLUMN     "webhookSubscriptionRevision" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "workflow_executions" ADD COLUMN     "networkUserId" TEXT,
ADD COLUMN     "networkUsername" TEXT,
ADD COLUMN     "ownerEpoch" INTEGER,
ADD COLUMN     "socialAccountId" TEXT,
ADD COLUMN     "sourceEventKey" TEXT,
ADD COLUMN     "workflowVersionId" TEXT,
ALTER COLUMN "contactId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "workflow_steps" ADD COLUMN     "workflowVersionId" TEXT;

-- AlterTable
ALTER TABLE "workflows" ADD COLUMN     "publishedVersionId" TEXT;

-- CreateTable
CREATE TABLE "workflow_versions" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "entryConfig" JSONB NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instagram_automation_channels" (
    "id" TEXT NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "socialAccountId" TEXT,
    "workspaceId" TEXT,
    "mode" "InstagramAutomationMode" NOT NULL DEFAULT 'OFF',
    "epoch" INTEGER NOT NULL DEFAULT 0,
    "activatedAt" TIMESTAMP(3),
    "pauseState" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "instagram_automation_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instagram_next_reel_bindings" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "workflowVersionId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "armedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mediaId" TEXT,
    "boundAt" TIMESTAMP(3),

    CONSTRAINT "instagram_next_reel_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dm_logs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "commenterId" TEXT NOT NULL,
    "commenterName" TEXT,
    "commentText" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "matchedKeyword" TEXT,
    "status" "DmStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "dmSentAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "dmDeliveryUnconfirmed" BOOLEAN NOT NULL DEFAULT false,
    "publicReplyDeliveryUnconfirmed" BOOLEAN NOT NULL DEFAULT false,
    "publicReplySentAt" TIMESTAMP(3),
    "publicReplyError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dm_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "postback_deliveries" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "postback_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracked_links" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "workflowVersionId" TEXT,
    "slug" TEXT NOT NULL,
    "label" TEXT,
    "destinationUrl" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tracked_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "link_clicks" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "trackedLinkId" TEXT NOT NULL,
    "ipHash" TEXT,
    "recipientHash" TEXT,
    "userAgent" TEXT,
    "referrer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "link_clicks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instagram_send_operations" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" "InstagramSendKind" NOT NULL,
    "status" "InstagramSendStatus" NOT NULL DEFAULT 'SCHEDULED',
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "workspaceId" TEXT,
    "socialAccountId" TEXT,
    "workflowId" TEXT,
    "workflowExecutionId" TEXT,
    "platformUserId" TEXT NOT NULL,
    "commentId" TEXT,
    "recipientId" TEXT,
    "scheduledFor" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reservedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "instagram_send_operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instagram_last_interactions" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "networkUserId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "lastEventAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "instagram_last_interactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instagram_ad_media_mappings" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "instagram_ad_media_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "workflow_versions_workflowId_number_key" ON "workflow_versions"("workflowId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "instagram_automation_channels_platformUserId_key" ON "instagram_automation_channels"("platformUserId");

-- CreateIndex
CREATE UNIQUE INDEX "instagram_automation_channels_socialAccountId_key" ON "instagram_automation_channels"("socialAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "instagram_next_reel_bindings_workflowVersionId_key" ON "instagram_next_reel_bindings"("workflowVersionId");

-- CreateIndex
CREATE INDEX "instagram_next_reel_bindings_socialAccountId_boundAt_idx" ON "instagram_next_reel_bindings"("socialAccountId", "boundAt");

-- CreateIndex
CREATE INDEX "instagram_next_reel_bindings_workflowId_idx" ON "instagram_next_reel_bindings"("workflowId");

-- CreateIndex
CREATE INDEX "dm_logs_workspaceId_socialAccountId_createdAt_idx" ON "dm_logs"("workspaceId", "socialAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "dm_logs_workflowId_idx" ON "dm_logs"("workflowId");

-- CreateIndex
CREATE INDEX "dm_logs_status_idx" ON "dm_logs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "dm_logs_workflowId_commentId_key" ON "dm_logs"("workflowId", "commentId");

-- CreateIndex
CREATE UNIQUE INDEX "tracked_links_slug_key" ON "tracked_links"("slug");

-- CreateIndex
CREATE INDEX "tracked_links_workspaceId_idx" ON "tracked_links"("workspaceId");

-- CreateIndex
CREATE INDEX "tracked_links_workflowId_idx" ON "tracked_links"("workflowId");

-- CreateIndex
CREATE INDEX "tracked_links_workflowVersionId_position_idx" ON "tracked_links"("workflowVersionId", "position");

-- CreateIndex
CREATE INDEX "link_clicks_trackedLinkId_recipientHash_idx" ON "link_clicks"("trackedLinkId", "recipientHash");

-- CreateIndex
CREATE INDEX "link_clicks_workspaceId_createdAt_idx" ON "link_clicks"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "link_clicks_workflowId_idx" ON "link_clicks"("workflowId");

-- CreateIndex
CREATE INDEX "link_clicks_socialAccountId_idx" ON "link_clicks"("socialAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "instagram_send_operations_idempotencyKey_key" ON "instagram_send_operations"("idempotencyKey");

-- CreateIndex
CREATE INDEX "instagram_send_operations_status_scheduledFor_idx" ON "instagram_send_operations"("status", "scheduledFor");

-- CreateIndex
CREATE INDEX "instagram_send_operations_socialAccountId_reservedAt_idx" ON "instagram_send_operations"("socialAccountId", "reservedAt");

-- CreateIndex
CREATE UNIQUE INDEX "instagram_last_interactions_socialAccountId_networkUserId_key" ON "instagram_last_interactions"("socialAccountId", "networkUserId");

-- CreateIndex
CREATE INDEX "instagram_ad_media_mappings_socialAccountId_mediaId_idx" ON "instagram_ad_media_mappings"("socialAccountId", "mediaId");

-- CreateIndex
CREATE UNIQUE INDEX "instagram_ad_media_mappings_socialAccountId_adId_key" ON "instagram_ad_media_mappings"("socialAccountId", "adId");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_id_workspaceId_key" ON "social_accounts"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "workflow_executions_socialAccountId_networkUserId_status_idx" ON "workflow_executions"("socialAccountId", "networkUserId", "status");

-- CreateIndex
CREATE INDEX "workflow_executions_workflowVersionId_idx" ON "workflow_executions"("workflowVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_executions_workflowId_sourceEventKey_key" ON "workflow_executions"("workflowId", "sourceEventKey");

-- CreateIndex
CREATE INDEX "workflow_steps_workflowVersionId_idx" ON "workflow_steps"("workflowVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "workflows_publishedVersionId_key" ON "workflows"("publishedVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "workflows_id_workspaceId_key" ON "workflows"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_publishedVersionId_fkey" FOREIGN KEY ("publishedVersionId") REFERENCES "workflow_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_steps" ADD CONSTRAINT "workflow_steps_workflowVersionId_fkey" FOREIGN KEY ("workflowVersionId") REFERENCES "workflow_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_workflowVersionId_fkey" FOREIGN KEY ("workflowVersionId") REFERENCES "workflow_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_automation_channels" ADD CONSTRAINT "instagram_automation_channels_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_next_reel_bindings" ADD CONSTRAINT "instagram_next_reel_bindings_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_next_reel_bindings" ADD CONSTRAINT "instagram_next_reel_bindings_workflowVersionId_fkey" FOREIGN KEY ("workflowVersionId") REFERENCES "workflow_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_next_reel_bindings" ADD CONSTRAINT "instagram_next_reel_bindings_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dm_logs" ADD CONSTRAINT "dm_logs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dm_logs" ADD CONSTRAINT "dm_logs_workflowId_workspaceId_fkey" FOREIGN KEY ("workflowId", "workspaceId") REFERENCES "workflows"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dm_logs" ADD CONSTRAINT "dm_logs_socialAccountId_workspaceId_fkey" FOREIGN KEY ("socialAccountId", "workspaceId") REFERENCES "social_accounts"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracked_links" ADD CONSTRAINT "tracked_links_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracked_links" ADD CONSTRAINT "tracked_links_workflowId_workspaceId_fkey" FOREIGN KEY ("workflowId", "workspaceId") REFERENCES "workflows"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracked_links" ADD CONSTRAINT "tracked_links_socialAccountId_workspaceId_fkey" FOREIGN KEY ("socialAccountId", "workspaceId") REFERENCES "social_accounts"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracked_links" ADD CONSTRAINT "tracked_links_workflowVersionId_fkey" FOREIGN KEY ("workflowVersionId") REFERENCES "workflow_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_clicks" ADD CONSTRAINT "link_clicks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_clicks" ADD CONSTRAINT "link_clicks_workflowId_workspaceId_fkey" FOREIGN KEY ("workflowId", "workspaceId") REFERENCES "workflows"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_clicks" ADD CONSTRAINT "link_clicks_socialAccountId_workspaceId_fkey" FOREIGN KEY ("socialAccountId", "workspaceId") REFERENCES "social_accounts"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_clicks" ADD CONSTRAINT "link_clicks_trackedLinkId_fkey" FOREIGN KEY ("trackedLinkId") REFERENCES "tracked_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_send_operations" ADD CONSTRAINT "instagram_send_operations_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_send_operations" ADD CONSTRAINT "instagram_send_operations_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_send_operations" ADD CONSTRAINT "instagram_send_operations_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_last_interactions" ADD CONSTRAINT "instagram_last_interactions_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_ad_media_mappings" ADD CONSTRAINT "instagram_ad_media_mappings_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A running execution needs a contact or a social identity (account + network user).
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_identity_check"
  CHECK ("contactId" IS NOT NULL OR ("socialAccountId" IS NOT NULL AND "networkUserId" IS NOT NULL));

-- Scope checks: the account must sit in the workflow's workspace, the version must belong to the workflow.
CREATE FUNCTION "workflow_executions_scope_check"() RETURNS trigger AS $$
BEGIN
  IF NEW."socialAccountId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "social_accounts" sa JOIN "workflows" w ON w."workspaceId" = sa."workspaceId"
    WHERE sa."id" = NEW."socialAccountId" AND w."id" = NEW."workflowId"
  ) THEN
    RAISE EXCEPTION 'social account is outside the workflow workspace' USING ERRCODE = '23514';
  END IF;
  IF NEW."workflowVersionId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "workflow_versions" v WHERE v."id" = NEW."workflowVersionId" AND v."workflowId" = NEW."workflowId"
  ) THEN
    RAISE EXCEPTION 'workflow version belongs to another workflow' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "workflow_executions_scope_check" BEFORE INSERT OR UPDATE OF "workflowId", "socialAccountId", "workflowVersionId"
  ON "workflow_executions" FOR EACH ROW EXECUTE FUNCTION "workflow_executions_scope_check"();

CREATE FUNCTION "workflow_version_pointers_check"() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'workflows' THEN
    IF NEW."publishedVersionId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "workflow_versions" v WHERE v."id" = NEW."publishedVersionId" AND v."workflowId" = NEW."id"
    ) THEN
      RAISE EXCEPTION 'published version belongs to another workflow' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."workflowVersionId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "workflow_versions" v WHERE v."id" = NEW."workflowVersionId" AND v."workflowId" = NEW."workflowId"
    ) THEN
      RAISE EXCEPTION 'step version belongs to another workflow' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "workflows_published_version_check" BEFORE INSERT OR UPDATE OF "publishedVersionId"
  ON "workflows" FOR EACH ROW EXECUTE FUNCTION "workflow_version_pointers_check"();
CREATE TRIGGER "workflow_steps_version_check" BEFORE INSERT OR UPDATE OF "workflowId", "workflowVersionId"
  ON "workflow_steps" FOR EACH ROW EXECUTE FUNCTION "workflow_version_pointers_check"();
