ALTER TABLE "instagram_ad_media_mappings" ADD COLUMN "commentMediaId" TEXT;
ALTER TABLE "instagram_send_operations" ADD COLUMN "conversationId" TEXT;
CREATE INDEX "instagram_send_inbox_status_idx"
  ON "instagram_send_operations"("socialAccountId", "conversationId", "status", "createdAt");
CREATE INDEX "dm_logs_socialAccountId_commentId_idx" ON "dm_logs"("socialAccountId", "commentId");

CREATE TABLE "instagram_comment_sweeps" (
  "socialAccountId" TEXT PRIMARY KEY REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "epoch" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3),
  "phase" TEXT NOT NULL DEFAULT 'SCOPES',
  "discoveryCursor" TEXT,
  "scanRecentMedia" BOOLEAN NOT NULL DEFAULT false,
  "admissionAt" TIMESTAMP(3),
  "admitted" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "instagram_comment_scan_media" (
  "socialAccountId" TEXT NOT NULL REFERENCES "instagram_comment_sweeps"("socialAccountId") ON DELETE CASCADE ON UPDATE CASCADE,
  "mediaId" TEXT NOT NULL,
  "originalMediaId" TEXT,
  "cursor" TEXT,
  "complete" BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY ("socialAccountId", "mediaId")
);
CREATE INDEX "instagram_scan_media_incomplete_idx"
  ON "instagram_comment_scan_media"("socialAccountId", "complete", "mediaId");

CREATE TABLE "instagram_comment_candidates" (
  "socialAccountId" TEXT NOT NULL REFERENCES "instagram_comment_sweeps"("socialAccountId") ON DELETE CASCADE ON UPDATE CASCADE,
  "commentId" TEXT NOT NULL,
  "mediaId" TEXT NOT NULL,
  "originalMediaId" TEXT,
  "authorId" TEXT NOT NULL,
  "authorUsername" TEXT,
  "text" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "ownerReplied" BOOLEAN NOT NULL,
  PRIMARY KEY ("socialAccountId", "commentId")
);
CREATE INDEX "instagram_comment_candidates_order_idx"
  ON "instagram_comment_candidates"("socialAccountId", "occurredAt", "commentId");

CREATE TABLE "instagram_observed_comment_replies" (
  "socialAccountId" TEXT NOT NULL REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "commentId" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("socialAccountId", "commentId")
);
CREATE INDEX "instagram_observed_replies_expiry_idx"
  ON "instagram_observed_comment_replies"("socialAccountId", "observedAt");

-- Arm already-published versions using the time their wait originally started.
INSERT INTO "instagram_next_reel_bindings"
  ("id", "workflowId", "workflowVersionId", "socialAccountId", "armedAt")
SELECT v."id", w."id", v."id", a."id", v."publishedAt"
FROM "workflows" w
JOIN "workflow_versions" v ON v."id" = w."publishedVersionId"
JOIN "social_accounts" a
  ON a."id" = v."entryConfig"#>>'{triggerConfig,socialAccountId}' AND a."workspaceId" = w."workspaceId"
WHERE w."triggerType" = 'INSTAGRAM'
  AND v."entryConfig"#>>'{triggerConfig,commentScope,type}' = 'NEXT_REEL'
ON CONFLICT ("workflowVersionId") DO NOTHING;
