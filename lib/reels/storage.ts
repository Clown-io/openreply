import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { prisma } from "@/lib/db/client";

// Instagram's own limit for a reel.
export const MAX_REEL_BYTES = 300 * 1024 * 1024;
const STORED_NAME = /^[a-f0-9]{32}$/;
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

/** A refused upload, with a message safe to show the caller. */
export class ReelVideoError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

function mediaDir(): string {
  const configured = process.env.MEDIA_DIR;
  if (configured) return configured;
  // A serverless disk is neither kept nor shared between requests.
  if (process.env.VERCEL) {
    throw new ReelVideoError("Reel uploads need a server with a disk; set MEDIA_DIR", 503);
  }
  return path.join(/* turbopackIgnore: true */ process.cwd(), ".media");
}

function videoPath(storedName: string): string {
  if (!STORED_NAME.test(storedName)) throw new Error("Invalid stored video name");
  return path.join(/* turbopackIgnore: true */ mediaDir(), storedName);
}

/** MP4 and MOV files carry an `ftyp` box first; its brand tells them apart. */
export function detectVideoType(header: Uint8Array): string | null {
  const text = Buffer.from(header).toString("latin1");
  if (text.slice(4, 8) !== "ftyp") return null;
  return text.slice(8, 12) === "qt  " ? "video/quicktime" : "video/mp4";
}

/**
 * Stream an upload to disk without holding it in memory. The size is counted
 * as it arrives, since Content-Length is the client's claim, and the type is
 * read from the file rather than from its name. Leaves no file on failure.
 */
export async function saveReelVideo(body: ReadableStream<Uint8Array>) {
  const storedName = randomBytes(16).toString("hex");
  const target = videoPath(storedName);
  await mkdir(path.dirname(target), { recursive: true });

  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > MAX_REEL_BYTES) {
        done(new ReelVideoError("The video is larger than 300 MB", 413));
      } else done(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(body as unknown as NodeReadableStream),
      limit,
      createWriteStream(/* turbopackIgnore: true */ target, { flags: "wx" })
    );
    const file = await open(/* turbopackIgnore: true */ target, "r");
    let contentType: string | null;
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(12), 0, 12, 0);
      contentType = detectVideoType(buffer.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
    if (!contentType) throw new ReelVideoError("The file is not an MP4 or MOV video");
    return { storedName, contentType, size };
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  }
}

export async function deleteReelVideo(storedName: string | null) {
  if (storedName) await rm(videoPath(storedName), { force: true });
}

/** Serve a stored video, honouring a single byte range. */
export async function serveReelVideo(
  request: Request,
  video: { storedName: string; contentType: string }
): Promise<Response> {
  const file = videoPath(video.storedName);
  let size: number;
  try {
    size = (await stat(/* turbopackIgnore: true */ file)).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const headers: Record<string, string> = {
    "Content-Type": video.contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
  };
  let start = 0;
  let end = size - 1;
  let status = 200;

  const range = request.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else {
      start = Math.max(0, size - Number(range[2]));
    }
    if (start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  }
  headers["Content-Length"] = String(end - start + 1);

  if (request.method === "HEAD") return new Response(null, { status, headers });
  const stream = Readable.toWeb(createReadStream(/* turbopackIgnore: true */ file, { start, end }));
  return new Response(stream as unknown as ReadableStream, { status, headers });
}

/**
 * Delete videos no draft refers to: interrupted uploads, and drafts removed
 * along with their workspace or Instagram account.
 */
export async function sweepOrphanedReelVideos(): Promise<number> {
  let names: string[];
  try {
    names = (await readdir(/* turbopackIgnore: true */ mediaDir())).filter((name) => STORED_NAME.test(name));
  } catch {
    return 0;
  }
  const old: string[] = [];
  for (const name of names) {
    const info = await stat(/* turbopackIgnore: true */ videoPath(name)).catch(() => null);
    if (info && Date.now() - info.mtimeMs > ORPHAN_AGE_MS) old.push(name);
  }
  if (old.length === 0) return 0;
  const used = await prisma.reelDraft.findMany({
    where: { storedName: { in: old } },
    select: { storedName: true },
  });
  const keep = new Set(used.map((draft) => draft.storedName));
  const orphans = old.filter((name) => !keep.has(name));
  for (const name of orphans) await deleteReelVideo(name);
  return orphans.length;
}
