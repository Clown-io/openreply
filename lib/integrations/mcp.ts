import { z } from "zod";
import { campaignFieldsSchema, createCampaign } from "@/lib/campaigns/create";
import { downloadCampaignFile, FileFetchError } from "@/lib/campaigns/fetch-file";
import { CAMPAIGN_FILE_PROBLEMS, storeCampaignFile } from "@/lib/campaigns/store-file";
import { prisma } from "@/lib/db/client";
import { getCampaign, getCampaignStats, listCampaigns } from "./campaigns";
import { listPosts, MAX_LISTED_POSTS } from "./posts";
import { requireScope, type ServiceContext, type ServiceScope } from "./auth";
import { ApiError } from "./http";

// A key can never switch a campaign on: `isActive` is not an accepted argument.
const createSchema = campaignFieldsSchema.omit({ isActive: true }).strict();
const attachSchema = z.object({
  id: z.string().min(1).max(100).describe("The campaign id."),
  url: z.string().min(1).max(2000).describe("Direct https download link to the file. A share page (e.g. a Google Drive preview link) will not work."),
  filename: z.string().min(1).max(120).describe("Name the recipient sees, with its extension, e.g. guide.pdf."),
}).strict();
const postsSchema = z.object({
  instagramAccountId: z.string().min(1).max(100).optional().describe("Defaults to the most recently connected Instagram account."),
  limit: z.number().int().min(1).max(MAX_LISTED_POSTS).optional().default(10),
}).strict();
const idSchema = { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 100 } }, required: ["id"], additionalProperties: false };
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const tools: { name: string; description: string; inputSchema: unknown; scope: ServiceScope; annotations: typeof readOnly }[] = [
  { name: "list_campaigns", scope: "campaigns:read", annotations: readOnly, description: "List up to 100 campaigns in this workspace; use get_campaign for complete settings and destination links.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_campaign", scope: "campaigns:read", annotations: readOnly, description: "Read campaign settings and ordered destination links. Missing links are null, not invented.", inputSchema: idSchema },
  { name: "get_campaign_stats", scope: "campaigns:read", annotations: readOnly, description: "Read aggregate send outcomes and raw link requests, not recipient conversions.", inputSchema: idSchema },
  { name: "list_posts", scope: "insights:read", annotations: { ...readOnly, openWorldHint: true },
    description: "List the account's most recent Instagram posts and reels, newest first, with views, reach, likes, comments, saves, shares and, for reels, average and total watch time in seconds and skip rate. Use a post's id as postId in create_campaign.",
    inputSchema: z.toJSONSchema(postsSchema, { io: "input" }) },
  { name: "create_campaign", scope: "campaigns:write", annotations: { ...readOnly, readOnlyHint: false, idempotentHint: false },
    description: "Create a new comment-to-DM campaign. It is always created paused and sends nothing until a person activates it in the dashboard. Set one post trigger (postId, matchAnyPost or pendingNextReel) and either keywords or matchAnyWord. Calling it twice creates two campaigns.",
    inputSchema: z.toJSONSchema(createSchema, { io: "input" }) },
  { name: "attach_campaign_file", scope: "campaigns:write", annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: "Attach the file that an email-capture campaign emails to people who reply with their address. The server downloads it from a public https link (max 4 MB; PDF, EPUB, Office documents, TXT, CSV, images, MP3 or ZIP) and replaces any file already attached. Works only while the campaign is paused.",
    inputSchema: z.toJSONSchema(attachSchema, { io: "input" }) },
];

export function listTools(context: ServiceContext) {
  return tools.filter(tool => context.scopes.includes(tool.scope)).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
}

export async function callTool(context: ServiceContext, name: string, args: unknown) {
  const tool = tools.find(tool => tool.name === name);
  if (!tool) {
    if (!context.scopes.length) throw new ApiError("Missing scope: campaigns:read", 403);
    throw new ApiError("Unknown tool", 404);
  }
  requireScope(context, tool.scope);
  if (name === "list_campaigns") {
    if (!z.object({}).strict().safeParse(args).success) throw new ApiError("Invalid tool arguments");
    return listCampaigns(context);
  }
  if (name === "list_posts") {
    const input = postsSchema.safeParse(args);
    if (!input.success) throw new ApiError("Invalid tool arguments");
    return listPosts(context, input.data);
  }
  if (name === "create_campaign") {
    const input = createSchema.safeParse(args);
    const result = input.success ? await createCampaign(context.workspaceId, { ...input.data, isActive: false }) : { ok: false as const, status: 400, error: "Invalid input", issues: input.error };
    if (!result.ok) {
      const issues = result.issues?.issues.map(issue => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join("; ");
      throw new ApiError(issues ? `Invalid campaign: ${issues}` : result.error, result.status);
    }
    const { id, name: campaignName, isActive, instagramAccountId, createdAt } = result.campaign;
    return { id, name: campaignName, isActive, instagramAccountId, createdAt, note: "Created paused. Activate it in the OpenReply dashboard to start sending." };
  }
  if (name === "attach_campaign_file") {
    const input = attachSchema.safeParse(args);
    if (!input.success) throw new ApiError("id, url and filename are required");
    const campaign = await prisma.automation.findFirst({ where: { id: input.data.id, workspaceId: context.workspaceId }, select: { id: true, isActive: true } });
    if (!campaign) throw new ApiError("Campaign not found", 404);
    // A key cannot change what a live campaign sends, only prepare a paused one.
    if (campaign.isActive) throw new ApiError("The campaign is active. Pause it in the dashboard before changing its file.", 409);
    let data: Uint8Array;
    try { data = await downloadCampaignFile(input.data.url); }
    catch (error) { throw new ApiError(error instanceof FileFetchError ? error.message : "The file could not be downloaded from that link"); }
    const stored = await storeCampaignFile({ workspaceId: context.workspaceId, automationId: campaign.id, filename: input.data.filename, data });
    if (!stored.ok) throw new ApiError(CAMPAIGN_FILE_PROBLEMS[stored.problem]);
    return { campaignId: campaign.id, filename: stored.file.filename, size: stored.file.size, contentType: stored.file.contentType };
  }
  const input = z.object({ id: z.string().min(1).max(100) }).strict().safeParse(args);
  if (!input.success) throw new ApiError("Campaign id required");
  return name === "get_campaign" ? getCampaign(context, input.data.id) : getCampaignStats(context, input.data.id);
}
