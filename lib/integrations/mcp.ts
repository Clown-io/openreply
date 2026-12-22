import { z } from "zod";
import { campaignFieldsSchema, createCampaign } from "@/lib/campaigns/create";
import { getCampaign, getCampaignStats, listCampaigns } from "./campaigns";
import { requireScope, type ServiceContext, type ServiceScope } from "./auth";
import { ApiError } from "./http";

// A key can never switch a campaign on: `isActive` is not an accepted argument.
const createSchema = campaignFieldsSchema.omit({ isActive: true }).strict();
const idSchema = { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 100 } }, required: ["id"], additionalProperties: false };
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const tools: { name: string; description: string; inputSchema: unknown; scope: ServiceScope; annotations: typeof readOnly }[] = [
  { name: "list_campaigns", scope: "campaigns:read", annotations: readOnly, description: "List up to 100 campaigns in this workspace; use get_campaign for complete settings and destination links.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_campaign", scope: "campaigns:read", annotations: readOnly, description: "Read campaign settings and ordered destination links. Missing links are null, not invented.", inputSchema: idSchema },
  { name: "get_campaign_stats", scope: "campaigns:read", annotations: readOnly, description: "Read aggregate send outcomes and raw link requests, not recipient conversions.", inputSchema: idSchema },
  { name: "create_campaign", scope: "campaigns:write", annotations: { ...readOnly, readOnlyHint: false, idempotentHint: false },
    description: "Create a new comment-to-DM campaign. It is always created paused and sends nothing until a person activates it in the dashboard. Set one post trigger (postId, matchAnyPost or pendingNextReel) and either keywords or matchAnyWord. Calling it twice creates two campaigns.",
    inputSchema: z.toJSONSchema(createSchema, { io: "input" }) },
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
  const input = z.object({ id: z.string().min(1).max(100) }).strict().safeParse(args);
  if (!input.success) throw new ApiError("Campaign id required");
  return name === "get_campaign" ? getCampaign(context, input.data.id) : getCampaignStats(context, input.data.id);
}
