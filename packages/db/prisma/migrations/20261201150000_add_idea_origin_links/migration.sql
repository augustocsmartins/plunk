-- An idea remembers the post or the e-mail campaign made from it (stage 4, decision D10); both links clear when the target is deleted.
ALTER TABLE "ideas" ADD COLUMN "postId" TEXT,
ADD COLUMN "emailCampaignId" TEXT;

CREATE INDEX "ideas_postId_idx" ON "ideas"("postId");

CREATE INDEX "ideas_emailCampaignId_idx" ON "ideas"("emailCampaignId");

ALTER TABLE "ideas" ADD CONSTRAINT "ideas_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ideas" ADD CONSTRAINT "ideas_emailCampaignId_fkey" FOREIGN KEY ("emailCampaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
