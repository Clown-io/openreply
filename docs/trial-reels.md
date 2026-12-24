# Trial reels

A connected AI (or script) can prepare a trial reel; a person publishes it. A
trial reel is an Instagram reel shown first only to people who do not follow
the account.

## Setup

1. Add the `instagram_business_content_publish` permission to your Meta app
   (Instagram, API setup with Instagram login, Permissions).
2. Set `INSTAGRAM_PUBLISHING=true` and redeploy. Do this after step 1: asking
   for a permission the app does not have can make the Instagram login fail.
3. Reconnect the Instagram account in Settings, so its token gets the
   permission.

With Unified login, add `instagram_content_publish` to the login configuration
instead of step 2, then reconnect. Meta's changelog names Instagram Login and
Facebook Login for trial reels, not Unified login, so that is unconfirmed.
Accounts connected through Zernio are not supported. The account must have trial
reels available in the Instagram app.

`NEXTAUTH_URL` must be the public https address: Instagram downloads the video
from it. Uploads need a disk shared by web and worker (`MEDIA_DIR`); the Compose
files set this up as the `mediadata` volume. They do not work on Vercel.

## Preparing a reel

Needs a service key with `reels:write` (every key created in the UI since this
version).

1. `create_trial_reel` with `caption` and optionally `graduationStrategy`:
   `MANUAL` (default; you share it with followers from the Instagram app) or
   `SS_PERFORMANCE` (Instagram does so if it performs well). It returns the draft
   id and an upload command.
2. Upload the video as the raw body:

   ```sh
   curl -T reel.mp4 -H "Authorization: Bearer <service-key>" \
     "https://YOUR-DOMAIN/api/v1/reels/video?id=<draft-id>"
   ```

   MP4 or MOV, up to 300 MB, 3 seconds to 15 minutes, 9:16 recommended.
   OpenReply checks the size and container; Instagram checks the rest.
3. `list_trial_reels` shows each draft's status.

## Publishing

Open **Reels** in the dashboard, watch the video, read the caption and press
**Publish trial reel**. Only owners and admins can, and no service key can. A
draft's caption and video cannot change after upload, so what you review is what
is posted. Processing usually takes a few minutes; a failure shows its reason
and can be tried again. The stored video is deleted once published.

While a reel is publishing, its video is reachable at an unguessable public
link, because Instagram has to download it. The link stops working afterwards.

A workspace can hold 10 unpublished drafts. Instagram also limits how many
posts an account may publish over the API in 24 hours.
