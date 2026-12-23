import { prisma } from "@/lib/db/client";
import { CAMPAIGN_FILE_PROBLEMS, storeCampaignFile } from "@/lib/campaigns/store-file";
import { ApiError } from "./http";
import { requireScope, type ServiceContext } from "./auth";

/**
 * Store `data` as the email file of one of the key's own campaigns. Shared by
 * the MCP tool (which downloads the bytes from a link) and the REST upload
 * (which receives them).
 *
 * `load` runs only after the key, the campaign and its state have been
 * checked, so nothing is downloaded or read for a request that will be refused.
 */
export async function attachCampaignFile(
  context: ServiceContext,
  campaignId: string,
  filename: string,
  load: () => Promise<Uint8Array>
) {
  requireScope(context, "campaigns:write");
  const campaign = await prisma.automation.findFirst({
    where: { id: campaignId, workspaceId: context.workspaceId },
    select: { id: true, isActive: true },
  });
  if (!campaign) throw new ApiError("Campaign not found", 404);
  // A key cannot change what a live campaign sends, only prepare a paused one.
  if (campaign.isActive) {
    throw new ApiError("The campaign is active. Pause it in the dashboard before changing its file.", 409);
  }
  const stored = await storeCampaignFile({
    workspaceId: context.workspaceId,
    automationId: campaign.id,
    filename,
    data: await load(),
  });
  if (!stored.ok) {
    throw new ApiError(CAMPAIGN_FILE_PROBLEMS[stored.problem], stored.problem === "too-large" ? 413 : 400);
  }
  return {
    campaignId: campaign.id,
    filename: stored.file.filename,
    size: stored.file.size,
    contentType: stored.file.contentType,
  };
}
