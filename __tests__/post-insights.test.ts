import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  getMediaInsights: vi.fn(),
  PermissionError: class PermissionError extends Error {},
}));
vi.mock("@/lib/instagram/provider", () => ({
  getMediaInsights: state.getMediaInsights,
  PermissionError: state.PermissionError,
}));

import { getPostInsights, skipRatePercent, watchSeconds } from "../lib/instagram/post-insights";

const meta = { provider: "META" } as never;
const zernio = { provider: "ZERNIO" } as never;
const reel = { id: "reel", media_type: "VIDEO", media_product_type: "REELS", timestamp: "" };
const image = { id: "image", media_type: "IMAGE", media_product_type: "FEED", timestamp: "" };
const feedVideo = { id: "video", media_type: "VIDEO", media_product_type: "FEED", timestamp: "" };
const base = ["reach", "saved", "shares", "total_interactions"];
const watch = ["ig_reels_avg_watch_time", "ig_reels_video_view_total_time"];
const skip = ["reels_skip_rate"];
const requested = () => state.getMediaInsights.mock.calls.map(([args]) => args.metrics);

beforeEach(() => {
  vi.clearAllMocks();
  state.getMediaInsights.mockResolvedValue({ views: 10 });
});

describe("getPostInsights", () => {
  it("asks for watch time on reels only", async () => {
    await getPostInsights(meta, reel);
    await getPostInsights(meta, image);
    await getPostInsights(meta, feedVideo);
    expect(requested()).toEqual([["views", ...base, ...watch, ...skip], base, ["views", ...base]]);
  });
  it("does not ask Zernio for watch time", async () => {
    await getPostInsights(zernio, reel);
    expect(requested()).toEqual([["views", ...base]]);
  });
  it("keeps watch time when Instagram refuses only the skip rate", async () => {
    state.getMediaInsights.mockRejectedValueOnce(new Error("metric not supported")).mockResolvedValueOnce({ views: 7, ig_reels_avg_watch_time: 8400 });
    expect(await getPostInsights(meta, reel)).toEqual({ views: 7, ig_reels_avg_watch_time: 8400 });
    expect(requested()).toEqual([["views", ...base, ...watch, ...skip], ["views", ...base, ...watch]]);
  });
  it("keeps a reel's other metrics when Instagram refuses every reel metric", async () => {
    state.getMediaInsights.mockRejectedValueOnce(new Error("metric not supported")).mockRejectedValueOnce(new Error("metric not supported")).mockResolvedValueOnce({ views: 7, reach: 5 });
    expect(await getPostInsights(meta, reel)).toEqual({ views: 7, reach: 5 });
    expect(requested()).toEqual([["views", ...base, ...watch, ...skip], ["views", ...base, ...watch], ["views", ...base]]);
  });
  it("does not retry a missing insights permission", async () => {
    state.getMediaInsights.mockRejectedValue(new state.PermissionError("no scope"));
    await expect(getPostInsights(meta, reel)).rejects.toBeInstanceOf(state.PermissionError);
    expect(state.getMediaInsights).toHaveBeenCalledTimes(1);
  });
});

describe("watchSeconds", () => {
  it("converts milliseconds and keeps a missing metric distinct from zero", () => {
    expect(watchSeconds(8400)).toBe(8.4);
    expect(watchSeconds(0)).toBe(0);
    expect(watchSeconds(undefined)).toBeNull();
  });
});

describe("skipRatePercent", () => {
  it("reads a fraction or a percentage and keeps a missing metric distinct from zero", () => {
    expect(skipRatePercent(0.4237)).toBe(42.4);
    expect(skipRatePercent(42.37)).toBe(42.4);
    expect(skipRatePercent(1)).toBe(100);
    expect(skipRatePercent(0)).toBe(0);
    expect(skipRatePercent(undefined)).toBeNull();
  });
});
