import { z } from "zod";
import { MAX_CAMPAIGN_FILE_BYTES } from "@/lib/campaigns/files";
import { authenticateService } from "@/lib/integrations/auth";
import { attachCampaignFile } from "@/lib/integrations/campaign-file";
import { apiError, ApiError, checkOrigin } from "@/lib/integrations/http";

/**
 * Upload the file an email-capture campaign sends, from the caller's own
 * disk: multipart form data with a `file` field.
 *
 *   curl -X PUT -H "Authorization: Bearer orp_..." -F "file=@guide.pdf" \
 *     "https://YOUR-DOMAIN/api/v1/campaigns/file?id=CAMPAIGN_ID"
 *
 * Needs a key with campaigns:write, and the campaign must be paused.
 */
export async function PUT(request: Request) {
  try {
    checkOrigin(request);
    const context = await authenticateService(request);
    const id = new URL(request.url).searchParams.get("id");
    if (!z.string().min(1).max(100).safeParse(id).success) throw new ApiError("Campaign id required");

    // Refuse an oversized upload before reading it. The form adds a little
    // to the file's own size, hence the allowance.
    if (Number(request.headers.get("content-length") ?? 0) > MAX_CAMPAIGN_FILE_BYTES + 64 * 1024) {
      throw new ApiError("The file is larger than 4 MB", 413);
    }
    if (!request.headers.get("content-type")?.includes("multipart/form-data")) {
      throw new ApiError("Send the file as multipart form data with a 'file' field", 415);
    }
    let upload: FormDataEntryValue | null;
    try { upload = (await request.formData()).get("file"); }
    catch { throw new ApiError("Send the file as multipart form data with a 'file' field"); }
    if (!(upload instanceof File)) throw new ApiError("No file was sent in the 'file' field");
    if (upload.size > MAX_CAMPAIGN_FILE_BYTES) throw new ApiError("The file is larger than 4 MB", 413);

    const file = upload;
    const data = await attachCampaignFile(context, id as string, file.name, async () => new Uint8Array(await file.arrayBuffer()));
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
