import { Worker } from "bullmq";
import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { createInstagramContext } from "@/lib/instagram/context";
import {
  createTrialReelContainer,
  getContainerStatus,
  MetaApiError,
  publishContainer,
} from "@/lib/meta/client";
import { getRedisConnection } from "@/lib/queue/client";
import { REEL_QUEUE_NAME, type PublishReelJob } from "./queue";
import { deleteReelVideo } from "./storage";

const POLL_MS = 10_000;
const PROCESSING_TIMEOUT_MS = 15 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describe(error: unknown): string {
  if (error instanceof MetaApiError && (error.code === 10 || error.code === 200)) {
    return `Instagram refused permission to publish. Add the content publishing permission to your Meta app and reconnect the account. (${error.message})`;
  }
  return error instanceof Error ? error.message : "Unknown error";
}

/**
 * Publish one draft: hand Instagram the video link, wait until it has
 * processed the video, then make the reel public.
 *
 * The container id is saved as soon as it exists and reused by a later run.
 * Instagram publishes a container at most once and reports when it has, so
 * a restart, or a publish whose answer was lost, cannot post the reel twice.
 */
export async function publishReelDraft(draftId: string, pollMs = POLL_MS): Promise<void> {
  const draft = await prisma.reelDraft.findFirst({
    where: { id: draftId, status: "PUBLISHING" },
    include: { instagramAccount: true },
  });
  if (!draft) return;

  const finish = async (mediaId: string | null) => {
    await prisma.reelDraft.update({
      where: { id: draft.id },
      data: {
        status: "PUBLISHED",
        mediaId,
        publishedAt: new Date(),
        publicToken: null,
        storedName: null,
        errorMessage: null,
      },
    });
    // Instagram has its own copy now. The sweep catches a failed delete.
    await deleteReelVideo(draft.storedName).catch(() => undefined);
  };

  try {
    const context = await createInstagramContext(draft.instagramAccount);
    if (context.provider !== "META") throw new Error("This account cannot publish reels");
    const instagramId = draft.instagramAccount.instagramId;

    let containerId = draft.containerId;
    if (containerId) {
      const { status_code } = await getContainerStatus(context, containerId);
      if (status_code === "PUBLISHED") return await finish(null);
      if (status_code === "ERROR" || status_code === "EXPIRED") containerId = null;
    }
    if (!containerId) {
      const container = await createTrialReelContainer(context, instagramId, {
        videoUrl: `${getBaseUrl().replace(/\/$/, "")}/api/media/reels/${draft.publicToken}`,
        caption: draft.caption,
        graduationStrategy: draft.graduationStrategy,
      });
      containerId = container.id;
      await prisma.reelDraft.update({ where: { id: draft.id }, data: { containerId } });
    }

    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    for (;;) {
      let status: Awaited<ReturnType<typeof getContainerStatus>> | null = null;
      try {
        status = await getContainerStatus(context, containerId);
      } catch (error) {
        // A dropped connection is worth another look; an answer from Meta is not.
        if (error instanceof MetaApiError) throw error;
      }
      if (status?.status_code === "PUBLISHED") return await finish(null);
      if (status?.status_code === "FINISHED") break;
      if (status?.status_code === "ERROR" || status?.status_code === "EXPIRED") {
        throw new Error(`Instagram could not process the video: ${status.status ?? status.status_code}`);
      }
      if (Date.now() > deadline) throw new Error("Instagram took too long to process the video. Try again.");
      await sleep(pollMs);
    }

    let mediaId: string;
    try {
      mediaId = (await publishContainer(context, instagramId, containerId)).id;
    } catch (error) {
      // The answer may be lost although the reel went out: ask before failing.
      const after = await getContainerStatus(context, containerId).catch(() => null);
      if (after?.status_code === "PUBLISHED") return await finish(null);
      throw error;
    }
    await finish(mediaId);
  } catch (error) {
    const message = describe(error).slice(0, 500);
    console.error(`[Reels] Publishing ${draft.id} failed:`, message);
    await prisma.reelDraft.updateMany({
      where: { id: draft.id, status: "PUBLISHING" },
      data: { status: "FAILED", publicToken: null, errorMessage: message },
    });
  }
}

export function createReelWorker(): Worker<PublishReelJob> {
  const worker = new Worker<PublishReelJob>(
    REEL_QUEUE_NAME,
    (job) => publishReelDraft(job.data.draftId),
    { connection: getRedisConnection(), concurrency: 1 }
  );
  worker.on("error", (error) => console.error("[Reels] Worker error:", error.message));
  return worker;
}
