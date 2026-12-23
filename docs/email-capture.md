# Email capture with a file

A campaign can collect email addresses by DM and email each person a message
with a file attached, for example a PDF guide.

## How it works

1. Someone comments (or DMs) a keyword and gets the campaign's DM. Write that DM
   so it asks for their address: "Reply with your email and I'll send the guide."
2. They reply with an address. Any message containing one counts, such as
   "sure, it's ana@example.com".
3. OpenReply saves the address under **Leads**, emails them the campaign's
   subject and text with the file attached, and sends a confirmation DM.

The reply is matched to the most recent campaign with email capture on that
sent this person a DM in the last 7 days, on the same Instagram account. A
message with an address from anyone else is handled as a normal DM.

## Setting it up

In the campaign builder, turn on **an email with a file** and fill in:

- **Email subject** and **Email text**. `{username}` inserts the person's
  Instagram handle. Left blank, a short default is used.
- **File**. Optional, up to 4 MB: PDF, EPUB, Office documents, TXT, CSV, PNG,
  JPG, GIF, WebP, MP3 or ZIP. It is uploaded when you save the campaign. Without
  a file, the email is sent with the text only, which suits a download link.
- **DM after the email is sent**. Left blank: "Sent! Check your inbox (and the
  spam folder, just in case) 📬".

An MCP client with a write key can set the same fields with `create_campaign`
and attach the file from a download link with `attach_campaign_file`; see
[integrations](integrations.md).

Requirements:

- Email must be configured: `EMAIL_SERVER` (SMTP) or `RESEND_API_KEY`, plus
  `EMAIL_FROM`. These are the same settings sign-in uses, and the worker needs
  them too, since it sends the emails. `LEAD_EMAIL_FROM` sets a different
  sender for these emails; it must be an address your mail server may send as.
- The `messages` webhook field must be subscribed, as for DM keyword triggers.
- Apply the database migration (`npm run db:migrate`) and restart both the web
  app and the worker.

## Leads

**Leads** lists every collected address with the Instagram handle, campaign and
whether the email went out, and exports them as CSV. Owners and admins can
delete a lead, for instance when someone asks to be removed.

## Limits

- One lead per person per campaign. A second, different address replaces the
  first and is emailed once; after that, further addresses are ignored. This
  stops the DM being used to mail arbitrary addresses.
- If the email cannot be sent, the lead shows as failed with the reason and the
  job is retried up to three times.
- The file is stored in the database. Duplicating a campaign copies its email
  settings but not its file.
- You are responsible for having a lawful basis to email these people. Say in
  the DM what you will send, and do not add the addresses to a mailing list
  without their consent.
