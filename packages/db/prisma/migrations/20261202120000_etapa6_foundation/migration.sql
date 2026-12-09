-- Stage 6 foundation (plan 2026-12-02-etapa-6, task A1). One migration for every table of the stage.
-- Index notes (scale): analytics_publication_daily_snapshots_publicationId_date_key also answers "latest snapshot of a post"
-- (backward index scan), so there is no extra [publicationId, date desc] index; period reports read publications by
-- [workspaceId, providerPublishedAt] and then one snapshot each through that unique index. webhook_logs: [webhookId, createdAt]
-- serves the list and [createdAt] the 7-day retention sweep.
-- AlterTable
ALTER TABLE "memberships" ADD COLUMN     "requiresApproval" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "workflows" ADD COLUMN     "reportShareEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reportShareSlug" TEXT;

-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'UTC';

-- CreateTable
CREATE TABLE "analytics_publications" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "socialAccountId" TEXT,
    "socialAccountKey" TEXT NOT NULL,
    "postId" TEXT,
    "postDismissedAt" TIMESTAMP(3),
    "network" VARCHAR(32) NOT NULL,
    "platformUserId" VARCHAR(191) NOT NULL,
    "platform" VARCHAR(32) NOT NULL,
    "remoteId" VARCHAR(191) NOT NULL,
    "providerPublishedAt" TIMESTAMP(3) NOT NULL,
    "origin" VARCHAR(32) NOT NULL,
    "contentType" VARCHAR(32) NOT NULL,
    "availability" VARCHAR(32) NOT NULL,
    "metricFailures" SMALLINT NOT NULL DEFAULT 0,
    "providerContentType" VARCHAR(64),
    "permalink" TEXT,
    "excerpt" TEXT,
    "previewMetadata" JSONB,
    "accountDisplayName" TEXT,
    "accountUsername" TEXT,
    "accountAvatarUrl" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "providerSyncedAt" TIMESTAMP(3),
    "providerMetadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analytics_publications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_publication_daily_snapshots" (
    "id" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "collectedAt" TIMESTAMP(3) NOT NULL,
    "providerObservedAt" TIMESTAMP(3),
    "metrics" JSONB,
    "reactionsCount" BIGINT,
    "commentsCount" BIGINT,
    "sharesCount" BIGINT,
    "savesCount" BIGINT,
    "viewsCount" BIGINT,
    "impressionsCount" BIGINT,
    "reachCount" BIGINT,
    "engagementCount" BIGINT,
    "exposureCount" BIGINT,
    "exposureKind" VARCHAR(32),
    "watchTimeMilliseconds" BIGINT,
    "averageWatchTimeMilliseconds" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analytics_publication_daily_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_account_daily_snapshots" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "socialAccountId" TEXT,
    "socialAccountKey" TEXT NOT NULL,
    "network" VARCHAR(32) NOT NULL,
    "platformUserId" VARCHAR(191) NOT NULL,
    "platform" VARCHAR(32) NOT NULL,
    "accountDisplayName" TEXT,
    "accountUsername" TEXT,
    "accountAvatarUrl" TEXT,
    "date" DATE NOT NULL,
    "followersCount" BIGINT,
    "metrics" JSONB,
    "provenance" VARCHAR(32) NOT NULL,
    "precision" VARCHAR(32) NOT NULL,
    "providerObservedAt" TIMESTAMP(3),
    "collectedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analytics_account_daily_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_sync_states" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT,
    "workspaceId" TEXT,
    "network" VARCHAR(32),
    "platformUserId" VARCHAR(191),
    "identityKey" VARCHAR(64) NOT NULL,
    "collector" VARCHAR(32) NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "checkpoint" JSONB,
    "targetSince" TIMESTAMP(3),
    "oldestReachedAt" TIMESTAMP(3),
    "highWatermarkAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastErrorCategory" VARCHAR(64),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analytics_sync_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_notes" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "post_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_note_mentions" (
    "postNoteId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "post_note_mentions_pkey" PRIMARY KEY ("postNoteId","userId")
);

-- CreateTable
CREATE TABLE "post_note_reactions" (
    "id" TEXT NOT NULL,
    "postNoteId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "post_note_reactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rss_feed_collections" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rss_feed_collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rss_feeds" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "collectionId" TEXT,
    "url" VARCHAR(2048) NOT NULL,
    "urlHash" CHAR(64) NOT NULL,
    "format" VARCHAR(16) NOT NULL,
    "title" TEXT NOT NULL,
    "customTitle" TEXT,
    "siteUrl" VARCHAR(2048),
    "iconUrl" VARCHAR(2048),
    "lastFetchedAt" TIMESTAMP(3),
    "lastSucceededAt" TIMESTAMP(3),
    "nextFetchAt" TIMESTAMP(3),
    "refreshRequestedAt" TIMESTAMP(3),
    "consecutiveFailures" SMALLINT NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rss_feeds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rss_feed_items" (
    "id" TEXT NOT NULL,
    "feedId" TEXT NOT NULL,
    "guidHash" CHAR(64) NOT NULL,
    "title" TEXT NOT NULL,
    "url" VARCHAR(2048),
    "excerpt" TEXT,
    "imageUrl" VARCHAR(2048),
    "imageCheckedAt" TIMESTAMP(3),
    "author" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rss_feed_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repurposes" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "sourceSocialAccountId" TEXT,
    "sourceFormat" TEXT NOT NULL DEFAULT 'reel',
    "publishMode" TEXT NOT NULL DEFAULT 'publish',
    "destinations" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "pausedReason" TEXT,
    "activatedAt" TIMESTAMP(3),
    "lastPolledAt" TIMESTAMP(3),
    "nextPollAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "repurposes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repurpose_items" (
    "id" TEXT NOT NULL,
    "repurposeId" TEXT NOT NULL,
    "sourceMediaId" TEXT NOT NULL,
    "sourcePermalink" TEXT,
    "sourceCreatedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "repurpose_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhooks" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "events" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "signingSecret" TEXT NOT NULL,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "pausedAt" TIMESTAMP(3),
    "lastSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_logs" (
    "id" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB,
    "responseStatus" SMALLINT,
    "responseBody" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" VARCHAR(16) NOT NULL,
    "hash" CHAR(64) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "in_app_notifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "type" VARCHAR(64) NOT NULL,
    "data" JSONB NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "in_app_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "analytics_publications_postId_key" ON "analytics_publications"("postId");

-- CreateIndex
CREATE INDEX "analytics_publications_workspaceId_providerPublishedAt_idx" ON "analytics_publications"("workspaceId", "providerPublishedAt");

-- CreateIndex
CREATE INDEX "analytics_publications_workspaceId_platformUserId_idx" ON "analytics_publications"("workspaceId", "platformUserId");

-- CreateIndex
CREATE INDEX "analytics_publications_socialAccountId_providerPublishedAt_idx" ON "analytics_publications"("socialAccountId", "providerPublishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_publications_socialAccountKey_remoteId_key" ON "analytics_publications"("socialAccountKey", "remoteId");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_publication_daily_snapshots_publicationId_date_key" ON "analytics_publication_daily_snapshots"("publicationId", "date");

-- CreateIndex
CREATE INDEX "analytics_account_daily_snapshots_workspaceId_date_idx" ON "analytics_account_daily_snapshots"("workspaceId", "date");

-- CreateIndex
CREATE INDEX "analytics_account_snapshots_identity_index" ON "analytics_account_daily_snapshots"("workspaceId", "network", "platformUserId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_account_daily_snapshots_socialAccountKey_date_key" ON "analytics_account_daily_snapshots"("socialAccountKey", "date");

-- CreateIndex
CREATE INDEX "analytics_sync_states_collector_status_idx" ON "analytics_sync_states"("collector", "status");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_sync_states_socialAccountId_collector_key" ON "analytics_sync_states"("socialAccountId", "collector");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_sync_states_identityKey_collector_key" ON "analytics_sync_states"("identityKey", "collector");

-- CreateIndex
CREATE INDEX "post_notes_postId_createdAt_idx" ON "post_notes"("postId", "createdAt");

-- CreateIndex
CREATE INDEX "post_note_mentions_userId_idx" ON "post_note_mentions"("userId");

-- CreateIndex
CREATE INDEX "post_note_reactions_userId_idx" ON "post_note_reactions"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "post_note_reactions_postNoteId_userId_emoji_key" ON "post_note_reactions"("postNoteId", "userId", "emoji");

-- CreateIndex
CREATE INDEX "rss_feed_collections_workspaceId_position_idx" ON "rss_feed_collections"("workspaceId", "position");

-- CreateIndex
CREATE INDEX "rss_feeds_nextFetchAt_idx" ON "rss_feeds"("nextFetchAt");

-- CreateIndex
CREATE INDEX "rss_feeds_workspaceId_collectionId_idx" ON "rss_feeds"("workspaceId", "collectionId");

-- CreateIndex
CREATE INDEX "rss_feeds_collectionId_idx" ON "rss_feeds"("collectionId");

-- CreateIndex
CREATE UNIQUE INDEX "rss_feeds_workspaceId_urlHash_key" ON "rss_feeds"("workspaceId", "urlHash");

-- CreateIndex
CREATE INDEX "rss_feed_items_feedId_publishedAt_idx" ON "rss_feed_items"("feedId", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "rss_feed_items_feedId_guidHash_key" ON "rss_feed_items"("feedId", "guidHash");

-- CreateIndex
CREATE INDEX "repurposes_status_nextPollAt_idx" ON "repurposes"("status", "nextPollAt");

-- CreateIndex
CREATE UNIQUE INDEX "repurposes_source_format_unique" ON "repurposes"("workspaceId", "sourceSocialAccountId", "sourceFormat");

-- CreateIndex
CREATE INDEX "repurpose_items_repurposeId_status_idx" ON "repurpose_items"("repurposeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "repurpose_items_repurposeId_sourceMediaId_key" ON "repurpose_items"("repurposeId", "sourceMediaId");

-- CreateIndex
CREATE INDEX "webhooks_workspaceId_status_idx" ON "webhooks"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "webhook_logs_webhookId_createdAt_idx" ON "webhook_logs"("webhookId", "createdAt");

-- CreateIndex
CREATE INDEX "webhook_logs_createdAt_idx" ON "webhook_logs"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_hash_key" ON "api_keys"("hash");

-- CreateIndex
CREATE INDEX "api_keys_workspaceId_createdAt_idx" ON "api_keys"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "api_keys_userId_idx" ON "api_keys"("userId");

-- CreateIndex
CREATE INDEX "in_app_notifications_userId_readAt_createdAt_idx" ON "in_app_notifications"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "in_app_notifications_userId_createdAt_idx" ON "in_app_notifications"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "medias_rssFeedItemId_idx" ON "medias"("rssFeedItemId");

-- CreateIndex
CREATE INDEX "posts_repurposeItemId_idx" ON "posts"("repurposeItemId");

-- CreateIndex
CREATE UNIQUE INDEX "workflows_reportShareSlug_key" ON "workflows"("reportShareSlug");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_repurposeItemId_fkey" FOREIGN KEY ("repurposeItemId") REFERENCES "repurpose_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medias" ADD CONSTRAINT "medias_rssFeedItemId_fkey" FOREIGN KEY ("rssFeedItemId") REFERENCES "rss_feed_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_publications" ADD CONSTRAINT "analytics_publications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_publications" ADD CONSTRAINT "analytics_publications_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_publications" ADD CONSTRAINT "analytics_publications_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_publication_daily_snapshots" ADD CONSTRAINT "analytics_publication_daily_snapshots_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "analytics_publications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_account_daily_snapshots" ADD CONSTRAINT "analytics_account_daily_snapshots_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_account_daily_snapshots" ADD CONSTRAINT "analytics_account_daily_snapshots_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_sync_states" ADD CONSTRAINT "analytics_sync_states_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_sync_states" ADD CONSTRAINT "analytics_sync_states_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_notes" ADD CONSTRAINT "post_notes_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_notes" ADD CONSTRAINT "post_notes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_note_mentions" ADD CONSTRAINT "post_note_mentions_postNoteId_fkey" FOREIGN KEY ("postNoteId") REFERENCES "post_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_note_mentions" ADD CONSTRAINT "post_note_mentions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_note_reactions" ADD CONSTRAINT "post_note_reactions_postNoteId_fkey" FOREIGN KEY ("postNoteId") REFERENCES "post_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_note_reactions" ADD CONSTRAINT "post_note_reactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rss_feed_collections" ADD CONSTRAINT "rss_feed_collections_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rss_feeds" ADD CONSTRAINT "rss_feeds_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rss_feeds" ADD CONSTRAINT "rss_feeds_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "rss_feed_collections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rss_feed_items" ADD CONSTRAINT "rss_feed_items_feedId_fkey" FOREIGN KEY ("feedId") REFERENCES "rss_feeds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repurposes" ADD CONSTRAINT "repurposes_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repurposes" ADD CONSTRAINT "repurposes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repurposes" ADD CONSTRAINT "repurposes_sourceSocialAccountId_fkey" FOREIGN KEY ("sourceSocialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repurpose_items" ADD CONSTRAINT "repurpose_items_repurposeId_fkey" FOREIGN KEY ("repurposeId") REFERENCES "repurposes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_logs" ADD CONSTRAINT "webhook_logs_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "webhooks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CreateIndex (DM stats and log lists, task B1)
CREATE INDEX "dm_logs_workspaceId_createdAt_idx" ON "dm_logs"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "dm_logs_workspaceId_status_createdAt_idx" ON "dm_logs"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "dm_logs_workflowId_createdAt_idx" ON "dm_logs"("workflowId", "createdAt");
