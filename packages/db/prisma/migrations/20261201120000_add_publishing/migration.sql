-- CreateEnum
CREATE TYPE "PostStatus" AS ENUM ('draft', 'pending_approval', 'scheduled', 'publishing', 'published', 'failed');

-- CreateEnum
CREATE TYPE "PostPublishStatus" AS ENUM ('pending', 'publishing', 'retrying', 'pending_review', 'published', 'failed', 'rejected', 'deleted');

-- CreateEnum
CREATE TYPE "PostScheduleMode" AS ENUM ('queue', 'custom');

-- CreateEnum
CREATE TYPE "PostCreatedVia" AS ENUM ('web', 'mcp', 'api', 'repurpose');

-- CreateEnum
CREATE TYPE "PostOrigin" AS ENUM ('plunk', 'network');

-- CreateEnum
CREATE TYPE "PostRecurrenceFrequency" AS ENUM ('day', 'week', 'month', 'year');

-- CreateEnum
CREATE TYPE "MediaType" AS ENUM ('image', 'video', 'document');

-- CreateTable
CREATE TABLE "posts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "postGroupId" TEXT,
    "userId" TEXT,
    "content" TEXT,
    "media" JSONB,
    "status" "PostStatus" NOT NULL DEFAULT 'draft',
    "scheduleMode" "PostScheduleMode",
    "createdVia" "PostCreatedVia",
    "origin" "PostOrigin" NOT NULL DEFAULT 'plunk',
    "scheduledAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "socialAccountId" TEXT,
    "publishStatus" "PostPublishStatus" NOT NULL DEFAULT 'pending',
    "platform" TEXT,
    "contentType" TEXT,
    "platformName" TEXT,
    "platformUsername" TEXT,
    "platformAvatar" TEXT,
    "meta" JSONB,
    "platformPostId" TEXT,
    "platformUrl" TEXT,
    "errorMessage" TEXT,
    "errorContext" JSONB,
    "threadReplyIds" JSONB,
    "submittedAt" TIMESTAMP(3),
    "lastReconciledAt" TIMESTAMP(3),
    "connectionWarningSentAt" TIMESTAMP(3),
    "retryAt" TIMESTAMP(3),
    "publicationUpdatedAt" TIMESTAMP(3),
    "scheduledBeforeMediaChecks" BOOLEAN NOT NULL DEFAULT false,
    "recurrenceInterval" SMALLINT,
    "recurrenceFrequency" "PostRecurrenceFrequency",
    "recurrenceRemaining" INTEGER,
    "recurrenceAnchorAt" TIMESTAMP(3),
    "recurrenceOriginAt" TIMESTAMP(3),
    "approvalRequestedAt" TIMESTAMP(3),
    "approvalRequestedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalQueuePosition" TEXT,
    "repurposeItemId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medias" (
    "id" TEXT NOT NULL,
    "groupId" TEXT,
    "workspaceId" TEXT,
    "postId" TEXT,
    "ideaId" TEXT,
    "rssFeedItemId" TEXT,
    "collection" TEXT NOT NULL DEFAULT 'default',
    "type" "MediaType" NOT NULL,
    "path" TEXT NOT NULL,
    "originalFilename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "meta" JSONB,
    "uploadToken" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "medias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_templates" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "visibility" VARCHAR(16) NOT NULL,
    "emoji" VARCHAR(16),
    "title" VARCHAR(120) NOT NULL,
    "description" VARCHAR(255),
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "post_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idea_stages" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idea_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ideas" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "ideaStageId" TEXT,
    "title" TEXT,
    "body" TEXT,
    "media" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ideas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_labels" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" VARCHAR(7) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workspace_labels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_workspace_label" (
    "postId" TEXT NOT NULL,
    "labelId" TEXT NOT NULL,

    CONSTRAINT "post_workspace_label_pkey" PRIMARY KEY ("postId","labelId")
);

-- CreateTable
CREATE TABLE "idea_workspace_label" (
    "ideaId" TEXT NOT NULL,
    "labelId" TEXT NOT NULL,

    CONSTRAINT "idea_workspace_label_pkey" PRIMARY KEY ("ideaId","labelId")
);

-- CreateTable
CREATE TABLE "workspace_signatures" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workspace_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_source_connections" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalUserId" TEXT,
    "externalTeamId" TEXT,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "media_source_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "posts_workspaceId_status_scheduledAt_idx" ON "posts"("workspaceId", "status", "scheduledAt");

-- CreateIndex
CREATE INDEX "posts_socialAccountId_status_scheduledAt_idx" ON "posts"("socialAccountId", "status", "scheduledAt");

-- CreateIndex
CREATE INDEX "posts_socialAccountId_publishStatus_publishedAt_idx" ON "posts"("socialAccountId", "publishStatus", "publishedAt");

-- CreateIndex
CREATE INDEX "posts_socialAccountId_platformPostId_idx" ON "posts"("socialAccountId", "platformPostId");

-- CreateIndex
CREATE INDEX "posts_platformPostId_idx" ON "posts"("platformPostId");

-- CreateIndex
CREATE INDEX "posts_publishStatus_lastReconciledAt_idx" ON "posts"("publishStatus", "lastReconciledAt");

-- CreateIndex
CREATE INDEX "posts_publishStatus_retryAt_idx" ON "posts"("publishStatus", "retryAt");

-- CreateIndex
CREATE INDEX "posts_workspaceId_publishStatus_publishedAt_idx" ON "posts"("workspaceId", "publishStatus", "publishedAt");

-- CreateIndex
CREATE INDEX "posts_scheduleMode_status_scheduledAt_idx" ON "posts"("scheduleMode", "status", "scheduledAt");

-- CreateIndex
CREATE INDEX "posts_workspaceId_origin_idx" ON "posts"("workspaceId", "origin");

-- CreateIndex
CREATE INDEX "posts_postGroupId_idx" ON "posts"("postGroupId");

-- CreateIndex
CREATE INDEX "posts_status_scheduledAt_idx" ON "posts"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "posts_status_publishedAt_idx" ON "posts"("status", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "medias_uploadToken_key" ON "medias"("uploadToken");

-- CreateIndex
CREATE INDEX "medias_groupId_idx" ON "medias"("groupId");

-- CreateIndex
CREATE INDEX "medias_workspaceId_idx" ON "medias"("workspaceId");

-- CreateIndex
CREATE INDEX "medias_postId_idx" ON "medias"("postId");

-- CreateIndex
CREATE INDEX "medias_ideaId_idx" ON "medias"("ideaId");

-- CreateIndex
CREATE INDEX "medias_collection_createdAt_idx" ON "medias"("collection", "createdAt");

-- CreateIndex
CREATE INDEX "medias_path_idx" ON "medias"("path");

-- CreateIndex
CREATE INDEX "post_templates_workspaceId_visibility_createdAt_idx" ON "post_templates"("workspaceId", "visibility", "createdAt");

-- CreateIndex
CREATE INDEX "post_templates_workspaceId_userId_idx" ON "post_templates"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "idea_stages_workspaceId_position_idx" ON "idea_stages"("workspaceId", "position");

-- CreateIndex
CREATE INDEX "ideas_workspaceId_ideaStageId_position_idx" ON "ideas"("workspaceId", "ideaStageId", "position");

-- CreateIndex
CREATE INDEX "ideas_workspaceId_createdAt_idx" ON "ideas"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "workspace_labels_workspaceId_idx" ON "workspace_labels"("workspaceId");

-- CreateIndex
CREATE INDEX "post_workspace_label_labelId_idx" ON "post_workspace_label"("labelId");

-- CreateIndex
CREATE INDEX "idea_workspace_label_labelId_idx" ON "idea_workspace_label"("labelId");

-- CreateIndex
CREATE INDEX "workspace_signatures_workspaceId_idx" ON "workspace_signatures"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "media_source_connections_userId_source_key" ON "media_source_connections"("userId", "source");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_approvalRequestedBy_fkey" FOREIGN KEY ("approvalRequestedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medias" ADD CONSTRAINT "medias_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medias" ADD CONSTRAINT "medias_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medias" ADD CONSTRAINT "medias_ideaId_fkey" FOREIGN KEY ("ideaId") REFERENCES "ideas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_templates" ADD CONSTRAINT "post_templates_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_templates" ADD CONSTRAINT "post_templates_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_stages" ADD CONSTRAINT "idea_stages_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_ideaStageId_fkey" FOREIGN KEY ("ideaStageId") REFERENCES "idea_stages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_labels" ADD CONSTRAINT "workspace_labels_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_workspace_label" ADD CONSTRAINT "post_workspace_label_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_workspace_label" ADD CONSTRAINT "post_workspace_label_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES "workspace_labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_workspace_label" ADD CONSTRAINT "idea_workspace_label_ideaId_fkey" FOREIGN KEY ("ideaId") REFERENCES "ideas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_workspace_label" ADD CONSTRAINT "idea_workspace_label_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES "workspace_labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_signatures" ADD CONSTRAINT "workspace_signatures_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_source_connections" ADD CONSTRAINT "media_source_connections_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: every existing workspace starts with the three default idea groups (TryPost `backfillDefaultStages`).
INSERT INTO "idea_stages" ("id", "workspaceId", "name", "position", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, w."id",
       CASE WHEN lower(split_part(w."language", '-', 1)) = 'pt'
            THEN (ARRAY['A fazer', 'Em andamento', 'Concluído'])[s."position" + 1]
            ELSE (ARRAY['To Do', 'In Progress', 'Done'])[s."position" + 1] END,
       s."position", NOW(), NOW()
FROM "workspaces" w
CROSS JOIN (VALUES (0), (1), (2)) AS s("position")
WHERE NOT EXISTS (SELECT 1 FROM "idea_stages" i WHERE i."workspaceId" = w."id");
