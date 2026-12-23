import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { buildInitialCampaignLinks } from "@/lib/campaigns/links";
import { generateReportShareSlug } from "@/lib/reports/share";

/**
 * The fields a new campaign accepts. Shared by the dashboard route and the
 * MCP `create_campaign` tool, so both apply the same limits.
 */
export const campaignFieldsSchema = z.object({
  name: z.string().min(1).max(100),
  goal: z.string().min(1).max(120).optional().nullable(),
  instagramAccountId: z
    .string()
    .min(1)
    .optional()
    .nullable()
    .describe("Defaults to the most recently connected Instagram account."),
  postId: z
    .string()
    .min(1)
    .optional()
    .nullable()
    .describe("Instagram media id of the one post that triggers the campaign."),
  postUrl: z.string().url().optional().nullable(),
  pendingNextReel: z
    .boolean()
    .optional()
    .default(false)
    .describe("Attach the campaign to the next reel the account posts."),
  matchAnyPost: z
    .boolean()
    .optional()
    .default(false)
    .describe("Trigger on comments under any post."),
  keywords: z
    .array(z.string().min(1).max(50))
    .max(10)
    .optional()
    .default([])
    .describe("Comment words that trigger the DM. Ignored when matchAnyWord is true."),
  matchAnyWord: z.boolean().optional().default(false),
  dmTriggerEnabled: z
    .boolean()
    .optional()
    .default(false)
    .describe("Also trigger when someone sends a DM that matches the keywords."),
  dmMessage: z.string().min(1).max(1000).describe("The DM sent to the commenter."),
  openingDmEnabled: z.boolean().optional().default(false),
  openingDmMessage: z.string().max(1000).optional().nullable(),
  openingDmButtonLabel: z.string().max(64).optional().nullable(),
  linkButtonLabel: z.string().max(20).optional().nullable(),
  requireFollow: z.boolean().optional().default(false),
  followPromptMessage: z.string().max(1000).optional().nullable(),
  followPromptButtonLabel: z.string().max(20).optional().nullable(),
  followUpEnabled: z.boolean().optional().default(false),
  followUpMessage: z.string().max(1000).optional().nullable(),
  // Minutes to wait before the follow-up. Capped at 24h so it stays inside
  // Instagram's messaging window.
  followUpDelayMinutes: z.number().int().min(0).max(1440).optional().default(0),
  publicReplyEnabled: z.boolean().optional().default(false),
  publicReplyMessage: z.string().max(1000).optional().nullable(),
  publicReplyMessages: z
    .array(z.string().max(1000))
    .max(10)
    .optional()
    .default([])
    .describe("Public comment replies; one is picked for each comment."),
  // Empty string means "no tracked link"; a URL sets one.
  trackedDestinationUrl: z
    .union([z.string().url(), z.literal("")])
    .optional()
    .nullable()
    .describe("Link for the DM's first button."),
  // Optional second tracked link, rendered as a second DM button.
  secondaryDestinationUrl: z
    .union([z.string().url(), z.literal("")])
    .optional()
    .nullable()
    .describe("Link for an optional second DM button."),
  secondaryButtonLabel: z.string().max(20).optional().nullable(),
  emailCaptureEnabled: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "When someone replies to the DM with their email address, save it and email them. The DM should ask for the address."
    ),
  emailSubject: z.string().max(200).optional().nullable(),
  emailBody: z.string().max(5000).optional().nullable(),
  emailConfirmMessage: z
    .string()
    .max(1000)
    .optional()
    .nullable()
    .describe("DM sent back once the email has gone out."),
  isActive: z.boolean().optional().default(true),
  wholeWordMatch: z.boolean().optional().default(true),
});

export const createAutomationSchema = campaignFieldsSchema
  // A campaign must target a specific post, any post, or the next reel.
  .refine(
    (d) => d.matchAnyPost || d.pendingNextReel || Boolean(d.postId),
    { message: "Choose which post(s) trigger the campaign", path: ["postId"] }
  )
  // And it must match either specific words or any word.
  .refine((d) => d.matchAnyWord || d.keywords.length >= 1, {
    message: "Add at least one keyword, or match any word",
    path: ["keywords"],
  })
  // An opening DM needs both a message and a button label.
  .refine(
    (d) =>
      !d.openingDmEnabled ||
      (Boolean(d.openingDmMessage?.trim()) &&
        Boolean(d.openingDmButtonLabel?.trim())),
    { message: "Opening DM needs a message and a button label", path: ["openingDmMessage"] }
  );

type CreateFailure = {
  ok: false;
  status: number;
  error: string;
  issues?: z.ZodError;
};

/**
 * Validate `input` and create a campaign in `workspaceId`. The caller is
 * responsible for deciding that the requester may create campaigns there.
 */
export async function createCampaign(workspaceId: string, input: unknown) {
  const parsed = createAutomationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: "Invalid input",
      issues: parsed.error,
    } satisfies CreateFailure as CreateFailure;
  }

  const requestedInstagramAccountId =
    parsed.data.instagramAccountId && parsed.data.instagramAccountId !== "all"
      ? parsed.data.instagramAccountId
      : null;

  const [workspace, instagramAccount] = await Promise.all([
    prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true },
    }),
    requestedInstagramAccountId
      ? prisma.instagramAccount.findFirst({
          where: { id: requestedInstagramAccountId, workspaceId },
        })
      : prisma.instagramAccount.findFirst({
          where: { workspaceId },
          orderBy: { connectedAt: "desc" },
        }),
  ]);

  if (!workspace) {
    return { ok: false, status: 404, error: "Workspace not found" } as CreateFailure;
  }

  if (!instagramAccount) {
    return {
      ok: false,
      status: 400,
      error: "Connect Instagram before creating campaigns",
    } as CreateFailure;
  }

  const linkCreates = buildInitialCampaignLinks({
    workspaceId,
    primaryUrl: parsed.data.trackedDestinationUrl,
    secondaryUrl: parsed.data.secondaryDestinationUrl,
    secondaryLabel: parsed.data.secondaryButtonLabel,
  });

  const { pendingNextReel, matchAnyPost, matchAnyWord, openingDmEnabled } =
    parsed.data;
  // A post is only stored for the "specific post" trigger.
  const isSpecificPost = !pendingNextReel && !matchAnyPost;
  const publicReplyList = (
    parsed.data.publicReplyMessages.length > 0
      ? parsed.data.publicReplyMessages
      : parsed.data.publicReplyMessage
        ? [parsed.data.publicReplyMessage]
        : []
  )
    .map((m) => m.trim())
    .filter(Boolean);

  const campaign = await prisma.automation.create({
    data: {
      name: parsed.data.name,
      goal: parsed.data.goal,
      // A next-reel campaign has no post yet; the cron binds it once a reel is posted.
      postId: isSpecificPost ? parsed.data.postId : null,
      postUrl: isSpecificPost ? parsed.data.postUrl : null,
      pendingNextReel,
      matchAnyPost,
      keywords: matchAnyWord ? [] : parsed.data.keywords,
      matchAnyWord,
      dmTriggerEnabled: parsed.data.dmTriggerEnabled,
      dmMessage: parsed.data.dmMessage,
      openingDmEnabled,
      openingDmMessage: openingDmEnabled
        ? parsed.data.openingDmMessage || null
        : null,
      openingDmButtonLabel: openingDmEnabled
        ? parsed.data.openingDmButtonLabel || null
        : null,
      linkButtonLabel: parsed.data.linkButtonLabel || null,
      requireFollow: parsed.data.requireFollow,
      followPromptMessage: parsed.data.requireFollow
        ? parsed.data.followPromptMessage || null
        : null,
      followPromptButtonLabel: parsed.data.requireFollow
        ? parsed.data.followPromptButtonLabel || null
        : null,
      followUpEnabled: parsed.data.followUpEnabled,
      followUpMessage: parsed.data.followUpEnabled
        ? parsed.data.followUpMessage || null
        : null,
      followUpDelayMinutes: parsed.data.followUpEnabled
        ? parsed.data.followUpDelayMinutes
        : 0,
      publicReplyEnabled: parsed.data.publicReplyEnabled,
      publicReplyMessages: parsed.data.publicReplyEnabled
        ? publicReplyList
        : [],
      publicReplyMessage: parsed.data.publicReplyEnabled
        ? publicReplyList[0] ?? parsed.data.publicReplyMessage ?? null
        : null,
      emailCaptureEnabled: parsed.data.emailCaptureEnabled,
      emailSubject: parsed.data.emailCaptureEnabled
        ? parsed.data.emailSubject?.trim() || null
        : null,
      emailBody: parsed.data.emailCaptureEnabled
        ? parsed.data.emailBody?.trim() || null
        : null,
      emailConfirmMessage: parsed.data.emailCaptureEnabled
        ? parsed.data.emailConfirmMessage?.trim() || null
        : null,
      isActive: parsed.data.isActive,
      wholeWordMatch: parsed.data.wholeWordMatch,
      workspaceId,
      instagramAccountId: instagramAccount.id,
      reportShareSlug: generateReportShareSlug(),
      ...(linkCreates.length > 0
        ? { trackedLinks: { create: linkCreates } }
        : {}),
    },
    include: {
      trackedLinks: true,
    },
  });

  return { ok: true as const, campaign };
}
