import nodemailer, { type Transporter } from "nodemailer";

export type EmailAttachment = {
  filename: string;
  content: Buffer;
  contentType: string;
};

export type OutgoingEmail = {
  to: string;
  subject: string;
  text: string;
  attachments?: EmailAttachment[];
};

let transporter: Transporter | undefined;

/** True when either mail transport (SMTP or Resend) is configured. */
export function isEmailConfigured(): boolean {
  return Boolean(process.env.EMAIL_SERVER || process.env.RESEND_API_KEY);
}

/**
 * Send an email through the same transport sign-in links use: your SMTP
 * server when EMAIL_SERVER is set, otherwise Resend. Throws when the message
 * is not accepted, so the caller can record the failure and retry.
 */
export async function sendEmail(email: OutgoingEmail): Promise<void> {
  const from = process.env.LEAD_EMAIL_FROM || process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is not set");

  if (process.env.EMAIL_SERVER) {
    transporter ??= nodemailer.createTransport(process.env.EMAIL_SERVER);
    await transporter.sendMail({ from, ...email });
    return;
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error("Email is not configured: set EMAIL_SERVER or RESEND_API_KEY");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email.to],
      subject: email.subject,
      text: email.text,
      attachments: email.attachments?.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.content.toString("base64"),
        content_type: attachment.contentType,
      })),
    }),
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`Resend rejected the email (${response.status}): ${detail}`);
  }
}
