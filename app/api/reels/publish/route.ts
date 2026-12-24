import { startReelPublish } from "@/lib/reels/drafts";
import { reelRouteError, requireReelId, requireReelManager } from "@/lib/reels/route-access";

/**
 * Publish a reviewed reel to Instagram. Session only: a service key can
 * prepare a draft but never reach this.
 */
export async function POST(request: Request) {
  try {
    const workspaceId = await requireReelManager(request);
    await startReelPublish(workspaceId, requireReelId(request));
    return Response.json({ success: true }, { status: 202 });
  } catch (error) {
    return reelRouteError(error);
  }
}
