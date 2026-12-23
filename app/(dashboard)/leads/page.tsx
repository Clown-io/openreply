"use client";

/**
 * Leads Page
 *
 * Email addresses people sent by DM in reply to an email-capture campaign,
 * with a CSV export.
 */

import { useI18n } from "@/lib/i18n/provider";
import { useCallback, useEffect, useState } from "react";
import StatusBadge from "@/components/status-badge";

interface Lead {
  id: string;
  email: string;
  username: string | null;
  status: string;
  errorMessage: string | null;
  createdAt: string;
  automation: { name: string };
  instagramAccount: { username: string };
}

interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export default function LeadsPage() {
  const { t, locale } = useI18n();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [campaigns, setCampaigns] = useState<{ id: string; name: string }[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [loading, setLoading] = useState(true);
  const [campaignId, setCampaignId] = useState("all");
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState("");

  const fetchLeads = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), limit: "20" });
      if (campaignId !== "all") params.set("automationId", campaignId);
      const res = await fetch(`/api/leads?${params}`);
      const data = await res.json();
      if (data.success) {
        setLeads(data.data.leads);
        setCampaigns(data.data.campaigns);
        setPagination(data.data.pagination);
      }
    } catch (err) {
      console.error("Failed to fetch leads:", err);
    } finally {
      setLoading(false);
    }
  }, [page, campaignId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchLeads();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchLeads]);

  async function remove(lead: Lead) {
    if (!window.confirm(t("Delete {email}? This cannot be undone.", { email: lead.email }))) return;
    setNotice("");
    const res = await fetch(`/api/leads?id=${encodeURIComponent(lead.id)}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setNotice(data?.error ?? t("Could not delete the lead."));
      return;
    }
    await fetchLeads();
  }

  const exportHref =
    campaignId === "all"
      ? "/api/leads?format=csv"
      : `/api/leads?format=csv&automationId=${encodeURIComponent(campaignId)}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <p className="text-sm text-muted">
            {t("Email addresses people sent by DM in reply to a campaign that collects emails.")}
          </p>
          {campaigns.length > 0 && (
            <select
              value={campaignId}
              onChange={(e) => {
                setLoading(true);
                setCampaignId(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
              aria-label={t("Campaign")}
            >
              <option value="all">{t("All campaigns")}</option>
              {campaigns.map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {pagination && pagination.total > 0 && (
          <a
            href={exportHref}
            className="shrink-0 rounded-lg border border-border px-4 py-2 text-center text-sm font-medium text-muted hover:text-foreground"
          >
            {t("Export CSV")}
          </a>
        )}
      </div>

      {notice && <p role="status" className="text-sm text-error">{notice}</p>}

      <div className="panel rounded overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border text-left">
                <th className="px-4 py-4 text-xs font-semibold text-muted uppercase tracking-wider sm:px-6">{t("Email")}</th>
                <th className="px-4 py-4 text-xs font-semibold text-muted uppercase tracking-wider sm:px-6">{t("Instagram")}</th>
                <th className="px-4 py-4 text-xs font-semibold text-muted uppercase tracking-wider sm:px-6">{t("Campaign")}</th>
                <th className="px-4 py-4 text-xs font-semibold text-muted uppercase tracking-wider sm:px-6">{t("Email status")}</th>
                <th className="px-4 py-4 text-xs font-semibold text-muted uppercase tracking-wider sm:px-6">{t("Time")}</th>
                <th className="px-4 py-4 sm:px-6" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading &&
                [...Array(5)].map((_, i) => (
                  <tr key={i}>
                    <td colSpan={6} className="px-4 py-4 sm:px-6">
                      <div className="h-4 bg-surface-hover rounded" />
                    </td>
                  </tr>
                ))}
              {!loading && leads.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-muted sm:px-6">
                    {t("No emails collected yet. Turn on “an email with a file” in a campaign to start.")}
                  </td>
                </tr>
              )}
              {!loading &&
                leads.map((lead) => (
                  <tr key={lead.id} className="hover:bg-surface-hover/50 transition-colors">
                    <td className="px-4 py-4 sm:px-6">
                      <span className="font-medium text-foreground">{lead.email}</span>
                    </td>
                    <td className="px-4 py-4 text-muted sm:px-6">
                      {lead.username ? `@${lead.username}` : "—"}
                    </td>
                    <td className="px-4 py-4 text-muted sm:px-6">{lead.automation.name}</td>
                    <td className="px-4 py-4 sm:px-6" title={lead.errorMessage ?? undefined}>
                      <StatusBadge status={lead.status} />
                    </td>
                    <td className="px-4 py-4 text-muted whitespace-nowrap sm:px-6">
                      {new Date(lead.createdAt).toLocaleString(locale, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="px-4 py-4 text-right sm:px-6">
                      <button
                        onClick={() => void remove(lead)}
                        className="text-xs text-muted hover:text-error"
                      >
                        {t("Delete")}
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        {pagination && pagination.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 border-t border-border sm:px-6">
            <p className="text-xs text-muted">
              {t("Showing {start}–{end} of {total}", {
                start: (pagination.page - 1) * pagination.limit + 1,
                end: Math.min(pagination.page * pagination.limit, pagination.total),
                total: pagination.total,
              })}
            </p>
            <div className="flex items-center gap-2">
              <button
                disabled={page <= 1}
                onClick={() => {
                  setLoading(true);
                  setPage(page - 1);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-muted border border-border hover:text-foreground hover:border-border-hover transition-all disabled:opacity-30 disabled:pointer-events-none"
              >
                {t("Previous")}
              </button>
              <span className="text-xs text-muted px-2">
                {page} / {pagination.totalPages}
              </span>
              <button
                disabled={page >= pagination.totalPages}
                onClick={() => {
                  setLoading(true);
                  setPage(page + 1);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-muted border border-border hover:text-foreground hover:border-border-hover transition-all disabled:opacity-30 disabled:pointer-events-none"
              >
                {t("Next")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
