import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getWorkspaceInstagramAccount } from "@/lib/instagram-accounts";
import { getReelQueue } from "./queue";
import { deleteReelVideo, ReelVideoError, saveReelVideo } from "./storage";

export const reelDraftSchema = z
  .object({
    caption: z.string().max(2200).describe("The reel's caption, hashtags included."),
    graduationStrategy: z
      .enum(["MANUAL", "SS_PERFORMANCE"])
      .optional()
      .default("MANUAL")
      .describe(
        "MANUAL: the owner shares it with followers from the Instagram app. SS_PERFORMANCE: Instagram does so automatically if it performs well."
      ),
    instagramAccountId: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Defaults to the most recently connected Instagram account."),
  })
  .strict();

// Bounds the disk one workspace can fill: each draft may hold 300 MB.
export const MAX_OPEN_DRAFTS = 10;

// The worker gives up after 15 minutes, so a draft publishing for longer lost
// its job and may be started again.
export const PUBLISH_STALE_MS = 20 * 60 * 1000;

export class ReelDraftError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export const reelDraftFields = {
  id: true,
  caption: true,
  graduationStrategy: true,
  status: true,
  size: true,
  mediaId: true,
  errorMessage: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  instagramAccount: { select: { id: true, username: true } },
} as const;

export async function createReelDraft(
  workspaceId: string,
  input: z.infer<typeof reelDraftSchema>
) {
  const account = await getWorkspaceInstagramAccount(workspaceId, input.instagramAccountId);
  if (!account) throw new ReelDraftError("Instagram account not found", 404);
  if (account.provider !== "META") {
    throw new ReelDraftError("Trial reels need an account connected directly through Meta, not Zernio");
  }
  const open = await prisma.reelDraft.count({
    where: { workspaceId, status: { not: "PUBLISHED" } },
  });
  if (open >= MAX_OPEN_DRAFTS) {
    throw new ReelDraftError(
      `There are already ${MAX_OPEN_DRAFTS} unpublished reels. Publish or delete some in the dashboard first.`,
      409
    );
  }
  return prisma.reelDraft.create({
    data: {
      workspaceId,
      instagramAccountId: account.id,
      caption: input.caption,
      graduationStrategy: input.graduationStrategy,
    },
    select: reelDraftFields,
  });
}

export function listReelDrafts(workspaceId: string) {
  return prisma.reelDraft.findMany({
    where: { workspaceId },
    select: reelDraftFields,
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

/**
 * Store the draft's video. Accepted once: replacing it later would let the
 * video change between a person reviewing the draft and publishing it.
 */
export async function uploadReelVideo(
  workspaceId: string,
  id: string,
  body: ReadableStream<Uint8Array>
) {
  const draft = await prisma.reelDraft.findFirst({
    where: { id, workspaceId },
    select: { status: true },
  });
  if (!draft) throw new ReelDraftError("Reel draft not found", 404);
  const alreadyUploaded = () =>
    new ReelDraftError("This draft already has a video. Create a new draft to use another one.", 409);
  if (draft.status !== "AWAITING_VIDEO") throw alreadyUploaded();

  const video = await saveReelVideo(body);
  let stored = false;
  try {
    const claimed = await prisma.reelDraft.updateMany({
      where: { id, workspaceId, status: "AWAITING_VIDEO" },
      data: { ...video, status: "READY" },
    });
    stored = claimed.count === 1;
  } finally {
    if (!stored) await deleteReelVideo(video.storedName);
  }
  if (!stored) throw alreadyUploaded();
  return { id, status: "READY" as const, size: video.size, contentType: video.contentType };
}

/** Start publishing. Only ever called for a signed-in owner or admin. */
export async function startReelPublish(workspaceId: string, id: string) {
  const claimed = await prisma.reelDraft.updateMany({
    where: {
      id,
      workspaceId,
      storedName: { not: null },
      OR: [
        { status: { in: ["READY", "FAILED"] } },
        { status: "PUBLISHING", updatedAt: { lt: new Date(Date.now() - PUBLISH_STALE_MS) } },
      ],
    },
    data: {
      status: "PUBLISHING",
      publicToken: randomBytes(32).toString("hex"),
      errorMessage: null,
    },
  });
  if (claimed.count === 0) {
    throw new ReelDraftError("This reel is not ready to publish, or is already being published", 409);
  }
  try {
    await getReelQueue().add("publish", { draftId: id }, { jobId: `reel_${id}_${Date.now()}` });
  } catch {
    await prisma.reelDraft.updateMany({
      where: { id, status: "PUBLISHING" },
      data: { status: "FAILED", publicToken: null, errorMessage: "The publishing queue is unavailable" },
    });
    throw new ReelDraftError("The publishing queue is unavailable", 503);
  }
}

export async function deleteReelDraft(workspaceId: string, id: string) {
  const draft = await prisma.reelDraft.findFirst({
    where: { id, workspaceId },
    select: { storedName: true },
  });
  if (!draft) throw new ReelDraftError("Reel draft not found", 404);
  const removed = await prisma.reelDraft.deleteMany({
    where: { id, workspaceId, status: { not: "PUBLISHING" } },
  });
  if (removed.count === 0) throw new ReelDraftError("This reel is being published", 409);
  await deleteReelVideo(draft.storedName);
}

/** The status and message to answer with, for errors meant for the caller. */
export function reelErrorDetails(error: unknown) {
  return error instanceof ReelDraftError || error instanceof ReelVideoError
    ? { status: error.status, message: error.message }
    : null;
}
