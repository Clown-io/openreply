import { NextRequest, NextResponse } from "next/server";
import { getCurrentWorkspaceId } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

// Email addresses people sent by DM in reply to an email-capture campaign.
export const dynamic = "force-dynamic";

const EXPORT_LIMIT = 10_000;

/**
 * One CSV cell. Values that a spreadsheet would run as a formula are prefixed
 * with an apostrophe: usernames and addresses are typed by strangers.
 */
function csvCell(value: string | null | undefined): string {
  let text = value ?? "";
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: NextRequest) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const searchParams = request.nextUrl.searchParams;
  const automationId = searchParams.get("automationId");
  const where = {
    workspaceId,
    ...(automationId && automationId !== "all" ? { automationId } : {}),
  };
  const include = {
    automation: { select: { name: true } },
    instagramAccount: { select: { username: true } },
  };

  if (searchParams.get("format") === "csv") {
    const leads = await prisma.lead.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
      take: EXPORT_LIMIT,
    });
    const rows = [
      ["email", "instagram_username", "campaign", "account", "status", "collected_at"],
      ...leads.map((lead) => [
        lead.email,
        lead.username,
        lead.automation.name,
        lead.instagramAccount.username,
        lead.status,
        lead.createdAt.toISOString(),
      ]),
    ];
    return new Response(rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n", {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="leads.csv"',
        "Cache-Control": "no-store",
      },
    });
  }

  const page = Math.max(1, Number.parseInt(searchParams.get("page") ?? "1", 10) || 1);
  const limit = Math.min(
    50,
    Math.max(1, Number.parseInt(searchParams.get("limit") ?? "20", 10) || 20)
  );

  const [leads, total, campaigns] = await Promise.all([
    prisma.lead.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.lead.count({ where }),
    // Campaigns that have collected at least one address, for the filter.
    prisma.automation.findMany({
      where: { workspaceId, leads: { some: {} } },
      select: { id: true, name: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return NextResponse.json(
    {
      success: true,
      data: {
        leads,
        campaigns,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** Delete one collected address, e.g. when the person asks to be removed. */
export async function DELETE(request: NextRequest) {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }
  if (!canManageWorkspace(context.role)) {
    return NextResponse.json(
      { success: false, error: "Only owners and admins can delete leads" },
      { status: 403 }
    );
  }

  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json(
      { success: false, error: "Missing lead ID" },
      { status: 400 }
    );
  }

  const result = await prisma.lead.deleteMany({
    where: { id, workspaceId: context.workspaceId },
  });
  if (result.count === 0) {
    return NextResponse.json(
      { success: false, error: "Lead not found" },
      { status: 404 }
    );
  }
  return NextResponse.json({ success: true, data: { deleted: true } });
}
