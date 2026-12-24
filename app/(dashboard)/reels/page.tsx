"use client";

/**
 * Reels Page
 *
 * Trial reels prepared by a connected AI or script. Nothing reaches Instagram
 * until someone reviews the video and caption here and publishes it.
 */

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n/provider";

interface Reel {
  id: string;
  caption: string;
  graduationStrategy: "MANUAL" | "SS_PERFORMANCE";
  status: "AWAITING_VIDEO" | "READY" | "PUBLISHING" | "PUBLISHED" | "FAILED";
  size: number | null;
  errorMessage: string | null;
  createdAt: string;
  canPublish: boolean;
  instagramAccount: { username: string };
}

const STATUS = {
  AWAITING_VIDEO: { label: "Waiting for video", color: "text-muted" },
  READY: { label: "Ready to review", color: "text-warning" },
  PUBLISHING: { label: "Publishing…", color: "text-warning" },
  PUBLISHED: { label: "Published", color: "text-success" },
  FAILED: { label: "Failed", color: "text-error" },
} as const;

export default function ReelsPage() {
  const { t, locale } = useI18n();
  const [reels, setReels] = useState<Reel[] | null>(null);
  const [publishingEnabled, setPublishingEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/reels", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    setReels(data.reels);
    setPublishingEnabled(data.publishingEnabled);
  }, []);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((error: Error) => setNotice(error.message));
  }, [load]);

  const publishing = reels?.some((reel) => reel.status === "PUBLISHING") ?? false;
  useEffect(() => {
    if (!publishing) return;
    const timer = window.setInterval(() => void load().catch(() => undefined), 5000);
    return () => window.clearInterval(timer);
  }, [publishing, load]);

  async function act(url: string, method: "POST" | "DELETE") {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(url, { method });
      if (!response.ok) throw new Error((await response.json()).error);
      await load();
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function publish(reel: Reel) {
    if (
      !window.confirm(
        t("Publish this trial reel to @{username} now? People on Instagram will see it.", {
          username: reel.instagramAccount.username,
        })
      )
    )
      return;
    void act(`/api/reels/publish?id=${encodeURIComponent(reel.id)}`, "POST");
  }

  function remove(reel: Reel) {
    if (!window.confirm(t("Delete this reel from OpenReply? A published reel stays on Instagram."))) return;
    void act(`/api/reels?id=${encodeURIComponent(reel.id)}`, "DELETE");
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">
        {t("Trial reels your AI prepared. A trial reel is shown to people who don't follow you first. Nothing is posted until you publish it here.")}
      </p>
      {!publishingEnabled && (
        <p className="panel rounded border border-border p-4 text-sm text-foreground">
          {t("Publishing is not set up yet. Add the content publishing permission to your Meta app, set INSTAGRAM_PUBLISHING=true and reconnect Instagram.")}
        </p>
      )}
      {notice && <p role="status" className="text-sm text-error">{notice}</p>}
      {reels === null && !notice && <div className="panel h-40 rounded" />}
      {reels?.length === 0 && (
        <p className="panel rounded p-8 text-center text-sm text-muted">
          {t("No reels yet. Ask your AI to prepare a trial reel.")}
        </p>
      )}
      {reels?.map((reel) => (
        <article key={reel.id} className="panel flex flex-col gap-4 rounded p-4 sm:flex-row sm:p-6">
          {reel.size !== null && reel.status !== "PUBLISHED" && (
            <video
              src={`/api/reels/video?id=${encodeURIComponent(reel.id)}`}
              controls
              playsInline
              preload="metadata"
              className="max-h-96 w-full rounded bg-black sm:w-52"
            />
          )}
          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className={STATUS[reel.status].color}>{t(STATUS[reel.status].label)}</span>
              <span className="text-muted">@{reel.instagramAccount.username}</span>
              <span className="text-muted">
                {new Date(reel.createdAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
              </span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm text-foreground">
              {reel.caption || t("(no caption)")}
            </p>
            <p className="text-xs text-muted">
              {reel.graduationStrategy === "MANUAL"
                ? t("After the trial: you share it with your followers from the Instagram app.")
                : t("After the trial: Instagram shares it with your followers automatically if it performs well.")}
            </p>
            {reel.errorMessage && <p className="break-words text-sm text-error">{reel.errorMessage}</p>}
            <div className="flex gap-3">
              {reel.canPublish && (
                <button
                  disabled={busy}
                  onClick={() => publish(reel)}
                  className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {t("Publish trial reel")}
                </button>
              )}
              {reel.status !== "PUBLISHING" && (
                <button
                  disabled={busy}
                  onClick={() => remove(reel)}
                  className="rounded-lg border border-border px-4 py-2 text-sm text-muted hover:text-error disabled:opacity-50"
                >
                  {t("Delete")}
                </button>
              )}
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
