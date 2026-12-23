import { prisma } from "@/lib/db/client";
import { checkCampaignFile, cleanCampaignFilename, type CampaignFileProblem } from "./files";

export const CAMPAIGN_FILE_PROBLEMS: Record<CampaignFileProblem, string> = {
  empty: "The file is empty",
  "too-large": "The file is larger than 4 MB",
  type: "This file type is not allowed",
};

export const campaignFileDetails = { filename: true, contentType: true, size: true, createdAt: true } as const;

/**
 * Check a file against the campaign file rules and store it as the campaign's
 * file, replacing any earlier one. The caller has already established that
 * the campaign belongs to `workspaceId`.
 */
export async function storeCampaignFile({ workspaceId, automationId, filename, data }: {
  workspaceId: string;
  automationId: string;
  filename: string;
  data: Uint8Array;
}) {
  const cleaned = cleanCampaignFilename(filename);
  const checked = checkCampaignFile(cleaned, data.length);
  if (!checked.ok) return { ok: false as const, problem: checked.problem };

  // Copied into a buffer of its own, which is the type Prisma stores.
  const fields = { filename: cleaned, contentType: checked.contentType, size: data.length, data: new Uint8Array(data) };
  const file = await prisma.campaignFile.upsert({
    where: { automationId },
    create: { ...fields, workspaceId, automationId },
    update: { ...fields, createdAt: new Date() },
    select: campaignFileDetails,
  });
  return { ok: true as const, file };
}
