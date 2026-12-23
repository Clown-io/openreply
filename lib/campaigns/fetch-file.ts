import { lookup as dnsLookup } from "node:dns";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { MAX_CAMPAIGN_FILE_BYTES } from "./files";

/** A download that was refused or failed, with a message safe to show the caller. */
export class FileFetchError extends Error {}

const MAX_REDIRECTS = 3;
const CONNECT_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 30_000;

// Addresses a download must never reach: this machine, private networks,
// link-local (including cloud metadata at 169.254.169.254), and other ranges
// that are not public hosts. The URL comes from an API caller, so without this
// the server could be used to read services only it can see.
const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 127], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32],
  ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family !== 6) return true;
  // An IPv4 address written as IPv6 (::ffff:10.0.0.1) is judged as IPv4.
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return blocked.check(mapped, "ipv4");
  if (/^::ffff:/i.test(address)) return true;
  return blocked.check(address, "ipv6");
}

/** Parse and vet a download URL: public https on the default port only. */
export function checkDownloadUrl(input: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    throw new FileFetchError("The file link is not a valid URL");
  }
  if (url.protocol !== "https:") throw new FileFetchError("The file link must start with https://");
  if (url.username || url.password) throw new FileFetchError("The file link must not contain a username or password");
  if (url.port) throw new FileFetchError("The file link must use the default https port");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedAddress(host)) throw new FileFetchError("The file link points to a private address");
  return url;
}

// Resolves the host and refuses it if any of its addresses is not public. The
// connection is then made to the addresses checked here, so a name that
// resolves differently a moment later cannot slip past.
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    if (!addresses.length || addresses.some((entry) => isBlockedAddress(entry.address))) {
      return callback(new FileFetchError("The file link points to a private address"), "", 0);
    }
    if (typeof options === "object" && options.all) {
      return (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
    }
    callback(null, addresses[0].address, addresses[0].family);
  });
};

function get(url: URL, deadline: number): Promise<{ status: number; location?: string; type: string; body: Uint8Array }> {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      { lookup: publicOnlyLookup, timeout: CONNECT_TIMEOUT_MS, headers: { Accept: "*/*", "User-Agent": "OpenReply file fetch" } },
      (response) => {
        const status = response.statusCode ?? 0;
        const type = String(response.headers["content-type"] ?? "");
        if (status !== 200) {
          response.resume();
          return resolve({ status, location: response.headers.location, type, body: new Uint8Array() });
        }
        if (Number(response.headers["content-length"] ?? 0) > MAX_CAMPAIGN_FILE_BYTES) {
          request.destroy();
          return reject(new FileFetchError("The file is larger than 4 MB"));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_CAMPAIGN_FILE_BYTES) {
            request.destroy();
            return reject(new FileFetchError("The file is larger than 4 MB"));
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ status, type, body: new Uint8Array(Buffer.concat(chunks)) }));
        response.on("error", () => reject(new FileFetchError("The download was interrupted")));
      }
    );
    const timer = setTimeout(() => request.destroy(new FileFetchError("The download took too long")), Math.max(0, deadline - Date.now()));
    request.on("timeout", () => request.destroy(new FileFetchError("The file host did not answer in time")));
    request.on("error", (error) => reject(error instanceof FileFetchError ? error : new FileFetchError("The file could not be downloaded from that link")));
    request.on("close", () => clearTimeout(timer));
  });
}

/**
 * Download the file behind a link an API caller supplied, up to the campaign
 * file size limit. Throws FileFetchError with a reason the caller can act on.
 */
export async function downloadCampaignFile(link: string): Promise<Uint8Array> {
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  let url = checkDownloadUrl(link);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await get(url, deadline);
    if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
      url = checkDownloadUrl(response.location, url);
      continue;
    }
    if (response.status !== 200) {
      throw new FileFetchError(`The file link answered with status ${response.status}`);
    }
    if (/^text\/html\b/i.test(response.type)) {
      throw new FileFetchError("The link opens a web page, not the file. Use a direct download link");
    }
    if (response.body.length === 0) throw new FileFetchError("The file is empty");
    return response.body;
  }
  throw new FileFetchError("The file link redirects too many times");
}
