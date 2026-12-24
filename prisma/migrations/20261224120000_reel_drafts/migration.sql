-- Additive only.
CREATE TYPE "ReelGraduation" AS ENUM ('MANUAL', 'SS_PERFORMANCE');
CREATE TYPE "ReelStatus" AS ENUM ('AWAITING_VIDEO', 'READY', 'PUBLISHING', 'PUBLISHED', 'FAILED');

CREATE TABLE "ReelDraft" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "instagramAccountId" TEXT NOT NULL,
  "caption" TEXT NOT NULL,
  "graduationStrategy" "ReelGraduation" NOT NULL DEFAULT 'MANUAL',
  "status" "ReelStatus" NOT NULL DEFAULT 'AWAITING_VIDEO',
  "storedName" TEXT,
  "contentType" TEXT,
  "size" INTEGER,
  "publicToken" TEXT,
  "containerId" TEXT,
  "mediaId" TEXT,
  "errorMessage" TEXT,
  "publishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReelDraft_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ReelDraft_instagramAccountId_fkey" FOREIGN KEY ("instagramAccountId") REFERENCES "InstagramAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ReelDraft_storedName_key" ON "ReelDraft"("storedName");
CREATE UNIQUE INDEX "ReelDraft_publicToken_key" ON "ReelDraft"("publicToken");
CREATE INDEX "ReelDraft_workspaceId_idx" ON "ReelDraft"("workspaceId");
CREATE INDEX "ReelDraft_instagramAccountId_idx" ON "ReelDraft"("instagramAccountId");
