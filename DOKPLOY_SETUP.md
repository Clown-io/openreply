# Deploying OpenReply on Dokploy

One Dokploy **Compose** service runs the whole stack from
`docker-compose.dokploy.yml`:

| Service    | What it does                                                   | Reachable from        |
| ---------- | -------------------------------------------------------------- | --------------------- |
| `web`      | Next.js dashboard, OAuth callback, webhook receiver. Runs DB migrations on start. | Internet, via Dokploy's Traefik (HTTPS) |
| `worker`   | Sends DMs from the queue, polls for missed comments. Exactly one. | Internal only         |
| `cron`     | Calls `/api/cron/*` (token refresh, next-reel, follower snapshot). Exactly one. | Internal only         |
| `postgres` | Postgres 16, named volume `pgdata`.                            | Internal only         |
| `redis`    | Redis 7 with AOF persistence, named volume `redisdata`.        | Internal only         |

No host ports are published. Only `web` is joined to Dokploy's proxy network,
and only once you add a domain.

This replaces the older Nixpacks/two-Applications approach in
`docs/deploy-dokploy.md`; you do not need `nixpacks.toml`.

---

## 1. Prepare the server and DNS

1. Have Dokploy installed and its dashboard reachable.
2. Create a DNS **A record** (and **AAAA**, if the server has IPv6) for your app
   domain, e.g. `openreply.example.com`, pointing at the Dokploy server's IP.
3. Check that the server can reach your SMTP server on its outbound port
   (465 or 587). Some hosts block outbound SMTP on new accounts:
   `nc -vz mail.example.com 465` from the server.

## 2. Create the project and connect your fork

1. Dokploy → **Projects → Create Project**, name it `openreply`.
2. In the project: **Create Service → Compose**, name it `openreply`.
3. **General** tab → Provider **GitHub** (install/authorize the Dokploy GitHub
   App for your account or org the first time, granting access to your fork).
   - Repository: your fork (e.g. `Clown-io/openreply`)
   - Branch: `production`
   - Compose Path: `./docker-compose.dokploy.yml`
   - Compose type: **Docker Compose** (not Stack: Stack mode cannot `build:`).
4. Save. Leave **Isolated Deployments** off. It also works if you turn it on;
   either way Postgres and Redis are never published.
5. Optional: enable **Autodeploy** so a push to `production` redeploys. Leave
   it off if you prefer to deploy by hand after each upstream merge.

## 3. Generate secrets

Run locally (or in the Dokploy server shell). Each line produces a different
value; never reuse one for another variable.

```sh
echo "POSTGRES_PASSWORD=$(openssl rand -hex 32)"
echo "NEXTAUTH_SECRET=$(openssl rand -base64 32)"
echo "CRON_SECRET=$(openssl rand -hex 32)"
echo "ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "WEBHOOK_VERIFY_TOKEN=$(openssl rand -hex 16)"
```

Store `ENCRYPTION_KEY` and `POSTGRES_PASSWORD` in your password manager too.
Losing `ENCRYPTION_KEY` means every connected Instagram account must be
reconnected. A database backup cannot fix that, because the tokens are
encrypted with this key.

## 4. Set environment variables

Compose service → **Environment** tab. Paste `.env.dokploy.example`, then
replace every placeholder. Dokploy saves it as `.env` next to the compose file.
The compose file passes it to `web`, `worker` and `cron` and builds
`DATABASE_URL` / `REDIS_URL` itself. Do not set those two.

Minimum to boot and sign in:

| Variable | Value |
| --- | --- |
| `POSTGRES_PASSWORD` | from step 3. Set **before the first deploy**, never change it afterwards (see §13) |
| `NEXTAUTH_URL` | `https://openreply.example.com` (no trailing slash) |
| `NEXTAUTH_SECRET`, `CRON_SECRET`, `ENCRYPTION_KEY` | from step 3 |
| `ALLOWED_EMAILS` | your sign-in address(es). Without it the instance is open to anyone |
| `EMAIL_SERVER` | your SMTP URL, see below |
| `EMAIL_FROM` | `OpenReply <login@yourdomain>`, an address your SMTP server may send as |

Plus the Meta variables (§7): `META_GRAPH_API_VERSION`, `INSTAGRAM_APP_ID`,
`INSTAGRAM_APP_SECRET`, `FACEBOOK_APP_SECRET`, `WEBHOOK_VERIFY_TOKEN`.

### Using your own SMTP server (no paid provider)

Sign-in is email magic links. Setting `EMAIL_SERVER` switches from Resend to
your own SMTP server via Nodemailer; `RESEND_API_KEY` is then not needed.

```
# implicit TLS
EMAIL_SERVER=smtps://user%40example.com:PASSWORD@mail.example.com:465
# STARTTLS
EMAIL_SERVER=smtp://user%40example.com:PASSWORD@mail.example.com:587
```

URL-encode the username and password (`@`→`%40`, `:`→`%3A`, `/`→`%2F`,
`#`→`%23`, `%`→`%25`). For deliverability, `EMAIL_FROM`'s domain should have
SPF and DKIM set up for that SMTP server; otherwise links land in spam.

## 5. Domain and HTTPS

Compose service → **Domains** → **Add Domain**:

- Service Name: `web`
- Host: `openreply.example.com`
- Path: `/`
- Container Port: `3000`
- HTTPS: on, Certificate: **Let's Encrypt**

Then **Deploy** (domain changes on Compose services apply on the next deploy).
Dokploy adds the Traefik labels and network to `web` itself; do not add them
to the compose file. Keep `NEXTAUTH_URL` identical to this host.

## 6. First deploy and health check

1. Click **Deploy**. Watch **Deployments → logs**: the image build takes a few
   minutes the first time.
2. **Logs** tab → `web` should show `Applying migration …` (first time) or
   `No pending migrations to apply.`, then Next.js ready. `worker` shows
   `[DM Worker] Started`, and `cron` shows `[cron] scheduler started`.
3. Open `https://openreply.example.com/api/health`. Expected: HTTP 200,
   `"status":"ok"`, and `checks.worker.healthy: true`. A 503 with
   `worker.healthy:false` means the worker is not running.
4. Open `https://openreply.example.com/login`, request a link for an address
   in `ALLOWED_EMAILS`, and sign in.

Startup order is enforced by health checks: Postgres and Redis → `web`
(migrates, then serves) → `worker` and `cron`. If a migration fails, `web`
exits and restarts, `worker`/`cron` don't start on the new code, and the
error is in `web`'s logs.

## 7. Meta Developer App (official API, no Zernio)

Zernio is optional and only used if you add a Zernio key in Settings. Ignore it.

Follow `docs/setup.md` → "The Meta app" (Steps 4–9) with these values:

1. **Create the app** at developers.facebook.com → Create App → use case
   **Manage messaging & content on Instagram** → Business type.
2. **Secrets** → Environment tab:
   - Instagram → API setup with Instagram login → *Instagram app ID* →
     `INSTAGRAM_APP_ID`, *Instagram app secret* → `INSTAGRAM_APP_SECRET`.
   - App settings → Basic → *App secret* → `FACEBOOK_APP_SECRET`.
   - If the app only offers **API setup with Unified login** (apps created from
     October 2026), follow "Apps that only offer Unified login" in
     `docs/setup.md` and also set `META_LOGIN_CONFIG_ID` and `META_APP_ID`.
3. **Permissions** (Instagram Login):
   `instagram_business_basic`, `instagram_business_manage_messages`,
   `instagram_business_manage_comments`, `instagram_business_manage_insights`.
   To publish trial reels, also `instagram_business_content_publish` with
   `INSTAGRAM_PUBLISHING=true` (see `docs/trial-reels.md`).
   For Unified login the configuration needs `instagram_basic`,
   `instagram_manage_messages`, `instagram_manage_comments`,
   `instagram_manage_insights` and `business_management`.
4. **OAuth redirect URI.** Instagram → Set up Instagram business login →
   Business login settings → OAuth redirect URIs, exactly:
   ```
   https://openreply.example.com/api/instagram/callback
   ```
   No trailing slash. (Unified login: the configuration's Redirect URL.)
5. **Webhook.** Instagram → Configure webhooks:
   - Callback URL: `https://openreply.example.com/api/webhook`
   - Verify token: your `WEBHOOK_VERIFY_TOKEN`
   - Click **Verify and save**. It succeeds only if the app is deployed and
     the token matches; the endpoint echoes `hub.challenge`. Check it yourself
     with:
     ```sh
     curl "https://openreply.example.com/api/webhook?hub.mode=subscribe&hub.verify_token=YOUR_TOKEN&hub.challenge=ok"
     # → ok
     ```
   - Subscribe to the fields **`comments`**, **`messages`**,
     **`messaging_postbacks`** (button taps: opening DM, "I'm following") and
     **`messaging_seen`** (read fallback). Payloads are signature-checked
     against `FACEBOOK_APP_SECRET` and `INSTAGRAM_APP_SECRET`; set both.
6. **Testers.** App roles → Roles → Instagram testers → add your Instagram
   username, then accept in the Instagram app: Settings → Apps and websites →
   Tester invites. Without accepting, login fails.
7. **Publish** the app (App Review is not required for accounts that have a
   role on the app). In Development mode Meta delivers only the dashboard's
   Test events, not real comments.

Accounts without a role on your app (clients, strangers) need Advanced Access
through App Review: see `META_APP_REVIEW.md`.

## 8. Connect an Instagram Business or Creator account

The account must be a **Professional** account (Business or Creator). Personal
accounts cannot use the messaging API.

1. In the Instagram app: Settings → Messages and story replies → Message
   controls → **Connected tools → Allow access to messages** = on.
2. If the account ever used ManyChat or another DM tool, follow
   "Migrating from ManyChat" in `docs/setup.md`; otherwise button taps fail.
3. In OpenReply: Settings → Connect Instagram → log in with the tester account
   → approve. The account appears in Settings, and OpenReply subscribes it to
   webhooks.

## 9. Testing

Always test from a **second** Instagram account: OpenReply ignores the
account's own comments.

**Comment automation**
1. Create a campaign on a recent post/reel with keyword `KI`, follow gate off.
2. From the second account, comment `KI` on that post.
3. Expect a DM within seconds. If nothing arrives: **Logs** in the dashboard
   (DM Logs), `/api/health`, then the `worker` container logs. If no webhook
   arrived at all, the 5-minute poller still picks the comment up. That
   points to the webhook subscription or app mode (§7.5, §7.7).

**DM automation**
1. In the same campaign enable "also reply when someone DMs these words".
2. From the second account send `KI` as a DM.
3. Expect the reply. Requires the `messages` webhook field.

**Follow verification** (see the audit in §15 for what Meta allows)
1. Enable *Require follow* on the campaign. Second account does **not** follow.
2. Comment `KI` → expect the follow prompt with the "I'm following" button.
3. Tap the button without following → after the re-checks (~20 s + 40 s by
   default), expect the prompt again.
4. Follow the account, tap again → expect the link.
5. Repeat via DM: a follower who DMs `KI` should get the link directly; a
   non-follower gets the prompt.

## 10. Backups

What to back up: the **database** and the **`ENCRYPTION_KEY`** (plus the
rest of the Environment tab). Redis only holds the in-flight queue; it is
persisted (AOF) but does not need off-site backup.

Container names follow `<compose app name>-<service>-1`. Find yours with
`docker ps --format '{{.Names}}' | grep postgres`.

**Manual dump** (on the Dokploy server):
```sh
PG=$(docker ps --format '{{.Names}}' | grep -- '-postgres-1$' | grep openreply)
docker exec "$PG" pg_dump -U openreply -d openreply -Fc > openreply-$(date +%F).dump
```

**Scheduled:** Dokploy → Compose service → **Volume Backups** → volume
`pgdata` to an S3 destination. A live-volume copy of Postgres is only
consistent if the container is stopped during the backup. Prefer a nightly
`pg_dump` from cron on the host, copied off-server:
```sh
0 3 * * * PG=$(docker ps --format '{{.Names}}' | grep -- '-postgres-1$' | grep openreply) && docker exec "$PG" pg_dump -U openreply -d openreply -Fc > /root/backups/openreply-$(date +\%F).dump
```

**Restore:**
```sh
# 1. Stop the app containers so nothing writes during the restore
docker stop $(docker ps --format '{{.Names}}' | grep openreply | grep -E -- '-(web|worker|cron)-1$')
# 2. Restore
docker exec -i "$PG" pg_restore -U openreply -d openreply --clean --if-exists --no-owner < openreply-YYYY-MM-DD.dump
# 3. Bring everything back
#    Dokploy → Compose service → Deploy (or Start)
```
The restored database needs the **same `ENCRYPTION_KEY`** it was written with.

## 11. Updating from upstream

```sh
git remote add upstream https://github.com/diwennee/openreply.git   # once
git fetch upstream
git checkout production
git merge upstream/main          # Dokploy files are separate, so conflicts are rare
npm ci && npm run typecheck && npm run lint && npm test
git push origin production
```

Before deploying: take a database dump (§10). Check whether the merge added
new migrations (`git diff --stat HEAD@{1} -- prisma/migrations`) or new
variables (`git diff HEAD@{1} -- .env.example`) and add those to Dokploy.
Then **Deploy** (or let Autodeploy do it). Migrations apply when `web` starts.

## 12. Rolling back a failed deployment

The code rolls back easily; the database does not, because migrations are not
reversed automatically.

1. Find the last good commit: `git log --oneline production`.
2. Point `production` back at it and push:
   ```sh
   git checkout production
   # an upstream update is a merge commit: undo it, keeping history
   git revert --no-edit -m 1 <merge-commit>
   git push origin production
   # or move the branch back outright:
   # git reset --hard <good-commit> && git push --force-with-lease origin production
   ```
3. Dokploy → **Deploy**.
4. If the failed version **applied a migration**, old code may not run on the
   new schema. Restore the dump taken before the update (§10), then deploy the
   old commit.

Volumes are never touched by deploys. Only **Delete** with "remove volumes"
ticked destroys data.

## 13. Changing the Postgres password later

`POSTGRES_PASSWORD` only takes effect when the data volume is first created.
To rotate it:
```sh
docker exec -it "$PG" psql -U openreply -d openreply -c "ALTER USER openreply PASSWORD 'NEW_HEX_PASSWORD';"
```
then update `POSTGRES_PASSWORD` in the Environment tab and Deploy.

## 14. Operational notes

- **Do not scale** `worker` or `cron`. Duplicate DMs are already prevented by
  deterministic job ids and per-comment database claims. A second worker would
  still run the comment poller twice, and a second cron would call every job
  twice.
- `web` health check is liveness only. Point an external uptime monitor at
  `/api/health`, which also reports worker, queue and Redis status.
- The worker gets 60 s to finish in-flight jobs on redeploy; queued and delayed
  jobs survive in Redis.

## 15. Follow-gate audit (official Meta API)

Status: audit only, nothing changed. This is what the code does today and what
Meta permits.

**How the app checks follow status:** `GET /{IGSID}?fields=is_user_follow_business`
(`lib/meta/client.ts`, `getUserFollowStatus`). It returns `true`, `false`, or
`null` when Meta returns an error or no field.

**Meta's rules (developers.facebook.com, Instagram Platform docs):**
- The profile API, including `is_user_follow_business`, works only after
  *user consent*: "set only when an Instagram user sends a message to your app
  user, or clicks an icebreaker or persistent menu". A commenter who has never
  messaged you gets the error "User consent is required to access user
  profile". The code's own production notes say a button tap also makes it
  readable; Meta's page does not list taps.
- Private reply to a comment: **one** message per comment, within **7 days**.
  Follow-ups only after the user responds, within 24 h of that response.
- There is **no webhook for new follows**. Delivery on follow always needs the
  user to act (tap or message) so the app can check again.
- `is_user_follow_business` can lag a brand-new follow by tens of seconds
  (hence the built-in re-checks).

**Comments (keyword on a Reel/post):**

| Desired behaviour | Today | Possible? |
| --- | --- | --- |
| Already following → link immediately | Checks at comment time; a commenter who never DMed you returns `null`, and `null` is treated as "not following" so they get the prompt | **Not possible** for first-time commenters: Meta returns no status before consent. Works only for people who have DMed you before |
| Not following → prompt + confirm button | Yes (`followcheck:` button) | Yes, uses the one private reply |
| Tap → verify → link | Yes, verified via API on tap | Yes: the tap opens a conversation |
| Still not following → ask again | Yes, after 2 delayed re-checks (20 s, 40 s), then re-prompt | Yes, inside the 24 h window |
| Unknown (`null`) distinguished from "not following" | **No**. On a tap, `null` **delivers the link** (fail-open, by design so real followers aren't trapped); only `false` re-prompts. Logs don't separate the two | Possible: code change needed |

**Incoming DMs (keyword sent as a DM):**

| Desired behaviour | Today | Possible? |
| --- | --- | --- |
| Already following → link immediately | Yes: a DM grants consent, so status is usually readable; `true` → link | Yes |
| Not following → prompt + button | Yes; `null` also gets the prompt (fail-closed) | Yes |
| Tap → verify → link / ask again | Same postback path as comments | Yes |
| Unknown vs not following | Same gap as above | Possible: code change needed |

**What would need to change (later, not done):**
1. Treat `null` on a tap as its own state: re-check, then send a distinct
   "couldn't verify, tap again" message (or deliver, as a per-campaign
   choice), instead of silently delivering.
2. Record `UNVERIFIABLE` separately from `NOT_FOLLOWING` in `OperationalEvent`
   / DM logs so the two can be counted.
3. Optional: make the first comment reply say "if you already follow, just tap
   the button", since the instant path is impossible for first-time
   commenters.
4. Unverified: the app subscribes each account to `comments` and `messages`
   only (`lib/meta/client.ts`, `subscribed_apps`). If button taps don't arrive
   on your app, add `messaging_postbacks` there.
