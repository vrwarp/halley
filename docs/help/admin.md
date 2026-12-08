---
topic: admin
title: Admin settings
summary: Admin-only page: who can sign in, access levels, daily AI budget, AI models, email requests setup, Optimize Astro advisor, all sessions, diagnostics.
sources:
  - packages/web/src/pages/AdminPage.tsx
  - packages/web/src/components/AdminModelsPanel.tsx
  - packages/web/src/components/AdminSessionsPanel.tsx
  - packages/web/src/components/EmailAdminPanel.tsx
  - packages/web/src/components/OptimizeAstroPanel.tsx
  - packages/web/src/components/DebugTraceDrawer.tsx
  - packages/web/src/components/AccountMenu.tsx
  - packages/control-plane/src/routes/admin.ts
  - packages/control-plane/src/routes/email.ts
  - packages/control-plane/src/db.ts
  - docs/email-intake.md
---

# Admin settings

**Everything here is visible to admins only.** Non-admins do not see the **Admin** button or these settings; ask your site admin to make the change. (One exception: **Diagnostics (for support)**, near the end, is available to anyone inside a draft.)

## Getting there

- Dashboard → **Admin** in the top bar (wide screens), or account menu (your initials) → **Admin & team**. **Optimize Astro** in that menu opens the same page at the optimizer and runs a first scan if there is none.
- The page, **Admin, Readiness & Access Control**, is one long scroll: Optimize Astro, AI Models & Providers, Allowed People & Domains, Team Access Levels, Daily AI Spend & Budget, Email requests, All Sessions.
- The page has no control for making someone an admin; whoever runs the Halley server sets that.

## Optimize Astro

The **Halley Readiness & Publish Speed Advisor** checks how well the site is built for Halley: how much text can be edited by click-and-type, how easily the AI can change things, and how fast publishing is.

- **Scan Astro site now** / **Scan Astro site ($0)** runs a free scan of the live site; later the button reads **Re-scan live branch**.
- **Readiness Score** out of 100: **Halley-Optimized** (90+), **Good — Quick Wins Available** (75–89) or **Needs Optimization**, with the change since the last scan.
- **$0 Inline-Editable Copy**: the share of text blocks editable directly, and how many "avoidable locked" ones could be made editable.
- **5-Pillar Breakdown**: **$0 Inline Editability**, **Haiku Context & Hops**, **Source Mapping & Islands**, **Guardrails & Schemas**, **Build, Assets & CI Speed**.
- **Optional: Deep AI Architecture Review**: a paid, deeper look. **Estimate cost** shows the estimate and a hard ceiling; then **Run Deep AI Review (~$X)** or **Cancel**. Later: **Re-run AI review…**.

### Suggestions

Filter the list with **All (N)** or a pillar button. Each suggestion has a severity (high, medium, low), the files involved, and a tag:

- **$0 Instant Pre-Pass**: a mechanical fix (for example converting large images) with no AI cost.
- **AI Refactor**: Halley's AI restructures part of the site; uses AI budget.
- **Deep AI**: came from the Deep AI review.
- **GitHub Workflow (Branch or Manual Copy)**: a change to the site's publishing automation. Halley never applies these itself, so there is no checkbox. Use **View Recommended YAML**, **Copy YAML**, **Edit on GitHub** or **Create branch**; after **Create branch** you get **Open pull request on GitHub**: "Halley does not open or merge it."

To apply: tick suggestions (**Select $0 quick wins (N)** ticks all free fixes; **Clear (N)** unticks). A bar appears, **Ready to create Optimization Draft (N selected)**. With AI refactors ticked, pick the **Refactor model**: the stronger one (**Recommended**) or the everyday one (**Standard**). Click **Create Optimization Draft (N)**. It opens an ordinary draft; nothing is live until you review and publish it. A **Batching tip** suggests 3–5 AI refactors per draft. With nothing to fix you see **No optimization issues detected!**

## AI Models & Providers (model switcher)

"Changes apply immediately to active sessions."

- Badges: **Anthropic: Ready / Not configured**, **OpenCode Go: Ready / Not configured**, and **Using .env defaults** or **Admin override active**.
- **Chat & Editing Model** and **Chat Thinking** (**Off**, **Low**, **Medium**, **High**): the everyday model and how much it reasons first.
- **Conflict Resolution Model**: used when a draft must be reconciled with changes published by someone else.
- **Escalation / Advanced Model** and **Escalation Thinking**: the stronger model for harder jobs.
- Models under a provider marked **(API key not configured)** are greyed out; the server owner must add that key.
- **Save & Apply Live** → "Saved model settings and pushed live to running sessions." Nobody needs to reopen their draft.
- **Refresh Go Models** re-fetches the OpenCode Go list (also the fix for **"Using fallback OpenCode Go model list."**).
- **Reset to .env defaults** (only while an override is active) returns to the server's built-in choices.
- Saving fails with a red message if the provider has no key or the model "is not a vision-enabled model in the active catalog" (Halley needs models that can read screenshots).

## Allowed People & Domains

"Anyone signing in with Google must match an allowed email or domain."

- Pick **Email** or **Google Domain**, type it, pick the starting level (**Editor · Can publish** or **Contributor · Propose only**), click **Add**.
- The bin icon removes an entry. Anyone who no longer matches an entry is signed out and cannot return.
- This is the fix for someone who sees "doesn't have editor access yet" when signing in.

## Team Access Levels

Everyone who has signed in, each with a drop-down:

- **Contributor · Propose only**: "Proposes changes · Cannot publish or view others' unpublished drafts".
- **Editor · Can publish**: "Can publish edits & review contributor proposals".
- **Staff Editor · All drafts**: "Can edit, take over, and publish any team draft".
- Admins show **Admin · Full access**, with no drop-down.

## Daily AI Spend & Budget

- **Default cap ($/day)**: each person's daily AI allowance in US dollars. Edit and **Save**; it applies to everyone.
- Each person who used AI today is listed with **Today: $X · Extra granted: $Y**. **Grant +$10 today** adds 10 dollars for that person, today only.
- Chips underneath break today's spend down by purpose.
- At the limit a person sees **Daily AI budget reached**: "Ask an admin to grant extra allowance to keep sending requests."

## Email requests

Staff email a shared Microsoft 365 mailbox to start drafts. "The first email in a thread starts a draft, later emails wait for review. Email can never publish." The badge shows **On**, **Dry run** or **Off**; problems appear in an amber box. Tabs:

- **Setup wizard**: "About 30 minutes, once. You need a Microsoft 365 admin account and a computer with PowerShell 7."
  1. **Choose the mailbox**: **Halley mailbox**, **Church domains**, **Test mailbox (must stay unreachable)**; **Save**.
  2. **Create Halley's certificate**: **Create certificate**, then **Download halley-mail.cer**.
  3. **Run setup-mail.ps1 in Microsoft 365**: **Download setup-mail.ps1 (prefilled)**, run the command shown, paste **Tenant ID** and **App (client) ID**, **Save IDs**. **Check setup report** verifies the report file the script writes.
  4. **Test & activate**: **Test & activate certificate**, **Test connection**. Microsoft changes "can take up to 2 hours to apply".
  5. **Instant delivery (push notifications)**, optional: **Use push notifications**. Without it Halley checks the mailbox every minute.
  6. **Choose staff editors**.
  7. **Dry run, then switch on**: **Start dry run** (Halley records what it would do but creates and sends nothing), **Send a self-test**, **Switch on**, **Turn off**. Greyed out until step 4 succeeds.
- **Health**: **Check mailbox now**, **Send a self-test**, **What went live (CSV)**, plus **Handoff facts** (IDs, certificate expiry, alert recipients) and **Live** (last healthy check, oldest waiting email, last error).
- **Held mail (N)**: mail Halley did not act on (unknown senders, failed verification). **Claim** for yourself or a teammate to start a draft, or **Dismiss**.
- **Email log**: every email and its **Outcome**. **Why?** shows the reasoning, with **Open draft**, **Save as test fixture**, **Delete now**.
- **Diagnostics**: Halley's activity with Microsoft 365 (**All events**, **Warnings and errors**, **Errors only**), **Refresh**, **Download diagnostics** for support (no message text or keys).
- **People**: **Staff editors** tick-boxes and **Other addresses people email from**. An added address "stays pending until that person confirms it in Halley while signed in".
- **Settings**: **New drafts by email per person per day**, **Monthly AI budget, USD (0 = no alert)**, **Daily digest hour (UTC)**, **Church time zone**, and **Standing instructions for email requests**: optional notes applied to every emailed request (example shown: "The weekly bulletin PDF replaces public/bulletin.pdf."). **Save settings**.

## All Sessions

- **Active Workspaces**: unfinished drafts with status (running, sleeping, starting, error), owner and last activity. Running ones have **Sleep**, which pauses the draft to free resources; nothing is lost and it wakes when opened.
- **Published History**: the five newest; **Show all N published sessions** expands.
- Click a title to open it. The **⋯** menu: **Open session**, **View PR #N** (that publish's record on GitHub), **Copy branch name** (the draft's internal name on GitHub, for a developer), **Delete session…**.
- **Delete session?** permanently removes the draft and its files. "Published changes on your live site won't be affected."

## Diagnostics (for support)

In any draft, **More draft actions** → **Diagnostics (for support)** opens **Agent Debug Trace**: everything asked, done and answered in that draft, plus the model and cost so far.

- Filters: **All**, **Prompts**, **Tools**, **Responses**, **Errors**; **System prompt** shows Halley's instructions.
- **Refresh** reloads; **.json** downloads the record to send to support.
- **"Couldn't load debug trace"**: the draft's preview could not be reached; reopen the draft and retry.

## Common questions

**A new volunteer can't sign in.** Add their Google email or your domain under **Allowed People & Domains**.

**How do I let someone publish?** **Team Access Levels** → change them to **Editor · Can publish**.

**Someone hit "Daily AI budget reached".** Click **Grant +$10 today** beside their name, or raise **Default cap ($/day)**.

**Things feel slow with many drafts open.** In **All Sessions**, **Sleep** running drafts nobody is using.

**Why is there no checkbox on a GitHub Workflow suggestion?** Halley does not change publishing automation itself. Use **Create branch** or **Copy YAML** and have a developer finish it on GitHub.

**Does the Optimize scan cost money?** No. Only the Deep AI review and **AI Refactor** suggestions use AI budget.

**Emails aren't creating drafts.** Check the badge is **On**, not **Dry run** or **Off**, then look at **Email log → Why?** and **Held mail**.

**Can I make someone an admin here?** No; the person who runs the Halley server does that.

## Technical notes (only for users who ask)

- Admins named in the server configuration can always sign in, even with an empty allow list.
- A person's first access level comes from the allow-list entry they matched at first sign-in.
- Model overrides are stored on the server; ".env defaults" are the server's environment-file values.
- Server health and "doctor" checks exist as web addresses for the server operator but are not shown on the Admin page.
- The daily cap defaults to $10 per person.
