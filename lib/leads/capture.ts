import { prisma } from "@/lib/db/client";
import { sendEmail } from "@/lib/email/send";
import {
  createInstagramContext,
  hasInstagramCredentials,
  resolveRecipientName,
  sendDirectMessage,
} from "@/lib/instagram/provider";

// How long after a campaign's DM a reply with an address still counts as the
// answer to it.
const CAPTURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

// One email, plus one more if the person sends a corrected address. Without a
// cap, anyone could use the DM to have the account mail addresses of their
// choosing.
export const MAX_EMAILS_PER_LEAD = 2;

export const DEFAULT_EMAIL_SUBJECT = "Here's what you asked for";
export const DEFAULT_EMAIL_BODY =
  "Hi!\n\nThanks for your message. Here's what you asked for.";
export const DEFAULT_EMAIL_CONFIRM_MESSAGE =
  "Sent! Check your inbox (and the spam folder, just in case) 📬";

const EMAIL_PATTERN =
  /[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9_%+-])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}/i;

/** The first email address in a message, lowercased, or null. */
export function extractEmail(text: string): string | null {
  const match = text.match(EMAIL_PATTERN)?.[0];
  if (!match || match.length > 254 || match.includes("..")) return null;
  return match.toLowerCase();
}

function personalize(text: string, username: string | null): string {
  return text.replace(/\{username\}/g, username ?? "").trim();
}

/**
 * Treat an inbound DM as the answer to an email-capture campaign.
 *
 * It is one when it contains an address and that person was recently sent a DM
 * by a live campaign with email capture on. The address is saved as a lead,
 * the campaign's email (and file) is sent to it, and a confirmation DM goes
 * back; their message has just opened the messaging window, so that DM is
 * allowed.
 *
 * Returns true when the message was handled here, so the caller skips keyword
 * matching for it. Throws when the email could not be sent, so the job is
 * retried; the lead keeps the failure in the meantime.
 */
export async function captureLeadEmail({
  instagramAccountId,
  accountScope,
  messageId,
  messageText,
  senderId,
  jobId,
}: {
  instagramAccountId: string;
  // Narrows to one connection when the webhook named it.
  accountScope: { instagramAccountId?: string };
  messageId: string;
  messageText: string;
  senderId: string;
  jobId: string;
}): Promise<boolean> {
  const email = extractEmail(messageText);
  if (!email) return false;

  const lastDm = await prisma.dmLog.findFirst({
    where: {
      commenterId: senderId,
      status: "SENT",
      dmSentAt: { gte: new Date(Date.now() - CAPTURE_WINDOW_MS) },
      automation: {
        ...accountScope,
        emailCaptureEnabled: true,
        isActive: true,
        instagramAccount: { instagramId: instagramAccountId },
      },
    },
    orderBy: { dmSentAt: "desc" },
    select: {
      commenterName: true,
      automation: {
        include: {
          instagramAccount: true,
          emailFile: { select: { id: true } },
        },
      },
    },
  });
  if (!lastDm) return false;

  const automation = lastDm.automation;
  const leadKey = {
    automationId_instagramUserId: {
      automationId: automation.id,
      instagramUserId: senderId,
    },
  };
  const existing = await prisma.lead.findUnique({ where: leadKey });

  if (existing) {
    const alreadySent =
      existing.status === "SENT" &&
      (existing.lastMessageId === messageId || existing.email === email);
    // A new message after the cap is ignored; a retry of the message that is
    // still being delivered is not.
    const overCap =
      existing.sendCount >= MAX_EMAILS_PER_LEAD &&
      existing.lastMessageId !== messageId;
    if (alreadySent || overCap) return true;
  }

  let context: Awaited<ReturnType<typeof createInstagramContext>> | null = null;
  if (hasInstagramCredentials(automation.instagramAccount)) {
    try {
      context = await createInstagramContext(
        automation.instagramAccount,
        `${jobId}:${automation.id}`
      );
    } catch {
      context = null;
    }
  }

  const username =
    lastDm.commenterName ??
    existing?.username ??
    (context
      ? await resolveRecipientName({
          context,
          workspaceId: automation.workspaceId,
          recipientId: senderId,
        }).catch(() => null)
      : null);

  const lead = await prisma.lead.upsert({
    where: leadKey,
    create: {
      workspaceId: automation.workspaceId,
      automationId: automation.id,
      instagramAccountId: automation.instagramAccountId,
      instagramUserId: senderId,
      username,
      email,
      lastMessageId: messageId,
    },
    update: {
      email,
      username,
      status: "PENDING",
      lastMessageId: messageId,
      errorMessage: null,
    },
  });

  try {
    const file = automation.emailFile
      ? await prisma.campaignFile.findUnique({
          where: { id: automation.emailFile.id },
        })
      : null;
    await sendEmail({
      to: email,
      subject:
        personalize(automation.emailSubject ?? "", username) ||
        DEFAULT_EMAIL_SUBJECT,
      text:
        personalize(automation.emailBody ?? "", username) || DEFAULT_EMAIL_BODY,
      attachments: file
        ? [
            {
              filename: file.filename,
              content: Buffer.from(file.data),
              contentType: file.contentType,
            },
          ]
        : undefined,
    });
  } catch (error) {
    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        status: "FAILED",
        errorMessage: (error instanceof Error ? error.message : "Unknown error").slice(0, 500),
      },
    });
    throw error;
  }

  await prisma.lead.update({
    where: { id: lead.id },
    data: {
      status: "SENT",
      emailSentAt: new Date(),
      sendCount: { increment: 1 },
      errorMessage: null,
    },
  });

  // Best-effort, like the follow-up: the email is already on its way, and a
  // retry of the job must not send it a second time.
  if (context) {
    try {
      await sendDirectMessage({
        context,
        instagramAccountId: automation.instagramAccount.instagramId,
        userId: senderId,
        message:
          personalize(automation.emailConfirmMessage ?? "", username) ||
          DEFAULT_EMAIL_CONFIRM_MESSAGE,
      });
    } catch (error) {
      console.log(
        "[DM Worker] Failed to send email confirmation DM:",
        error instanceof Error ? error.message : "Unknown error"
      );
    }
  }

  return true;
}
