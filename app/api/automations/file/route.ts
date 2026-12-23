import { NextRequest, NextResponse } from "next/server";
import { getCurrentWorkspaceId } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import {
  checkCampaignFile,
  cleanCampaignFilename,
  MAX_CAMPAIGN_FILE_BYTES,
} from "@/lib/campaigns/files";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

// The file a campaign emails to people who reply with their address.
export const dynamic = "force-dynamic";

const metadata = { filename: true, contentType: true, size: true, createdAt: true } as const;

const PROBLEMS = {
  empty: "The file is empty",
  "too-large": "The file is larger than 4 MB",
  type: "This file type is not allowed",
} as const;

function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status });
}

/** The campaign id from the query, if it belongs to this workspace. */
async function findCampaignId(request: NextRequest, workspaceId: string) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return null;
  const campaign = await prisma.automation.findFirst({
    where: { id, workspaceId },
    select: { id: true },
  });
  return campaign?.id ?? null;
}

async function managerWorkspaceId() {
  const context = await getCurrentWorkspaceContext();
  if (!context) return { error: fail("Unauthorized", 401) };
  if (!canManageWorkspace(context.role)) {
    return { error: fail("Only owners and admins can change campaign files", 403) };
  }
  return { workspaceId: context.workspaceId };
}

/** File details, or the file itself with `?download=1`. */
export async function GET(request: NextRequest) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return fail("Unauthorized", 401);

  const automationId = await findCampaignId(request, workspaceId);
  if (!automationId) return fail("Campaign not found", 404);

  if (request.nextUrl.searchParams.has("download")) {
    const file = await prisma.campaignFile.findUnique({ where: { automationId } });
    if (!file) return fail("No file uploaded", 404);
    return new Response(Buffer.from(file.data), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Length": String(file.size),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  }

  const file = await prisma.campaignFile.findUnique({
    where: { automationId },
    select: metadata,
  });
  return NextResponse.json(
    { success: true, data: file },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** Upload or replace the file: multipart form data with a `file` field. */
export async function PUT(request: NextRequest) {
  const access = await managerWorkspaceId();
  if (access.error) return access.error;
  const { workspaceId } = access;

  const automationId = await findCampaignId(request, workspaceId);
  if (!automationId) return fail("Campaign not found", 404);

  // Refuse an oversized upload before reading it. The form adds a little to
  // the file's own size, hence the allowance.
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_CAMPAIGN_FILE_BYTES + 64 * 1024) {
    return fail(PROBLEMS["too-large"], 413);
  }

  let upload: FormDataEntryValue | null;
  try {
    upload = (await request.formData()).get("file");
  } catch {
    return fail("Send the file as multipart form data", 400);
  }
  if (!(upload instanceof File)) return fail("No file was sent", 400);

  const filename = cleanCampaignFilename(upload.name);
  const checked = checkCampaignFile(filename, upload.size);
  if (!checked.ok) {
    return fail(PROBLEMS[checked.problem], checked.problem === "too-large" ? 413 : 400);
  }

  const fields = {
    filename,
    contentType: checked.contentType,
    size: upload.size,
    data: new Uint8Array(await upload.arrayBuffer()),
  };
  const file = await prisma.campaignFile.upsert({
    where: { automationId },
    create: { ...fields, workspaceId, automationId },
    update: { ...fields, createdAt: new Date() },
    select: metadata,
  });

  return NextResponse.json({ success: true, data: file });
}

export async function DELETE(request: NextRequest) {
  const access = await managerWorkspaceId();
  if (access.error) return access.error;

  const automationId = await findCampaignId(request, access.workspaceId);
  if (!automationId) return fail("Campaign not found", 404);

  await prisma.campaignFile.deleteMany({ where: { automationId } });
  return NextResponse.json({ success: true, data: { deleted: true } });
}
