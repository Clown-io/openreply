import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.hoisted(() => vi.fn());
const createTransport = vi.hoisted(() => vi.fn(() => ({ sendMail })));
vi.mock("nodemailer", () => ({ default: { createTransport } }));

import { isEmailConfigured, sendEmail } from "../lib/email/send";

const email = {
  to: "ana@example.com", subject: "Guide", text: "Attached.",
  attachments: [{ filename: "guide.pdf", content: Buffer.from("pdf"), contentType: "application/pdf" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EMAIL_FROM", "OpenReply <login@example.com>");
  vi.stubEnv("EMAIL_SERVER", "");
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubEnv("LEAD_EMAIL_FROM", "");
});
afterEach(() => vi.unstubAllGlobals());

describe("sendEmail", () => {
  it("refuses to send when no transport is configured", async () => {
    expect(isEmailConfigured()).toBe(false);
    await expect(sendEmail(email)).rejects.toThrow("Email is not configured");
  });
  it("uses the SMTP server when EMAIL_SERVER is set", async () => {
    vi.stubEnv("EMAIL_SERVER", "smtps://user:pass@mail.example.com:465");
    vi.stubEnv("RESEND_API_KEY", "re_ignored");
    vi.stubEnv("LEAD_EMAIL_FROM", "Brand <hello@example.com>");
    await sendEmail(email);
    expect(createTransport).toHaveBeenCalledWith("smtps://user:pass@mail.example.com:465");
    expect(sendMail).toHaveBeenCalledWith({ from: "Brand <hello@example.com>", ...email });
  });
  it("uses Resend otherwise, with the attachment base64 encoded", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await sendEmail(email);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test");
    expect(JSON.parse(init.body as string)).toEqual({
      from: "OpenReply <login@example.com>", to: ["ana@example.com"], subject: "Guide", text: "Attached.",
      attachments: [{ filename: "guide.pdf", content: Buffer.from("pdf").toString("base64"), content_type: "application/pdf" }],
    });
  });
  it("throws when Resend rejects the email", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("domain not verified", { status: 403 })));
    await expect(sendEmail(email)).rejects.toThrow("Resend rejected the email (403): domain not verified");
  });
});
