import { getCurrentWorkspaceId } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { ApiError } from "@/lib/integrations/http";
import { reelRouteError, requireReelId } from "@/lib/reels/route-access";
import { serveReelVideo } from "@/lib/reels/storage";

export const dynamic = "force-dynamic";

/** Preview a draft's video in the dashboard. */
export async function GET(request: Request) {
  try {
    const workspaceId = await getCurrentWorkspaceId();
    if (!workspaceId) throw new ApiError("Unauthorized", 401);
    const draft = await prisma.reelDraft.findFirst({
      where: { id: requireReelId(request), workspaceId },
      select: { storedName: true, contentType: true },
    });
    if (!draft?.storedName || !draft.contentType) throw new ApiError("Video not found", 404);
    return await serveReelVideo(request, { storedName: draft.storedName, contentType: draft.contentType });
  } catch (error) {
    return reelRouteError(error);
  }
}
