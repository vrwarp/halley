# Email requests

Staff email a shared Microsoft 365 mailbox (for example `halley@church.org`). The first email in
a thread starts a draft and Halley replies when it is ready to review. Every later email in that
thread waits behind a **Review** chip in the draft until someone who can edit it adds it. Email can
never publish: a person always publishes on the website after Google sign-in.

## Setting it up

Open **Admin → Email requests → Setup wizard** and follow the eight steps (about 30 minutes, once):

1. **Choose the mailbox**: the shared mailbox address, your church domains, and a *test mailbox*
   Halley must never be able to reach.
2. **Create Halley's certificate**: Halley generates a key pair on the NAS. Only the public
   `halley-mail.cer` is downloaded; the private key never leaves `data/email/`.
3. **Run `setup-mail.ps1`**: download the prefilled script from the wizard (the same script is in
   `scripts/setup-mail.ps1`) and run it in PowerShell 7 as a Microsoft 365 admin:

   ```powershell
   ./setup-mail.ps1 -Mailbox halley@church.org -CanaryMailbox office@church.org -CertificatePath ./halley-mail.cer
   ```

   It is safe to run again at any time. It creates the shared mailbox and the Entra app, uploads the
   certificate (keeping older ones), grants `Mail.ReadWrite` + `Mail.Send` **only on the Halley
   mailbox** (Exchange RBAC for Applications, scoped by the mailbox's object id), checks that the app
   has no tenant-wide Mail permissions, proves the test mailbox is denied, turns on
   `RejectDirectSend`, and reports Full Access holders and inbox rules. Paste the Tenant ID and App
   (client) ID it prints into the wizard.
4. **Test & activate**: Halley signs in with the new certificate; only if that works does it
   replace the old one. Permission changes can take up to 2 hours to apply in Microsoft 365.
5. **Instant delivery (optional)**: Microsoft Graph change notifications to
   `https://<your Halley>/api/email/notifications`. Needs `HALLEY_PUBLIC_URL` to be `https://` and
   reachable from the internet. Halley still checks the mailbox every 5 minutes (every minute without
   push), so nothing is lost if a notification is.
6. **Heartbeat (optional)**: a healthchecks.io / Uptime Kuma URL Halley pings after every healthy
   mailbox check, so you hear about failures even when the mailbox or the NAS is what broke.
7. **Staff editors**: people (for example the pastor and the office manager) who can take over,
   edit and publish any draft, and handle the held mail. Admins already are.
8. **Dry run, then switch on**: in dry run Halley checks every email and records what it would do
   (Email log → "Why?") without creating drafts or sending anything.

## How each email is handled

| Email | What happens |
|---|---|
| Staff or editor, new email | A draft owned by the sender. Halley gets the whole email (quoted/forwarded text labelled as other people's content). Replies go to the sender and Halley users on To/Cc. |
| Any reply in a Halley thread | Pending on the thread's newest draft: the agent does not see it until someone taps **Review** and adds it. Adding to a published draft starts a follow-up from the live site; the owner stays the same. |
| Unknown sender, not in a thread | Held for staff editors (daily digest). Claim it (for yourself or someone else) or dismiss it. |
| Claims to be staff but fails verification | Held and labelled; can only be claimed *as yourself*. |
| Auto-replies, bounces, bulk mail | Dropped and logged. |
| Landed in Junk | Acted on only if it is verified staff mail or a reply in a Halley thread. |

Sender checks: mail from your own domains must prove it was sent by a signed-in user of **your**
tenant (`X-MS-Exchange-Organization-AuthAs: Internal` + your tenant id). Other domains need the
topmost `Authentication-Results` header (added by Microsoft on arrival) to show `dmarc=pass` and
`compauth=pass`. Every message is checked, including follow-ups.

## Ownership

- The verified sender owns a draft started by email.
- Staff editors can take over any draft (spend, persona and credit move to them); the original
  owner keeps editing but only the owner or a staff editor can publish.
- To hand something off, Cc the person: Halley users on Cc get the status replies, and staff
  editors get a **Take over** link.

## Checking real mail before going live (Phase 0)

Before turning email on, check how Halley reads mail from your own tenant and devices. You don't
need the mailbox set up for this. Save a few messages as `.eml`:

- **Outlook:** open the message, File › Save As (desktop) or ⋯ › Download (web).
- **Gmail:** open the message, ⋮ › Download message.
- **iPhone:** reply from the iPhone to a message in Outlook, then save that reply from Outlook.
  Include one with a photo taken by the Camera app (HEIC).

Send a new request, a reply, a reply-all that adds someone, and a forward from each. Put the files in
one folder and run:

```
pnpm --filter @halley/control-plane email:check ./saved-mail \
  --tenant <tenant GUID> --domains church.org --users office@church.org,pastor@church.org
```

For each file it prints the verdict and the reasons (the same trace as **Why?** in the admin log),
whether a reply links to an earlier saved message, the split between request and quoted text, and
how each attachment would be handled. Expect staff mail sent inside the tenant to show "verified
editor", Gmail to show "authenticated outsider" (or "verified editor" for a registered alias), and
every reply to link. Anything else is a finding: send the file (or the anonymised copy from Admin ›
Email › Log) so it can become a test in `packages/control-plane/test/fixtures/real-mail/`.

## Running it

- **Health**: Admin → Email requests → Health, and `/api/health/doctor` (`email` section: handoff
  facts, last healthy check, oldest waiting email, held / pending / Junk counts, warnings).
- **Certificate expiry**: reminders 30 and 7 days before; rotate with wizard steps 2–4 (no restart).
  The certificate key is not meant to be backed up; if it is lost, rotate (about 10 minutes).
- **Kill switch**: set the mode to Off. Mail waits in the mailbox until you switch back on.
- **Retention**: email content (on the NAS and the Microsoft 365 copies) is deleted after 90 days;
  held or pending mail nobody acted on after 30 days; dismissed mail immediately. "Delete now" is
  on every Email log row.
- **Testing without a tenant**: set `HALLEY_MAIL_FIXTURES_DIR` to read `.eml` files from a folder.
  "Save as test fixture" on an Email log row exports an anonymised copy of a real message.

## Extras

- **Status tags** in subjects (`[Halley: Ready]`, `[Halley: Question]`, `[Halley: No change]`,
  `[Halley: Couldn't run]`, `[Halley: Live]`, `[Halley: Waiting]`) for mail rules.
- **Now live** email to the requester when someone else publishes, with a link to undo.
- **Scheduled follow-ups**: on a published draft, *Schedule follow-up* (for example "take the
  snow-day banner down on Thursday"). At that time Halley prepares the draft and emails you.
- **Voice memos**: audio attachments are transcribed when an OpenAI-compatible transcription URL is
  set (Settings; key in `HALLEY_TRANSCRIBE_API_KEY`, none needed for a local Whisper server).
- **Standing instructions** (Settings): optional text added to every email request.
- **Weekly "What went live"** email to chosen users, the **ledger CSV**, an optional **monthly
  budget** alert at 80%, a **daily test-mailbox check**, and a **round-trip self-test**.
