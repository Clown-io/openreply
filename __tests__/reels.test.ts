import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  drafts: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), count: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  account: vi.fn(), session: vi.fn(), add: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: { reelDraft: state.drafts } }));
vi.mock("@/lib/instagram-accounts", () => ({ getWorkspaceInstagramAccount: state.account }));
vi.mock("@/lib/workspace-access", () => ({ getCurrentWorkspaceContext: state.session, canManageWorkspace: (role: string) => role !== "MEMBER" }));
vi.mock("@/lib/queue/client", () => ({ getRedisConnection: () => ({}) }));
vi.mock("bullmq", () => ({ Queue: class { add = state.add; }, Worker: class { on() {} } }));
vi.mock("@/lib/instagram/context", () => ({ createInstagramContext: async () => ({ provider: "META", accessToken: "token", unifiedLogin: false }) }));

import { createReelDraft, MAX_OPEN_DRAFTS, uploadReelVideo } from "../lib/reels/drafts";
import { publishReelDraft } from "../lib/reels/publish";
import { detectVideoType, saveReelVideo, serveReelVideo, sweepOrphanedReelVideos } from "../lib/reels/storage";
import { POST as publishRoute } from "../app/api/reels/publish/route";
import { GET as publicVideo } from "../app/api/media/reels/[token]/route";
import { getAuthorizationUrl } from "../lib/meta/oauth";

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.from("0123456789")]);
const stream = (data: Uint8Array) => new Response(new Uint8Array(data)).body!;
const draft = { id: "d", status: "PUBLISHING", caption: "Hi", graduationStrategy: "MANUAL", publicToken: "a".repeat(64), storedName: null, containerId: null, instagramAccount: { instagramId: "ig" } };
let dir: string;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];

/** Answer Meta requests in order. An Error stands for a lost connection. */
function meta(...answers: (object | Error)[]) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : undefined });
    const answer = answers.shift();
    if (!answer) throw new Error("unexpected request");
    if (answer instanceof Error) throw answer;
    return Response.json(answer, { status: "error" in answer ? 400 : 200 });
  }));
}
const publishes = () => calls.filter((call) => call.url.endsWith("/media_publish")).length;
const saved = () => state.drafts.update.mock.calls.at(-1)?.[0].data;
const failure = () => state.drafts.updateMany.mock.calls.at(-1)?.[0].data;

beforeEach(async () => {
  vi.resetAllMocks();
  dir = await mkdtemp(path.join(os.tmpdir(), "reels-"));
  vi.stubEnv("MEDIA_DIR", dir);
  vi.stubEnv("NEXTAUTH_URL", "https://example.test");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  state.drafts.findFirst.mockResolvedValue(draft);
  state.drafts.updateMany.mockResolvedValue({ count: 1 });
  state.account.mockResolvedValue({ id: "account", provider: "META" });
  state.session.mockResolvedValue({ workspaceId: "w", role: "OWNER" });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("publishing", () => {
  it("creates a trial container, waits for it, then publishes once", async () => {
    meta({ id: "c" }, { status_code: "IN_PROGRESS" }, { status_code: "FINISHED" }, { id: "m" });
    await publishReelDraft("d", 0);
    expect(calls[0].body).toEqual({ media_type: "REELS", video_url: `https://example.test/api/media/reels/${"a".repeat(64)}`, caption: "Hi", trial_params: { graduation_strategy: "MANUAL" } });
    expect(calls.at(-1)?.body).toEqual({ creation_id: "c" });
    expect(saved()).toMatchObject({ status: "PUBLISHED", mediaId: "m", publicToken: null });
  });
  it("does not publish again when the answer to publishing was lost", async () => {
    meta({ id: "c" }, { status_code: "FINISHED" }, new Error("socket closed"), { status_code: "PUBLISHED" });
    await publishReelDraft("d", 0);
    expect(publishes()).toBe(1);
    expect(saved()).toMatchObject({ status: "PUBLISHED" });
  });
  it("finds out on a later run that the reel had already gone out", async () => {
    state.drafts.findFirst.mockResolvedValue({ ...draft, containerId: "c" });
    meta({ status_code: "PUBLISHED" });
    await publishReelDraft("d", 0);
    expect(calls).toHaveLength(1);
    expect(saved()).toMatchObject({ status: "PUBLISHED" });
  });
  it("starts over with a new container after a failed one", async () => {
    state.drafts.findFirst.mockResolvedValue({ ...draft, containerId: "old" });
    meta({ status_code: "ERROR" }, { id: "new" }, { status_code: "FINISHED" }, { id: "m" });
    await publishReelDraft("d", 0);
    expect(calls.at(-1)?.body).toEqual({ creation_id: "new" });
  });
  it("reports a rejected video and closes the public link", async () => {
    meta({ id: "c" }, { status_code: "ERROR", status: "Unsupported format" });
    await publishReelDraft("d", 0);
    expect(publishes()).toBe(0);
    expect(failure()).toMatchObject({ status: "FAILED", publicToken: null });
    expect(failure().errorMessage).toContain("Unsupported format");
  });
  it("explains a missing permission", async () => {
    meta({ error: { code: 10, message: "no permission", type: "OAuthException" } });
    await publishReelDraft("d", 0);
    expect(failure().errorMessage).toContain("content publishing permission");
  });
  it("does nothing for a draft that is not being published", async () => {
    state.drafts.findFirst.mockResolvedValue(null);
    meta();
    await publishReelDraft("d", 0);
    expect(calls).toHaveLength(0);
  });
});

describe("starting to publish", () => {
  const request = (headers = {}) => new Request("https://example.test/api/reels/publish?id=d", { method: "POST", headers });
  it("needs a signed-in admin, never a service key, and the same origin", async () => {
    state.session.mockResolvedValue(null);
    expect((await publishRoute(request({ authorization: `Bearer orp_${"a".repeat(43)}` }))).status).toBe(401);
    state.session.mockResolvedValue({ workspaceId: "w", role: "MEMBER" });
    expect((await publishRoute(request())).status).toBe(403);
    state.session.mockResolvedValue({ workspaceId: "w", role: "OWNER" });
    expect((await publishRoute(request({ origin: "https://evil.test" }))).status).toBe(403);
    expect(state.add).not.toHaveBeenCalled();
  });
  it("queues a claimed draft and refuses one that is not ready", async () => {
    expect((await publishRoute(request())).status).toBe(202);
    expect(state.drafts.updateMany.mock.calls[0][0].where).toMatchObject({ id: "d", workspaceId: "w" });
    expect(state.add).toHaveBeenCalledTimes(1);
    state.drafts.updateMany.mockResolvedValue({ count: 0 });
    expect((await publishRoute(request())).status).toBe(409);
    expect(state.add).toHaveBeenCalledTimes(1);
  });
});

describe("drafts and uploads", () => {
  const input = { caption: "Hi", graduationStrategy: "MANUAL" as const };
  it("bounds open drafts and refuses Zernio accounts", async () => {
    state.drafts.count.mockResolvedValue(MAX_OPEN_DRAFTS);
    await expect(createReelDraft("w", input)).rejects.toMatchObject({ status: 409 });
    state.account.mockResolvedValue({ id: "a", provider: "ZERNIO" });
    await expect(createReelDraft("w", input)).rejects.toMatchObject({ status: 400 });
    expect(state.drafts.create).not.toHaveBeenCalled();
  });
  it("stores one video and never replaces it", async () => {
    state.drafts.findFirst.mockResolvedValue({ status: "AWAITING_VIDEO" });
    expect(await uploadReelVideo("w", "d", stream(mp4))).toMatchObject({ status: "READY", contentType: "video/mp4", size: mp4.length });
    state.drafts.updateMany.mockResolvedValue({ count: 0 });
    await expect(uploadReelVideo("w", "d", stream(mp4))).rejects.toMatchObject({ status: 409 });
    state.drafts.findFirst.mockResolvedValue({ status: "READY" });
    await expect(uploadReelVideo("w", "d", stream(mp4))).rejects.toMatchObject({ status: 409 });
    expect(await readdir(dir)).toHaveLength(1);
  });
  it("tells video types apart and leaves nothing behind for other files", async () => {
    expect(detectVideoType(Buffer.from("0000ftypqt  "))).toBe("video/quicktime");
    await expect(saveReelVideo(stream(Buffer.from("<html>not a video</html>")))).rejects.toThrow("not an MP4");
    expect(await readdir(dir)).toHaveLength(0);
  });
  it("sweeps only old files that no draft uses", async () => {
    const [used, orphan, recent] = ["a", "b", "c"].map((c) => c.repeat(32));
    for (const name of [used, orphan, recent, "notes.txt"]) await writeFile(path.join(dir, name), "x");
    const old = new Date(Date.now() - 3 * 86400000);
    for (const name of [used, orphan, "notes.txt"]) await utimes(path.join(dir, name), old, old);
    state.drafts.findMany.mockResolvedValue([{ storedName: used }]);
    expect(await sweepOrphanedReelVideos()).toBe(1);
    expect((await readdir(dir)).sort()).toEqual([used, recent, "notes.txt"].sort());
  });
});

describe("video links", () => {
  it("serves whole files and byte ranges", async () => {
    const { storedName, contentType } = await saveReelVideo(stream(mp4));
    const get = (range?: string) => serveReelVideo(new Request("https://example.test/v", { headers: range ? { range } : {} }), { storedName, contentType });
    expect(Buffer.from(await (await get()).arrayBuffer())).toEqual(mp4);
    const part = await get("bytes=4-7");
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, `bytes 4-7/${mp4.length}`, "ftyp"]);
    expect(await (await get("bytes=-3")).text()).toBe("789");
    expect((await get("bytes=999-")).status).toBe(416);
  });
  it("answers the public link only for a reel being published", async () => {
    state.drafts.findFirst.mockResolvedValue(null);
    const get = (token: string) => publicVideo(new Request("https://example.test/v"), { params: Promise.resolve({ token }) });
    expect((await get("../../etc/passwd")).status).toBe(404);
    expect(state.drafts.findFirst).not.toHaveBeenCalled();
    expect((await get("b".repeat(64))).status).toBe(404);
    expect(state.drafts.findFirst.mock.calls[0][0].where).toEqual({ publicToken: "b".repeat(64), status: "PUBLISHING" });
  });
});

describe("login permission", () => {
  it("asks for publishing only when it is switched on", () => {
    vi.stubEnv("INSTAGRAM_APP_ID", "1");
    vi.stubEnv("META_LOGIN_CONFIG_ID", "");
    const scope = () => new URL(getAuthorizationUrl("https://example.test/cb", "s")).searchParams.get("scope");
    expect(scope()).not.toContain("content_publish");
    vi.stubEnv("INSTAGRAM_PUBLISHING", "true");
    expect(scope()).toContain("instagram_business_content_publish");
  });
});
