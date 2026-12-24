import { getCurrentWorkspaceId } from "@/lib/auth";
import { isPublishingEnabled, isUnifiedLogin } from "@/lib/env";
import { ApiError } from "@/lib/integrations/http";
import { deleteReelDraft, listReelDrafts, PUBLISH_STALE_MS } from "@/lib/reels/drafts";
import { reelRouteError, requireReelId, requireReelManager } from "@/lib/reels/route-access";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const workspaceId = await getCurrentWorkspaceId();
    if (!workspaceId) throw new ApiError("Unauthorized", 401);
    const drafts = await listReelDrafts(workspaceId);
    return Response.json(
      {
        publishingEnabled: isPublishingEnabled() || isUnifiedLogin(),
        reels: drafts.map((draft) => ({
          ...draft,
          canPublish:
            draft.status === "READY" ||
            (draft.status === "FAILED" && draft.size !== null) ||
            (draft.status === "PUBLISHING" &&
              Date.now() - draft.updatedAt.getTime() > PUBLISH_STALE_MS),
        })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return reelRouteError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const workspaceId = await requireReelManager(request);
    await deleteReelDraft(workspaceId, requireReelId(request));
    return Response.json({ success: true });
  } catch (error) {
    return reelRouteError(error);
  }
}
