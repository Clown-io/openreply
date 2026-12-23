import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  keys: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  campaigns: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  workspaces: { findUnique: vi.fn() }, accounts: { findFirst: vi.fn() },
  files: { upsert: vi.fn() }, download: vi.fn(), posts: vi.fn(),
  context: vi.fn(), eval: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: { serviceKey: state.keys, automation: state.campaigns, workspace: state.workspaces, instagramAccount: state.accounts, campaignFile: state.files } }));
vi.mock("@/lib/workspace-access", () => ({ getCurrentWorkspaceContext: state.context, canManageWorkspace: (role: string) => ["OWNER", "ADMIN"].includes(role) }));
vi.mock("@/lib/campaigns/fetch-file", async (original) => ({ ...(await original<typeof import("../lib/campaigns/fetch-file")>()), downloadCampaignFile: state.download }));
vi.mock("@/lib/instagram/provider", () => ({ createInstagramContext: async () => ({ provider: "META" }) }));
vi.mock("@/lib/instagram/post-insights", () => ({ getPostsWithInsights: state.posts }));
vi.mock("ioredis", () => ({ default: class { status = "ready"; eval = state.eval; listenerCount() { return 1; } } }));

import { authenticateService, hashServiceToken, newServiceToken } from "../lib/integrations/auth";
import { checkOrigin, readJson } from "../lib/integrations/http";
import { clearPostsCache } from "../lib/integrations/posts";
import { checkDownloadUrl, FileFetchError, isBlockedAddress } from "../lib/campaigns/fetch-file";
import { getCampaign } from "../lib/integrations/campaigns";
import { callTool, listTools } from "../lib/integrations/mcp";
import { GET as listKeys, POST as createKey, DELETE as revokeKey } from "../app/api/integrations/keys/route";
import { POST as mcp } from "../app/api/mcp/route";
import { GET as rest } from "../app/api/v1/campaigns/route";
import { PUT as uploadFile } from "../app/api/v1/campaigns/file/route";

const token = `orp_${"a".repeat(43)}`;
const key = { id: "key", workspaceId: "workspace", scopes: ["campaigns:read"], expiresAt: new Date("2099-01-01"), revokedAt: null };
const context = { workspaceId: "workspace", keyId: "key", scopes: ["campaigns:read"] };
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
const request = (body: unknown, extra = {}) => new Request("https://example.test/api/mcp", { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("REDIS_URL", "redis://localhost:6379");
  vi.stubEnv("NEXTAUTH_URL", "https://example.test");
  state.keys.findUnique.mockResolvedValue(key);
  state.keys.update.mockResolvedValue(key);
  state.keys.create.mockImplementation(async ({ data }) => ({ id: "new", name: data.name, scopes: data.scopes, expiresAt: data.expiresAt }));
  state.keys.findMany.mockResolvedValue([]);
  state.keys.updateMany.mockResolvedValue({ count: 1 });
  state.context.mockResolvedValue({ workspaceId: "workspace", role: "ADMIN" });
  state.eval.mockReset().mockResolvedValue(1);
  state.workspaces.findUnique.mockResolvedValue({ id: "workspace" });
  state.accounts.findFirst.mockResolvedValue({ id: "account" });
  state.campaigns.create.mockImplementation(async ({ data }) => ({ id: "created", createdAt: new Date(0), ...data }));
});

describe("service authentication", () => {
  it("generates random secrets and stores lookups by hash only", async () => {
    const a = newServiceToken();
    expect(a).toMatch(/^orp_[A-Za-z0-9_-]{43}$/);
    expect(newServiceToken()).not.toBe(a);
    expect(hashServiceToken(a)).toMatch(/^[a-f0-9]{64}$/);
    expect(await authenticateService(request({}))).toEqual(context);
    expect(state.keys.findUnique).toHaveBeenCalledWith({ where: { tokenHash: hashServiceToken(token) } });
  });
  it.each(["", "Bearer bad", `Bearer ${token} extra`])("rejects invalid header %s before DB", async authorization => {
    await expect(authenticateService(request({}, { authorization }))).rejects.toMatchObject({ status: 401 });
    expect(state.keys.findUnique).not.toHaveBeenCalled();
  });
  it.each([null, { ...key, revokedAt: new Date() }, { ...key, expiresAt: new Date(0) }])("rejects missing, expired or revoked keys", async value => {
    state.keys.findUnique.mockResolvedValue(value);
    await expect(authenticateService(request({}))).rejects.toMatchObject({ status: 401 });
    expect(state.eval).not.toHaveBeenCalled();
  });
  it("bounds requests and fails closed without Redis", async () => {
    state.eval.mockResolvedValueOnce(121);
    await expect(authenticateService(request({}))).rejects.toMatchObject({ status: 429 });
    state.eval.mockRejectedValueOnce(new Error("redis unavailable"));
    await expect(authenticateService(request({}))).rejects.toMatchObject({ status: 503 });
    vi.stubEnv("REDIS_URL", "");
    await expect(authenticateService(request({}))).rejects.toMatchObject({ status: 503 });
  });
});

describe("key management", () => {
  it.each([30, 60, 90])("creates a %i-day key with safe one-time output", async days => {
    const before = Date.now();
    const response = await createKey(request({ name: "Reader", scopes: ["campaigns:read"], days }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const output = await response.json();
    expect(output.token).toMatch(/^orp_/);
    expect(output.key.tokenHash).toBeUndefined();
    const input = state.keys.create.mock.calls[0][0];
    expect(input.data.tokenHash).toBe(hashServiceToken(output.token));
    expect(input.data.expiresAt.getTime()).toBeGreaterThanOrEqual(before + days * 86400000);
    expect(input.data.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + days * 86400000);
    expect(state.keys.update).not.toHaveBeenCalled();
  });
  it("defaults to 30 days", async () => {
    const before = Date.now();
    expect((await createKey(request({ name: "Reader", scopes: ["campaigns:read"] }))).status).toBe(201);
    expect(state.keys.create.mock.calls[0][0].data.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 30 * 86400000);
  });
  it.each([0, 91, 365, 1.5])("rejects lifetime %s", async days => {
    expect((await createKey(request({ name: "Reader", scopes: ["campaigns:read"], days }))).status).toBe(400);
    expect(state.keys.create).not.toHaveBeenCalled();
  });
  it.each([null, { workspaceId: "workspace", role: "MEMBER" }])("requires admin access for all management routes", async value => {
    state.context.mockResolvedValue(value);
    expect((await listKeys()).status).toBe(403);
    expect((await createKey(request({}))).status).toBe(403);
    expect((await revokeKey(new Request("https://example.test/api/integrations/keys?id=key"))).status).toBe(403);
  });
  it("creates a write key only when the write scope is requested", async () => {
    expect((await createKey(request({ name: "Writer", scopes: ["campaigns:read", "campaigns:write"] }))).status).toBe(201);
    expect(state.keys.create.mock.calls[0][0].data.scopes).toEqual(["campaigns:read", "campaigns:write"]);
  });
  it("rejects unknown scopes and foreign Origins", async () => {
    expect((await createKey(request({ name: "Reader", scopes: ["drafts:write"] }))).status).toBe(400);
    expect((await createKey(request({}, { origin: "https://evil.test" }))).status).toBe(403);
    expect(state.keys.create).not.toHaveBeenCalled();
  });
  it("lists safe workspace metadata and revokes only workspace keys", async () => {
    expect((await listKeys()).status).toBe(200);
    const selected = state.keys.findMany.mock.calls[0][0];
    expect(selected.where).toEqual({ workspaceId: "workspace" });
    expect(selected.select.tokenHash).toBeUndefined();
    expect((await revokeKey(new Request("https://example.test/api/integrations/keys?id=key"))).status).toBe(200);
    expect(state.keys.updateMany.mock.calls[0][0].where).toEqual({ id: "key", workspaceId: "workspace", revokedAt: null });
    state.keys.updateMany.mockResolvedValue({ count: 0 });
    expect((await revokeKey(new Request("https://example.test/api/integrations/keys?id=foreign"))).status).toBe(404);
  });
});

describe("read-only MCP and REST", () => {
  it("advertises only scoped read-only tools", async () => {
    expect(listTools({ ...context, scopes: [] })).toEqual([]);
    expect(listTools(context).map(tool => tool.name)).toEqual(["list_campaigns", "get_campaign", "get_campaign_stats"]);
    expect(listTools(context).every(tool => tool.annotations.readOnlyHint)).toBe(true);
    await expect(callTool(context, "create_draft", {})).rejects.toMatchObject({ status: 404 });
    await expect(callTool({ ...context, scopes: [] }, "get_campaign", { id: "test" })).rejects.toMatchObject({ status: 403 });
  });
  it("negotiates MCP, handles notifications and rejects unsupported methods", async () => {
    const response = await mcp(request({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } }));
    expect((await response.json()).result.protocolVersion).toBe("2025-11-25");
    expect((await mcp(request({ jsonrpc: "2.0", method: "notifications/initialized" }))).status).toBe(202);
    expect((await (await mcp(request({ jsonrpc: "2.0", id: 2, method: "unknown" }))).json()).error.code).toBe(-32601);
    expect((await mcp(request({ jsonrpc: "2.0", id: 3, method: "ping" }, { "mcp-protocol-version": "invalid" }))).status).toBe(400);
    expect((await mcp(request({}, { accept: "application/json" }))).status).toBe(406);
  });
  it("keeps REST and MCP details identical and non-cached", async () => {
    state.campaigns.findFirst.mockResolvedValue({ id: "campaign", trackedLinks: [{ destinationUrl: "https://example.test/primary", label: "Primary", position: 0 }] });
    const restResponse = await rest(new Request("https://example.test/api/v1/campaigns?id=campaign", { headers }));
    const expected = (await restResponse.json()).data;
    const mcpResponse = await mcp(request({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_campaign", arguments: { id: "campaign" } } }));
    expect(JSON.parse((await mcpResponse.json()).result.content[0].text)).toEqual(expected);
    expect(restResponse.headers.get("cache-control")).toBe("no-store");
    expect(mcpResponse.headers.get("cache-control")).toBe("no-store");
    const selection = state.campaigns.findFirst.mock.calls[0][0];
    expect(selection.where).toEqual({ id: "campaign", workspaceId: "workspace" });
    expect(selection.select.trackedLinks.where).toEqual({ workspaceId: "workspace" });
    expect(selection.select.reportShareSlug).toBeUndefined();
    expect(selection.select.instagramAccount).toBeUndefined();
  });
  it("does not leak foreign campaigns or invent missing links", async () => {
    state.campaigns.findFirst.mockResolvedValue(null);
    await expect(getCampaign(context, "foreign")).rejects.toMatchObject({ status: 404 });
    state.campaigns.findFirst.mockResolvedValue({ id: "empty", trackedLinks: [] });
    expect(await getCampaign(context, "empty")).toMatchObject({ trackedDestinationUrl: null, secondaryDestinationUrl: null, trackedLinks: [] });
  });
});

describe("request boundaries", () => {
  it("enforces Origin while permitting non-browser clients", () => {
    expect(() => checkOrigin(request({}))).not.toThrow();
    expect(() => checkOrigin(request({}, { origin: "https://evil.test" }))).toThrow("Origin not allowed");
  });
  it("bounds chunked JSON independent of Content-Length", async () => {
    await expect(readJson(request({ padding: "x".repeat(65536) }))).rejects.toMatchObject({ status: 413 });
    await expect(readJson(request({}, { "content-type": "text/plain" }))).rejects.toMatchObject({ status: 415 });
    await expect(readJson(new Request("https://example.test", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }))).rejects.toMatchObject({ status: 400 });
  });
});

describe("create_campaign", () => {
  const writer = { ...context, scopes: ["campaigns:read", "campaigns:write"] };
  const campaign = { name: "Guide", dmMessage: "Here it is", matchAnyPost: true, keywords: ["LINK"], trackedDestinationUrl: "https://example.test/guide" };
  it("is hidden from and refused to read-only keys", async () => {
    expect(listTools(context).map(tool => tool.name)).not.toContain("create_campaign");
    await expect(callTool(context, "create_campaign", campaign)).rejects.toMatchObject({ status: 403 });
    expect(state.campaigns.create).not.toHaveBeenCalled();
  });
  it("is advertised to write keys as a non-read-only tool", () => {
    const tool = listTools(writer).find(tool => tool.name === "create_campaign");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(tool?.inputSchema).toMatchObject({ required: ["name", "dmMessage"], additionalProperties: false });
    expect(JSON.stringify(tool?.inputSchema)).not.toContain("isActive");
    expect(listTools({ ...context, scopes: ["campaigns:write"] }).map(tool => tool.name)).toEqual(["create_campaign", "attach_campaign_file"]);
  });
  it("creates a paused campaign in the key's own workspace", async () => {
    const result = await callTool(writer, "create_campaign", campaign);
    expect(result).toMatchObject({ id: "created", name: "Guide", isActive: false, instagramAccountId: "account" });
    const { data } = state.campaigns.create.mock.calls[0][0];
    expect(data).toMatchObject({ workspaceId: "workspace", instagramAccountId: "account", isActive: false, keywords: ["LINK"], matchAnyPost: true, postId: null });
    expect(data.trackedLinks.create).toMatchObject([{ workspaceId: "workspace", destinationUrl: "https://example.test/guide", position: 0 }]);
    expect(state.accounts.findFirst.mock.calls[0][0].where).toEqual({ workspaceId: "workspace" });
  });
  it("never lets the caller activate a campaign or pick another workspace", async () => {
    for (const extra of [{ isActive: true }, { workspaceId: "other" }]) {
      await expect(callTool(writer, "create_campaign", { ...campaign, ...extra })).rejects.toMatchObject({ status: 400 });
    }
    expect(state.campaigns.create).not.toHaveBeenCalled();
  });
  it("explains invalid input and rejects accounts outside the workspace", async () => {
    await expect(callTool(writer, "create_campaign", { name: "Guide", dmMessage: "Hi" })).rejects.toThrow(/postId: Choose which post.*keywords: Add at least one keyword/);
    state.accounts.findFirst.mockResolvedValue(null);
    await expect(callTool(writer, "create_campaign", { ...campaign, instagramAccountId: "foreign" })).rejects.toThrow("Connect Instagram before creating campaigns");
    expect(state.accounts.findFirst.mock.calls[0][0].where).toEqual({ id: "foreign", workspaceId: "workspace" });
    expect(state.campaigns.create).not.toHaveBeenCalled();
  });
  it("returns the result through the MCP endpoint and describes write access", async () => {
    state.keys.findUnique.mockResolvedValue({ ...key, scopes: writer.scopes });
    const created = await (await mcp(request({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "create_campaign", arguments: campaign } }))).json();
    expect(JSON.parse(created.result.content[0].text)).toMatchObject({ id: "created", isActive: false });
    const init = await (await mcp(request({ jsonrpc: "2.0", id: 6, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } }))).json();
    expect(init.result.instructions).toContain("create_campaign adds a paused campaign");
  });
});

describe("attach_campaign_file", () => {
  const writer = { ...context, scopes: ["campaigns:read", "campaigns:write"] };
  const args = { id: "campaign", url: "https://files.example.test/guide.pdf", filename: "guide.pdf" };
  beforeEach(() => {
    state.campaigns.findFirst.mockResolvedValue({ id: "campaign", isActive: false });
    state.download.mockResolvedValue(new Uint8Array([1, 2, 3]));
    state.files.upsert.mockImplementation(async ({ create }) => ({ filename: create.filename, size: create.size, contentType: create.contentType }));
  });
  it("is refused to read-only keys before anything is fetched", async () => {
    await expect(callTool(context, "attach_campaign_file", args)).rejects.toMatchObject({ status: 403 });
    expect(state.download).not.toHaveBeenCalled();
  });
  it("downloads the link and stores it on a paused campaign of the key's workspace", async () => {
    expect(await callTool(writer, "attach_campaign_file", args)).toEqual({ campaignId: "campaign", filename: "guide.pdf", size: 3, contentType: "application/pdf" });
    expect(state.campaigns.findFirst.mock.calls[0][0].where).toEqual({ id: "campaign", workspaceId: "workspace" });
    expect(state.download).toHaveBeenCalledWith("https://files.example.test/guide.pdf");
    const { where, create } = state.files.upsert.mock.calls[0][0];
    expect(where).toEqual({ automationId: "campaign" });
    expect(create).toMatchObject({ workspaceId: "workspace", automationId: "campaign", filename: "guide.pdf", size: 3 });
    expect([...create.data]).toEqual([1, 2, 3]);
  });
  it("refuses foreign and active campaigns without fetching", async () => {
    state.campaigns.findFirst.mockResolvedValueOnce(null);
    await expect(callTool(writer, "attach_campaign_file", args)).rejects.toMatchObject({ status: 404 });
    state.campaigns.findFirst.mockResolvedValueOnce({ id: "campaign", isActive: true });
    await expect(callTool(writer, "attach_campaign_file", args)).rejects.toMatchObject({ status: 409 });
    expect(state.download).not.toHaveBeenCalled();
    expect(state.files.upsert).not.toHaveBeenCalled();
  });
  it("reports download problems and disallowed file types", async () => {
    state.download.mockRejectedValueOnce(new FileFetchError("The file is larger than 4 MB"));
    await expect(callTool(writer, "attach_campaign_file", args)).rejects.toThrow("The file is larger than 4 MB");
    await expect(callTool(writer, "attach_campaign_file", { ...args, filename: "setup.exe" })).rejects.toThrow("This file type is not allowed");
    await expect(callTool(writer, "attach_campaign_file", { id: "campaign" })).rejects.toMatchObject({ status: 400 });
    expect(state.files.upsert).not.toHaveBeenCalled();
  });
});

describe("file download guard", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:7f00:1", "not-an-ip"])("blocks %s", address => {
    expect(isBlockedAddress(address)).toBe(true);
  });
  it.each(["8.8.8.8", "93.184.216.34", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", address => {
    expect(isBlockedAddress(address)).toBe(false);
  });
  it.each(["http://example.com/a.pdf", "ftp://example.com/a.pdf", "file:///etc/passwd", "https://user:pass@example.com/a.pdf", "https://example.com:8443/a.pdf", "https://127.0.0.1/a.pdf", "https://[::1]/a.pdf", "https://169.254.169.254/latest", "not a url"])("rejects the link %s", link => {
    expect(() => checkDownloadUrl(link)).toThrow(FileFetchError);
  });
  it("accepts a public https link and vets redirect targets against the same rules", () => {
    expect(checkDownloadUrl("https://example.com/files/guide.pdf").hostname).toBe("example.com");
    const base = new URL("https://example.com/files/guide.pdf");
    expect(checkDownloadUrl("/cdn/guide.pdf", base).href).toBe("https://example.com/cdn/guide.pdf");
    expect(() => checkDownloadUrl("http://example.com/guide.pdf", base)).toThrow(FileFetchError);
    expect(() => checkDownloadUrl("https://10.0.0.8/guide.pdf", base)).toThrow(FileFetchError);
  });
});

describe("list_posts", () => {
  const reader = { ...context, scopes: ["campaigns:read", "insights:read"] };
  const post = (id: string) => ({ id, caption: id, permalink: null, thumbnailUrl: "https://cdn.example.test/signed", mediaType: "REELS", timestamp: "2026-12-01T00:00:00Z",
    views: 100, reach: 80, likes: 5, comments: 2, saved: null, shares: 1, avgWatchSeconds: 8.4, totalWatchSeconds: 840, skipRatePercent: 42.4 });
  beforeEach(() => {
    clearPostsCache();
    state.accounts.findFirst.mockResolvedValue({ id: "account", username: "brand" });
    state.posts.mockResolvedValue({ insightsAvailable: true, posts: ["a", "b", "c"].map(post) });
  });
  it("is hidden from and refused to keys without the insights scope", async () => {
    expect(listTools(context).map(tool => tool.name)).not.toContain("list_posts");
    expect(listTools(reader).map(tool => tool.name)).toContain("list_posts");
    await expect(callTool(context, "list_posts", {})).rejects.toMatchObject({ status: 403 });
    expect(state.posts).not.toHaveBeenCalled();
  });
  it("returns recent posts with watch time for the key's own workspace", async () => {
    const result = await callTool(reader, "list_posts", { limit: 2 }) as { account: unknown; insightsAvailable: boolean; posts: Record<string, unknown>[] };
    expect(result.account).toEqual({ id: "account", username: "brand" });
    expect(result.insightsAvailable).toBe(true);
    expect(result.posts.map(p => p.id)).toEqual(["a", "b"]);
    expect(result.posts[0]).toMatchObject({ views: 100, saved: null, avgWatchSeconds: 8.4, totalWatchSeconds: 840, skipRatePercent: 42.4 });
    expect(JSON.stringify(result)).not.toContain("signed");
    expect(state.accounts.findFirst.mock.calls[0][0].where).toEqual({ workspaceId: "workspace" });
  });
  it("only looks up a named account inside the workspace", async () => {
    state.accounts.findFirst.mockResolvedValue(null);
    await expect(callTool(reader, "list_posts", { instagramAccountId: "foreign" })).rejects.toMatchObject({ status: 404 });
    expect(state.accounts.findFirst.mock.calls[0][0].where).toEqual({ id: "foreign", workspaceId: "workspace" });
    expect(state.posts).not.toHaveBeenCalled();
  });
  it("reuses a listing instead of asking Instagram again, and bounds the limit", async () => {
    await callTool(reader, "list_posts", {});
    await callTool(reader, "list_posts", { limit: 1 });
    expect(state.posts).toHaveBeenCalledTimes(1);
    expect(state.posts.mock.calls[0][1]).toBe(25);
    await expect(callTool(reader, "list_posts", { limit: 26 })).rejects.toMatchObject({ status: 400 });
  });
  it("reports an Instagram failure without leaking its detail", async () => {
    state.posts.mockRejectedValue(new Error("token abc123 expired"));
    await expect(callTool(reader, "list_posts", {})).rejects.toThrow("Instagram posts could not be loaded");
  });
});

describe("REST file upload", () => {
  const upload = (name: string, bytes: number, extra: Record<string, string> = {}, id = "campaign") => {
    const body = new FormData();
    body.append("file", new File([new Uint8Array(bytes).fill(7)], name));
    return new Request(`https://example.test/api/v1/campaigns/file?id=${id}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, ...extra }, body });
  };
  beforeEach(() => {
    state.keys.findUnique.mockResolvedValue({ ...key, scopes: ["campaigns:read", "campaigns:write"] });
    state.campaigns.findFirst.mockResolvedValue({ id: "campaign", isActive: false });
    state.files.upsert.mockImplementation(async ({ create }) => ({ filename: create.filename, size: create.size, contentType: create.contentType }));
  });
  it("stores a file sent from disk on a paused campaign of the key's workspace", async () => {
    const response = await uploadFile(upload("My Guide.pdf", 4));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data).toEqual({ campaignId: "campaign", filename: "My Guide.pdf", size: 4, contentType: "application/pdf" });
    expect(state.campaigns.findFirst.mock.calls[0][0].where).toEqual({ id: "campaign", workspaceId: "workspace" });
    const { create } = state.files.upsert.mock.calls[0][0];
    expect(create).toMatchObject({ workspaceId: "workspace", automationId: "campaign" });
    expect([...create.data]).toEqual([7, 7, 7, 7]);
  });
  it("requires a key, and the write scope", async () => {
    const anonymous = new Request("https://example.test/api/v1/campaigns/file?id=campaign", { method: "PUT", body: new FormData() });
    expect((await uploadFile(anonymous)).status).toBe(401);
    state.keys.findUnique.mockResolvedValue(key);
    expect((await uploadFile(upload("guide.pdf", 4))).status).toBe(403);
    expect(state.files.upsert).not.toHaveBeenCalled();
  });
  it("refuses foreign and active campaigns, bad types, oversized files and foreign Origins", async () => {
    state.campaigns.findFirst.mockResolvedValueOnce(null);
    expect((await uploadFile(upload("guide.pdf", 4, {}, "foreign"))).status).toBe(404);
    state.campaigns.findFirst.mockResolvedValueOnce({ id: "campaign", isActive: true });
    expect((await uploadFile(upload("guide.pdf", 4))).status).toBe(409);
    expect((await uploadFile(upload("setup.exe", 4))).status).toBe(400);
    expect((await uploadFile(upload("guide.pdf", 4 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await uploadFile(upload("guide.pdf", 4, { origin: "https://evil.test" }))).status).toBe(403);
    const json = new Request("https://example.test/api/v1/campaigns/file?id=campaign", { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
    expect((await uploadFile(json)).status).toBe(415);
    expect(state.files.upsert).not.toHaveBeenCalled();
  });
});
