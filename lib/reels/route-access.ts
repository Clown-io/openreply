import { apiError, ApiError, checkOrigin } from "@/lib/integrations/http";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";
import { reelErrorDetails } from "./drafts";

/** The signed-in owner or admin's workspace, for actions on reels. */
export async function requireReelManager(request: Request): Promise<string> {
  checkOrigin(request);
  const context = await getCurrentWorkspaceContext();
  if (!context) throw new ApiError("Unauthorized", 401);
  if (!canManageWorkspace(context.role)) {
    throw new ApiError("Only owners and admins can manage reels", 403);
  }
  return context.workspaceId;
}

export function requireReelId(request: Request): string {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) throw new ApiError("Reel draft id required");
  return id;
}

export function reelRouteError(error: unknown): Response {
  const known = reelErrorDetails(error);
  return apiError(known ? new ApiError(known.message, known.status) : error);
}
