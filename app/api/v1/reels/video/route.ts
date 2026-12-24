import { authenticateService, requireScope } from "@/lib/integrations/auth";
import { apiError, ApiError, checkOrigin } from "@/lib/integrations/http";
import { reelErrorDetails, uploadReelVideo } from "@/lib/reels/drafts";
import { MAX_REEL_BYTES } from "@/lib/reels/storage";

// Large uploads over a slow connection.
export const maxDuration = 300;

/**
 * Upload the video of a trial reel draft as the raw request body:
 *
 *   curl -T reel.mp4 -H "Authorization: Bearer orp_..." \
 *     "https://YOUR-DOMAIN/api/v1/reels/video?id=DRAFT_ID"
 *
 * The body is streamed to disk, so it is not multipart form data: parsing a
 * form would hold the whole video in memory. This never publishes anything.
 */
export async function PUT(request: Request) {
  try {
    checkOrigin(request);
    const context = await authenticateService(request);
    requireScope(context, "reels:write");
    const id = new URL(request.url).searchParams.get("id");
    if (!id || id.length > 100) throw new ApiError("Reel draft id required");
    if (request.headers.get("content-type")?.includes("multipart/form-data")) {
      throw new ApiError("Send the video as the raw request body (curl -T), not as form data", 415);
    }
    if (Number(request.headers.get("content-length") ?? 0) > MAX_REEL_BYTES) {
      throw new ApiError("The video is larger than 300 MB", 413);
    }
    if (!request.body) throw new ApiError("Empty body");
    const data = await uploadReelVideo(context.workspaceId, id, request.body);
    return Response.json(
      { data: { ...data, note: "Ready. A person must review and publish it on the Reels page of the dashboard." } },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const known = reelErrorDetails(error);
    return apiError(known ? new ApiError(known.message, known.status) : error);
  }
}
