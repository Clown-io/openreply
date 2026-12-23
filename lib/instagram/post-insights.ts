import {
  getAllUserMedia,
  getMediaInsights,
  PermissionError,
  type InstagramContext,
  type InstagramMedia,
  type InstagramMediaInsights,
} from "@/lib/instagram/provider";

const BASE_METRICS = ["reach", "saved", "shares", "total_interactions"];

// Reels only, and only from Meta: Instagram rejects the whole request when a
// metric does not apply to the media, and Zernio does not report these.
const REEL_WATCH_METRICS = [
  "ig_reels_avg_watch_time",
  "ig_reels_video_view_total_time",
];

function isVideoLike(media: InstagramMedia): boolean {
  return media.media_product_type === "REELS" || media.media_type === "VIDEO";
}

/**
 * Insight metrics for one post, with watch time for reels.
 *
 * Instagram marks the watch-time metrics as in development and refuses them
 * for some reels. When that happens the request is repeated without them, so
 * a reel never loses its views and reach over a metric it cannot report. A
 * missing insights permission is not retried; it is thrown to the caller.
 */
export async function getPostInsights(
  context: InstagramContext,
  media: InstagramMedia
): Promise<InstagramMediaInsights> {
  const metrics = isVideoLike(media) ? ["views", ...BASE_METRICS] : BASE_METRICS;
  const wantsWatchTime =
    context.provider === "META" && media.media_product_type === "REELS";

  if (wantsWatchTime) {
    try {
      return await getMediaInsights({
        context,
        mediaId: media.id,
        metrics: [...metrics, ...REEL_WATCH_METRICS],
      });
    } catch (error) {
      if (error instanceof PermissionError) throw error;
    }
  }
  return getMediaInsights({ context, mediaId: media.id, metrics });
}

/**
 * Instagram reports reel watch time in milliseconds. Returns seconds, or null
 * when the metric is missing.
 */
export function watchSeconds(milliseconds: number | undefined): number | null {
  return typeof milliseconds === "number" ? milliseconds / 1000 : null;
}

export interface PostWithInsights {
  id: string;
  caption: string | null;
  permalink: string | null;
  thumbnailUrl: string | null;
  mediaType: string;
  timestamp: string;
  views: number | null;
  reach: number | null;
  likes: number;
  comments: number;
  saved: number | null;
  shares: number | null;
  /** Reels only: average seconds watched per play. Null when not reported. */
  avgWatchSeconds: number | null;
  /** Reels only: seconds watched in total, replays included. */
  totalWatchSeconds: number | null;
}

// How many insight requests to run at once.
const INSIGHTS_CONCURRENCY = 8;

/** Map over items with a bounded number of in-flight async operations. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker()
  );
  await Promise.all(workers);
  return results;
}

/**
 * The account's most recent posts, newest first, each with its insights.
 *
 * Likes and comments come free with basic media fields. Views, reach, saved,
 * shares and reel watch time need the insights permission, so they are fetched
 * per post with bounded concurrency and left null when unavailable.
 * `insightsAvailable` is false when the token lacks that permission.
 */
export async function getPostsWithInsights(
  context: InstagramContext,
  max: number
): Promise<{ posts: PostWithInsights[]; insightsAvailable: boolean }> {
  const media = await getAllUserMedia({ context, max });
  let insightsAvailable = false;
  let permissionDenied = false;

  const insights = await mapWithConcurrency(
    media,
    INSIGHTS_CONCURRENCY,
    async (m) => {
      try {
        const data = await getPostInsights(context, m);
        insightsAvailable = true;
        return data;
      } catch (err) {
        if (err instanceof PermissionError) permissionDenied = true;
        return null;
      }
    }
  );

  const posts = media.map((m, i) => {
    const ins = insights[i];
    return {
      id: m.id,
      caption: m.caption?.trim().slice(0, 120) ?? null,
      permalink: m.permalink ?? null,
      thumbnailUrl: m.thumbnail_url ?? m.media_url ?? null,
      mediaType: m.media_product_type ?? m.media_type,
      timestamp: m.timestamp,
      views: ins?.views ?? null,
      reach: ins?.reach ?? null,
      likes: m.like_count ?? 0,
      comments: m.comments_count ?? 0,
      saved: ins?.saved ?? null,
      shares: ins?.shares ?? null,
      avgWatchSeconds: watchSeconds(ins?.ig_reels_avg_watch_time),
      totalWatchSeconds: watchSeconds(ins?.ig_reels_video_view_total_time),
    };
  });

  return { posts, insightsAvailable: insightsAvailable && !permissionDenied };
}
