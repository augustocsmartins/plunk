-- CreateEnum
CREATE TYPE "SocialAccountStatus" AS ENUM ('CONNECTED', 'TOKEN_EXPIRED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "MetaLogin" AS ENUM ('INSTAGRAM', 'UNIFIED');

-- CreateEnum
CREATE TYPE "WebhookEventStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "WebhookEventKind" AS ENUM ('INGRESS', 'DELIVERY');

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "username" TEXT,
    "displayName" TEXT,
    "avatarUrl" TEXT,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" JSONB,
    "meta" JSONB,
    "status" "SocialAccountStatus" NOT NULL DEFAULT 'CONNECTED',
    "errorMessage" TEXT,
    "disconnectedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "postingGoal" SMALLINT,
    "postingSchedule" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,
    "metaLogin" "MetaLogin" NOT NULL DEFAULT 'INSTAGRAM',
    "webhookSubscribed" BOOLEAN NOT NULL DEFAULT false,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "kind" "WebhookEventKind" NOT NULL DEFAULT 'INGRESS',
    "deliveryKey" TEXT NOT NULL,
    "object" TEXT,
    "payload" JSONB NOT NULL,
    "status" "WebhookEventStatus" NOT NULL DEFAULT 'PENDING',
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_accounts_workspaceId_position_idx" ON "social_accounts"("workspaceId", "position");

-- CreateIndex
CREATE INDEX "social_accounts_platform_platformUserId_status_idx" ON "social_accounts"("platform", "platformUserId", "status");

-- CreateIndex
CREATE INDEX "social_accounts_status_tokenExpiresAt_idx" ON "social_accounts"("status", "tokenExpiresAt");

-- CreateIndex
CREATE INDEX "social_accounts_status_lastVerifiedAt_idx" ON "social_accounts"("status", "lastVerifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_workspaceId_platform_platformUserId_key" ON "social_accounts"("workspaceId", "platform", "platformUserId");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_deliveryKey_key" ON "webhook_events"("deliveryKey");

-- CreateIndex
CREATE INDEX "webhook_events_kind_status_createdAt_id_idx" ON "webhook_events"("kind", "status", "createdAt", "id");

-- CreateIndex
CREATE INDEX "webhook_events_workspaceId_createdAt_idx" ON "webhook_events"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

