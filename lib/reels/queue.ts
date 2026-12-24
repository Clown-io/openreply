import { Queue } from "bullmq";
import { getRedisConnection } from "@/lib/queue/client";

export const REEL_QUEUE_NAME = "reel-publishing";
export type PublishReelJob = { draftId: string };

let queue: Queue<PublishReelJob> | null = null;

/** Separate from the DM queue, so waiting on Instagram never holds up a DM. */
export function getReelQueue(): Queue<PublishReelJob> {
  queue ??= new Queue<PublishReelJob>(REEL_QUEUE_NAME, {
    connection: getRedisConnection(),
    // A failed publish is retried by a person, who sees why it failed.
    defaultJobOptions: { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 100 } },
  });
  return queue;
}
