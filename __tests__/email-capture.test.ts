import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dmLog: { findFirst: vi.fn() },
  lead: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  campaignFile: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  automation: { findFirst: vi.fn() },
  sendEmail: vi.fn(),
  sendDirectMessage: vi.fn(),
  resolveRecipientName: vi.fn(),
  context: vi.fn(),
  sendMail: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({
  prisma: { dmLog: state.dmLog, lead: state.lead, campaignFile: state.campaignFile, automation: state.automation },
}));
vi.mock("@/lib/instagram/provider", () => ({
  createInstagramContext: async () => ({ provider: "META" }),
  hasInstagramCredentials: () => true,
  resolveRecipientName: state.resolveRecipientName,
  sendDirectMessage: state.sendDirectMessage,
}));
vi.mock("@/lib/email/send", () => ({ sendEmail: state.sendEmail }));
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: async () => "workspace" }));
vi.mock("@/lib/workspace-access", () => ({
  getCurrentWorkspaceContext: state.context,
  canManageWorkspace: (role: string) => ["OWNER", "ADMIN"].includes(role),
}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: state.sendMail }) } }));

import { NextRequest } from "next/server";
import { captureLeadEmail, extractEmail, MAX_EMAILS_PER_LEAD } from "../lib/leads/capture";
import { checkCampaignFile, cleanCampaignFilename, MAX_CAMPAIGN_FILE_BYTES } from "../lib/campaigns/files";
import { DELETE as deleteFile, PUT as putFile } from "../app/api/automations/file/route";

const automation = {
  id: "campaign", workspaceId: "workspace", instagramAccountId: "account",
  emailSubject: "Your guide, {username}", emailBody: "Attached.", emailConfirmMessage: null,
  instagramAccount: { id: "account", instagramId: "ig_account" },
  emailFile: { id: "file" },
};
const message = {
  instagramAccountId: "ig_account", accountScope: { instagramAccountId: "account" },
  messageId: "mid_1", messageText: "sure, it's Ana@Example.com thanks", senderId: "user", jobId: "job",
};

beforeEach(() => {
  vi.clearAllMocks();
  state.dmLog.findFirst.mockResolvedValue({ commenterName: "ana", automation });
  state.lead.findUnique.mockResolvedValue(null);
  state.lead.upsert.mockImplementation(async ({ create }) => ({ id: "lead", ...create }));
  state.lead.update.mockResolvedValue({});
  state.campaignFile.findUnique.mockResolvedValue({ filename: "guide.pdf", contentType: "application/pdf", data: new Uint8Array([1, 2, 3]) });
  state.sendEmail.mockResolvedValue(undefined);
  state.sendDirectMessage.mockResolvedValue(undefined);
  state.context.mockResolvedValue({ workspaceId: "workspace", role: "ADMIN" });
  state.automation.findFirst.mockResolvedValue({ id: "campaign" });
});

describe("extractEmail", () => {
  it.each([
    ["ana@example.com", "ana@example.com"],
    ["My email is Ana.Silva+ig@Mail.Example.co.uk!", "ana.silva+ig@mail.example.co.uk"],
    ["send to <bob_1@example.io>, thanks", "bob_1@example.io"],
  ])("finds the address in %s", (text, expected) => {
    expect(extractEmail(text)).toBe(expected);
  });
  it.each(["LINK", "follow me @anasilva", "a@b", "ana@example", "ana..silva@example.com", `${"a".repeat(64)}@${"b".repeat(190)}.com`])(
    "finds none in %s",
    (text) => expect(extractEmail(text)).toBeNull()
  );
});

describe("captureLeadEmail", () => {
  it("leaves messages without an address to keyword matching", async () => {
    expect(await captureLeadEmail({ ...message, messageText: "LINK" })).toBe(false);
    expect(state.dmLog.findFirst).not.toHaveBeenCalled();
  });
  it("ignores an address from someone no capture campaign has messaged", async () => {
    state.dmLog.findFirst.mockResolvedValue(null);
    expect(await captureLeadEmail(message)).toBe(false);
    const { where } = state.dmLog.findFirst.mock.calls[0][0];
    expect(where).toMatchObject({ commenterId: "user", status: "SENT" });
    expect(where.automation).toEqual({ instagramAccountId: "account", emailCaptureEnabled: true, isActive: true, instagramAccount: { instagramId: "ig_account" } });
    expect(state.sendEmail).not.toHaveBeenCalled();
  });
  it("saves the lead, emails the file and confirms by DM", async () => {
    expect(await captureLeadEmail(message)).toBe(true);
    expect(state.lead.upsert.mock.calls[0][0].create).toMatchObject({ workspaceId: "workspace", automationId: "campaign", instagramUserId: "user", username: "ana", email: "ana@example.com", lastMessageId: "mid_1" });
    const email = state.sendEmail.mock.calls[0][0];
    expect(email).toMatchObject({ to: "ana@example.com", subject: "Your guide, ana", text: "Attached." });
    expect(email.attachments).toMatchObject([{ filename: "guide.pdf", contentType: "application/pdf" }]);
    expect([...email.attachments[0].content]).toEqual([1, 2, 3]);
    expect(state.lead.update.mock.calls[0][0].data).toMatchObject({ status: "SENT", sendCount: { increment: 1 } });
    expect(state.sendDirectMessage.mock.calls[0][0]).toMatchObject({ instagramAccountId: "ig_account", userId: "user" });
    expect(state.sendDirectMessage.mock.calls[0][0].message).toContain("Check your inbox");
  });
  it("sends text only when the campaign has no file", async () => {
    state.dmLog.findFirst.mockResolvedValue({ commenterName: "ana", automation: { ...automation, emailFile: null, emailSubject: null, emailBody: " " } });
    await captureLeadEmail(message);
    const email = state.sendEmail.mock.calls[0][0];
    expect(email.attachments).toBeUndefined();
    expect(email.subject).toBe("Here's what you asked for");
    expect(email.text).toContain("Thanks for your message");
  });
  it("records a failed email and rethrows so the job retries, without a DM", async () => {
    state.sendEmail.mockRejectedValue(new Error("SMTP down"));
    await expect(captureLeadEmail(message)).rejects.toThrow("SMTP down");
    expect(state.lead.update.mock.calls[0][0].data).toEqual({ status: "FAILED", errorMessage: "SMTP down" });
    expect(state.sendDirectMessage).not.toHaveBeenCalled();
  });
  it("retries the message whose email failed", async () => {
    state.lead.findUnique.mockResolvedValue({ status: "FAILED", email: "ana@example.com", lastMessageId: "mid_1", sendCount: 0, username: "ana" });
    expect(await captureLeadEmail(message)).toBe(true);
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["a retry of the same message", { lastMessageId: "mid_1", email: "ana@example.com" }],
    ["the same address sent again", { lastMessageId: "mid_0", email: "ana@example.com" }],
  ])("does not email twice for %s", async (_name, lead) => {
    state.lead.findUnique.mockResolvedValue({ status: "SENT", sendCount: 1, username: "ana", ...lead });
    expect(await captureLeadEmail(message)).toBe(true);
    expect(state.sendEmail).not.toHaveBeenCalled();
    expect(state.sendDirectMessage).not.toHaveBeenCalled();
  });
  it("emails one corrected address, then stops", async () => {
    state.lead.findUnique.mockResolvedValue({ status: "SENT", sendCount: 1, email: "anna@example.com", lastMessageId: "mid_0", username: "ana" });
    expect(await captureLeadEmail(message)).toBe(true);
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
    expect(state.lead.upsert.mock.calls[0][0].update).toMatchObject({ email: "ana@example.com", status: "PENDING" });

    state.sendEmail.mockClear();
    state.lead.findUnique.mockResolvedValue({ status: "SENT", sendCount: MAX_EMAILS_PER_LEAD, email: "anna@example.com", lastMessageId: "mid_0", username: "ana" });
    expect(await captureLeadEmail(message)).toBe(true);
    expect(state.sendEmail).not.toHaveBeenCalled();
  });
  it("still counts the email as sent when the confirmation DM fails", async () => {
    state.sendDirectMessage.mockRejectedValue(new Error("window closed"));
    expect(await captureLeadEmail(message)).toBe(true);
    expect(state.lead.update.mock.calls[0][0].data.status).toBe("SENT");
  });
});

describe("campaign file rules", () => {
  it("takes the content type from the extension and enforces the limits", () => {
    expect(checkCampaignFile("Guide.PDF", 1000)).toEqual({ ok: true, contentType: "application/pdf" });
    expect(checkCampaignFile("guide.pdf", 0)).toEqual({ ok: false, problem: "empty" });
    expect(checkCampaignFile("guide.pdf", MAX_CAMPAIGN_FILE_BYTES + 1)).toEqual({ ok: false, problem: "too-large" });
    for (const name of ["setup.exe", "page.html", "script.js", "guide.pdf.sh", "noextension"]) {
      expect(checkCampaignFile(name, 10), name).toEqual({ ok: false, problem: "type" });
    }
  });
  it("cleans filenames", () => {
    expect(cleanCampaignFilename("../../etc/My \"Guide\".pdf")).toBe("My Guide.pdf");
    expect(cleanCampaignFilename("C:\\docs\\a\r\nb.pdf")).toBe("ab.pdf");
    expect(cleanCampaignFilename("")).toBe("file");
  });
});

describe("campaign file route", () => {
  const upload = (name: string, bytes: number, id = "campaign") => {
    const body = new FormData();
    body.append("file", new File([new Uint8Array(bytes)], name));
    return new NextRequest(`https://example.test/api/automations/file?id=${id}`, { method: "PUT", body });
  };
  beforeEach(() => {
    state.campaignFile.upsert.mockImplementation(async ({ create }) => ({ filename: create.filename, size: create.size }));
  });
  it("stores an allowed file for a campaign in the caller's workspace", async () => {
    const response = await putFile(upload("guide.pdf", 5));
    expect(response.status).toBe(200);
    expect(state.automation.findFirst.mock.calls[0][0].where).toEqual({ id: "campaign", workspaceId: "workspace" });
    const { create } = state.campaignFile.upsert.mock.calls[0][0];
    expect(create).toMatchObject({ workspaceId: "workspace", automationId: "campaign", filename: "guide.pdf", contentType: "application/pdf", size: 5 });
    expect(create.data).toHaveLength(5);
  });
  it("rejects disallowed types, oversized files, foreign campaigns and members", async () => {
    expect((await putFile(upload("setup.exe", 5))).status).toBe(400);
    expect((await putFile(upload("guide.pdf", MAX_CAMPAIGN_FILE_BYTES + 1))).status).toBe(413);
    state.automation.findFirst.mockResolvedValueOnce(null);
    expect((await putFile(upload("guide.pdf", 5, "foreign"))).status).toBe(404);
    state.context.mockResolvedValue({ workspaceId: "workspace", role: "MEMBER" });
    expect((await putFile(upload("guide.pdf", 5))).status).toBe(403);
    expect((await deleteFile(new NextRequest("https://example.test/api/automations/file?id=campaign", { method: "DELETE" }))).status).toBe(403);
    expect(state.campaignFile.upsert).not.toHaveBeenCalled();
    expect(state.campaignFile.deleteMany).not.toHaveBeenCalled();
  });
});
