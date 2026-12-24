# API and MCP

Workspace owners and admins can create keys at **API & MCP** (`/integrations`).
The UI offers 30, 60 or 90 days (default: 30). The API accepts whole days from
1 to 90. Existing keys are never extended. Copy the token at creation; only its
SHA-256 hash is stored. Revocation takes effect on subsequent authenticated requests.
Use HTTPS and never put a token in a URL, source control, screenshots or prompts.
Every key created in the UI has all four scopes: `campaigns:read`,
`insights:read`, `campaigns:write` and `reels:write`. The key list shows each key's scopes. A
key's scopes never change afterwards, so a key created before a scope existed
does not gain it; revoke it and create a new one. The key-creation API still
accepts a narrower `scopes` list if you want a read-only key.
Keys belong to the workspace, not their creator, and remain valid until expiry,
revocation or workspace deletion. Review keys when team members leave.

Apply migrations and regenerate Prisma before starting the new web version:

```sh
npm run db:migrate
npm run db:generate
```

The additive migration only creates `ServiceKey`; it does not change campaigns,
authentication providers or worker behavior. `REDIS_URL` is required for service
requests. Each key allows 120 requests per fixed 60-second window. Redis failures
reject requests with 503 instead of disabling the limiter.

## MCP clients

Connect to `https://YOUR-DOMAIN/api/mcp` using Streamable HTTP and a custom header:

```text
Authorization: Bearer <service-key>
```

There is no OAuth server, dynamic client registration or token in the URL.
In Claude, use **No authentication** plus this custom request header **only if
your client offers request headers**. Clients requiring OAuth are not supported.
Never switch to public access to work around a client limitation.

Read tools (scope `campaigns:read`):

- `list_campaigns`: up to 100 compact campaign summaries, newest first.
- `get_campaign` with `{ "id": "..." }`: settings, ordered `trackedLinks`, and
  `trackedDestinationUrl`, `secondaryDestinationUrl`, `secondaryButtonLabel`.
  Missing links are `[]` / `null`. Link order matches the existing DM worker.
  Also the email capture settings and `emailFile` (`filename` and `size`, or
  `null`); the file's contents are never returned.
- `get_campaign_stats` with `{ "id": "..." }`: aggregate send outcomes and raw
  link requests. These are **not** unique recipients or CRM conversions.

Insights tool (scope `insights:read`; hidden from keys without it):

- `list_posts` with optional `{ "instagramAccountId": "...", "limit": 10 }`: the
  account's most recent posts and reels, newest first, up to 25. Each has `id`,
  `caption`, `permalink`, `mediaType`, `timestamp`, `likes`, `comments`, `views`,
  `reach`, `saved`, `shares`, and for reels `avgWatchSeconds`,
  `totalWatchSeconds` and `skipRatePercent`. A metric Instagram did not report is `null`, not 0.
  Insights can be up to 48 hours behind, and a listing is reused for five
  minutes. The `id` is what `create_campaign` takes as `postId`.

Write tools (scope `campaigns:write`; hidden from keys without it):

- `create_campaign`: creates a campaign with the same fields and limits as the
  dashboard form. Required: `name`, `dmMessage`, one post trigger (`postId`,
  `matchAnyPost` or `pendingNextReel`) and either `keywords` or `matchAnyWord`.
  Optional: `trackedDestinationUrl`, `secondaryDestinationUrl`, button labels,
  opening DM, follow prompt, follow-up, public replies and email capture
  (`emailCaptureEnabled`, `emailSubject`, `emailBody`, `emailConfirmMessage`). `instagramAccountId`
  defaults to the most recently connected account.

  The campaign is **always created paused**, and `isActive` is not an accepted
  argument. Nothing is sent until an owner or admin activates it in the
  dashboard. For a single-post campaign, take the media id from `list_posts`
  (needs `insights:read`); otherwise use `matchAnyPost` or `pendingNextReel`.

- `attach_campaign_file` with `{ "id": "...", "url": "https://...", "filename": "guide.pdf" }`:
  sets the file an email-capture campaign emails out. The server downloads it
  from the link, so it must be a direct, public `https` download link on the
  default port; a share or preview page does not work. Same limits as the
  dashboard upload: 4 MB, and the type is taken from the filename's extension.
  It replaces any file already attached and **only works while the campaign is
  paused**, so a key cannot change what a live campaign sends. Links to private,
  loopback or link-local addresses are refused, including after a redirect.

Reel tools (scope `reels:write`; hidden from keys without it), see
[trial reels](trial-reels.md):

- `create_trial_reel`: prepares a draft and returns the video upload command.
  Nothing is posted until a person publishes it in the dashboard.
- `list_trial_reels`: drafts and their status.

To attach a campaign file that is on the caller's own disk, upload it over REST instead;
see [Uploading a file](#uploading-a-file). An MCP tool call cannot carry the
file itself.

Example safe verification: ask your client to list campaigns, then read one
campaign's destination URLs without changing anything. There are no tools to
activate, edit, delete or publish campaigns, publish reels, read account tokens or send messages.

## REST

Use the same Bearer header:

```text
GET /api/v1/campaigns
GET /api/v1/campaigns?id=<campaign-id>
GET /api/v1/campaigns?id=<campaign-id>&stats=1
```

Responses use `{ "data": ... }`. Lists are capped at 100; pagination is not yet
provided. Detail responses use an explicit safe projection: no provider tokens,
report-share secrets, recipient logs or account relations. A campaign outside
the key's workspace returns 404. Invalid/expired/revoked keys return 401, missing
scope returns 403, rate limits return 429. Results are `Cache-Control: no-store`.

Admin key management uses session authentication at `/api/integrations/keys`:
GET lists metadata (never hashes/tokens), POST creates a key, DELETE with `?id=`
revokes it. A supplied Origin must match `NEXTAUTH_URL` (or the request origin).
JSON request bodies are bounded to 64 KiB including streamed/chunked requests.

### Uploading a file

Sets the file an email-capture campaign
emails out, from a file on the caller's disk:

```sh
curl -X PUT -H "Authorization: Bearer <service-key>" -F "file=@guide.pdf" \
  "https://YOUR-DOMAIN/api/v1/campaigns/file?id=<campaign-id>"
```

It takes multipart form data with a `file` field and needs `campaigns:write`.
The rules match `attach_campaign_file`: 4 MB, the type is taken from the
filename's extension, it replaces any file already attached, and the campaign
must be paused (409 otherwise). An oversized file returns 413.

## Verification

`npm test` includes mocked authentication/route tests. Set `TEST_DATABASE_URL`
to a disposable local PostgreSQL database to also exercise full migrations,
workspace isolation, deterministic link ordering and fixed key expiration.
The DB suites create and remove their own schemas.

For actual HTTP verification, migrate a **disposable local** database, start
the web app with that `DATABASE_URL`, local `REDIS_URL` and loopback
`NEXTAUTH_URL`, then run:

```sh
TEST_BASE_URL=http://127.0.0.1:3317 \
TEST_DATABASE_URL=postgresql://postgres:local-test@127.0.0.1:54456/postgres \
npx tsx scripts/verify-readonly-integrations.ts
```

The script refuses non-loopback URLs, creates dummy fixtures and keys, and
removes its test user/workspace in `finally`. It must never run against a real
deployment, including one tunneled through localhost. No Meta messages are sent.
