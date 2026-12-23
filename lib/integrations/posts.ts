import { getWorkspaceInstagramAccount } from "@/lib/instagram-accounts";
import { createInstagramContext } from "@/lib/instagram/provider";
import { getPostsWithInsights, type PostWithInsights } from "@/lib/instagram/post-insights";
import { ApiError } from "./http";
import { requireScope, type ServiceContext } from "./auth";

export const MAX_LISTED_POSTS = 25;
const CACHE_MS = 5 * 60 * 1000;

type Listing = { account: { id: string; username: string }; insightsAvailable: boolean; posts: Omit<PostWithInsights, "thumbnailUrl">[] };

// Each listing costs one Instagram request per post, and a client may ask
// often. Insights lag by hours anyway, so a listing is reused for a few
// minutes. Per process: on serverless a cold instance fetches again.
const cache = new Map<string, { at: number; listing: Listing }>();

/** The account's recent posts with views, reach, engagement and reel watch time. */
export async function listPosts(context: ServiceContext, { instagramAccountId, limit = 10 }: { instagramAccountId?: string | null; limit?: number }) {
  requireScope(context, "insights:read");
  const account = await getWorkspaceInstagramAccount(context.workspaceId, instagramAccountId);
  if (!account) throw new ApiError(instagramAccountId ? "Instagram account not found" : "No Instagram account connected", 404);

  let cached = cache.get(account.id);
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    let result: Awaited<ReturnType<typeof getPostsWithInsights>>;
    try {
      result = await getPostsWithInsights(await createInstagramContext(account), MAX_LISTED_POSTS);
    } catch {
      throw new ApiError("Instagram posts could not be loaded", 502);
    }
    cached = { at: Date.now(), listing: {
      account: { id: account.id, username: account.username },
      insightsAvailable: result.insightsAvailable,
      // Thumbnail links are signed and expire, so they are left out.
      posts: result.posts.map((post) => { const copy: Partial<PostWithInsights> = { ...post }; delete copy.thumbnailUrl; return copy as Listing["posts"][number]; }),
    } };
    cache.set(account.id, cached);
  }
  return { ...cached.listing, posts: cached.listing.posts.slice(0, limit),
    note: "Newest first. avgWatchSeconds, totalWatchSeconds and skipRatePercent (share of plays swiped away early; lower is better) are reels only; null means Instagram did not report the metric. Insights can be up to 48 hours behind." };
}

export function clearPostsCache() { cache.clear(); }
