-- Indexes for the Publish page, calendar and board queries (stage 4, B3).
CREATE INDEX "posts_workspaceId_status_publishedAt_idx" ON "posts"("workspaceId", "status", "publishedAt");

CREATE INDEX "posts_workspaceId_status_createdAt_idx" ON "posts"("workspaceId", "status", "createdAt");

CREATE INDEX "campaigns_workspaceId_scheduledFor_idx" ON "campaigns"("workspaceId", "scheduledFor");

CREATE INDEX "campaigns_workspaceId_sentAt_idx" ON "campaigns"("workspaceId", "sentAt");

-- The Publish page's sent tab and the board columns list posts newest attempt first (COALESCE(publishedAt, scheduledAt, createdAt)).
-- Prisma cannot declare an expression index, so it exists only here; it turns a sort of every sent post into a walk of the first page.
CREATE INDEX "posts_workspaceId_latest_attempt_idx" ON "posts"("workspaceId", (COALESCE("publishedAt", "scheduledAt", "createdAt")) DESC, "id");
