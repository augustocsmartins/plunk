-- AlterTable
ALTER TABLE "instagram_send_operations"
    ADD COLUMN "payload" JSONB,
    ADD COLUMN "ownerEpoch" INTEGER,
    ADD COLUMN "holdUntil" TIMESTAMP(3),
    ADD COLUMN "providerMessageId" TEXT;

-- CreateIndex
CREATE INDEX "instagram_send_operations_platformUserId_reservedAt_idx" ON "instagram_send_operations"("platformUserId", "reservedAt");
