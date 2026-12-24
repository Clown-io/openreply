import { prisma } from "@/lib/db/client";
import { serveReelVideo } from "@/lib/reels/storage";

export const dynamic = "force-dynamic";

/**
 * The link Instagram downloads a reel's video from. Public by necessity, so it
 * is protected by an unguessable token and answers only while that reel is
 * being published.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const draft = /^[a-f0-9]{64}$/.test(token)
    ? await prisma.reelDraft.findFirst({
        where: { publicToken: token, status: "PUBLISHING" },
        select: { storedName: true, contentType: true },
      })
    : null;
  if (!draft?.storedName || !draft.contentType) {
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  return serveReelVideo(request, { storedName: draft.storedName, contentType: draft.contentType });
}

export const HEAD = GET;
