-- Additive only: existing campaigns keep email capture off.
CREATE TYPE "LeadStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

ALTER TABLE "Automation"
  ADD COLUMN "emailCaptureEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "emailSubject" TEXT,
  ADD COLUMN "emailBody" TEXT,
  ADD COLUMN "emailConfirmMessage" TEXT;

CREATE TABLE "CampaignFile" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "automationId" TEXT NOT NULL,
  "filename" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampaignFile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampaignFile_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CampaignFile_automationId_key" ON "CampaignFile"("automationId");
CREATE INDEX "CampaignFile_workspaceId_idx" ON "CampaignFile"("workspaceId");

CREATE TABLE "Lead" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "automationId" TEXT NOT NULL,
  "instagramAccountId" TEXT NOT NULL,
  "instagramUserId" TEXT NOT NULL,
  "username" TEXT,
  "email" TEXT NOT NULL,
  "status" "LeadStatus" NOT NULL DEFAULT 'PENDING',
  "sendCount" INTEGER NOT NULL DEFAULT 0,
  "lastMessageId" TEXT,
  "errorMessage" TEXT,
  "emailSentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Lead_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Lead_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Lead_instagramAccountId_fkey" FOREIGN KEY ("instagramAccountId") REFERENCES "InstagramAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Lead_automationId_instagramUserId_key" ON "Lead"("automationId", "instagramUserId");
CREATE INDEX "Lead_workspaceId_idx" ON "Lead"("workspaceId");
CREATE INDEX "Lead_instagramAccountId_idx" ON "Lead"("instagramAccountId");
