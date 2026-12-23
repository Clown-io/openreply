/**
 * Limits for the file a campaign emails out. Client-safe: the campaign
 * builder checks a file against these before uploading, and the upload route
 * enforces them again.
 */

// Under the 4.5 MB request limit of Vercel functions, and small enough to sit
// in an email without tripping common attachment limits.
export const MAX_CAMPAIGN_FILE_BYTES = 4 * 1024 * 1024;

// Documents, images, audio and archives. Nothing a mail client would run.
const ALLOWED_FILE_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  txt: "text/plain",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp3: "audio/mpeg",
  zip: "application/zip",
};

export const CAMPAIGN_FILE_ACCEPT = Object.keys(ALLOWED_FILE_TYPES)
  .map((extension) => `.${extension}`)
  .join(",");

export type CampaignFileProblem = "empty" | "too-large" | "type";

/**
 * Check a file's name and size. Returns the content type to store, taken from
 * the extension rather than from what the browser claims, or the problem.
 */
export function checkCampaignFile(
  filename: string,
  size: number
): { ok: true; contentType: string } | { ok: false; problem: CampaignFileProblem } {
  if (size <= 0) return { ok: false, problem: "empty" };
  if (size > MAX_CAMPAIGN_FILE_BYTES) return { ok: false, problem: "too-large" };
  const extension = filename.includes(".")
    ? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase()
    : "";
  const contentType = ALLOWED_FILE_TYPES[extension];
  if (!contentType) return { ok: false, problem: "type" };
  return { ok: true, contentType };
}

/** A filename safe to store and to put in an email header. */
export function cleanCampaignFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").trim();
  return cleaned.slice(-120) || "file";
}
