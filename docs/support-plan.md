# Plan: Halley support (a guided check that still works when things are broken)

Status: proposal, revision 3. Nothing here is built yet.

- Revision 1 (a support chatbot with tools) was reviewed by six personas and a security, privacy
  and product critic.
- Revision 2 (a guided check, plus the owner's logs, telemetry and replay) was reviewed by the
  critic, the author-maintainer, the church tech admin and the volunteer.
- This revision folds in both rounds, see "Gap to resolution". A seventh persona, the repository
  maintainer, joins the next round.

## Why

The self-improvement feature (level `full`: an AI developer and a second "improved" copy of
Halley) cost two containers and ~8 GB on a real install, stalled on model catalogs and quotas,
and failed behind "Something went wrong" while the cause sat in a container log. It is removed.

What people need, in the reviewers' words:

- **Dana** (volunteer, phone, 9:40pm): "Is it my fault? Is my work safe?" Help that appears by
  itself when a spinner never stops. Marcus told without her texting him, and knowing he got it.
- **Marcus** (editor, Friday 11:50): the cause on the screen where it failed, with the fix button
  next to it.
- **Sam** (admin, two hours a week): a status page that works when the AI and even sign-in do
  not; being told when something breaks instead of finding out from Marcus; help with updates,
  which is when installs break.
- **The author-maintainer**: request ids and honest errors fix nine bugs in ten; facts captured
  by code; no new long-lived machinery for an install base of one or two churches.
- **Helen, Priya**: nothing personal leaves the church; a plain monthly cost (zero); off switches.
- **The owner**: logs and telemetry that reach the developer, and a replay of what happened.

Support is therefore **not a chatbot**. It is honest errors everywhere, a guided check with
deterministic probes, an admin status page with alerts, and an evidence package the developer
can read and replay. No AI model is involved anywhere in it.

## Principles

1. **Diagnosis by code.** Every check is a deterministic probe with its own timeout; results are
   facts, never guesses.
2. **Fix errors at the source.** Every "Something went wrong" becomes one honest sentence with an
   error code, a request id, the obvious button and **Copy details**. An inventory of call sites
   is tracked to zero.
3. **Works when things are broken.** Each part needs as little else as possible (see "Degraded
   modes").
4. **Nothing acts on its own.** Only the app's own buttons, pressed by the person.
5. **Nothing personal leaves the install.** What may leave is designed to be non-personal (codes,
   templates, relative times, coarse device class), not scrubbed after the fact. Church
   membership is special-category data (GDPR Art. 9); this is treated accordingly.
6. **No new running cost, no new credential required, no new container.**

## The error-code catalog

One file in `packages/shared` (`support-codes.ts`), owned by the repository maintainer: every
user-facing error has a stable code (`E_UPLOAD_TOO_LARGE`, `E_WORKSPACE_START_TIMEOUT`,
`E_PUBLISH_LINK_CHECK`, …), a plain sentence, the fix buttons that apply and, where known, a
workaround. Codes never change meaning; retired codes are never reused. Signatures,
the storyboard, the synthesized replay and the help documents all key on these codes. A test
fails when a code is used that is not in the catalog, or when a catalog sentence interpolates a
value that is not on a short allowlist (counts, sizes, durations).

## What the person sees

### Honest errors (everywhere)

Each error shows its sentence, the fix button(s), and two small links: **Get help with this** and
**Copy details** (code, request id, versions, time; nothing else). Example (upload): "The photo is
larger than 20 MB, the most Halley accepts. Make it smaller or choose another." (`E_UPLOAD_TOO_LARGE`).

### Stalls get help by themselves

A spinner or "Starting…" that runs longer than its expected time (per operation, from the catalog:
upload 30 s, draft start 90 s, publish step per step) turns into: "This is taking longer than it
should. **Keep waiting** / **Get help with this**." Dana's most common failure has no error to tap;
this covers it.

### The guided check

Opened from an error, a stall, the account menu (**Get help**) or the app's crash screen.

1. **What were you doing?** Skipped when opened from an error or stall. Otherwise one tap: editing
   a page, adding a photo or file, sending for review, publishing, signing in, opening a draft,
   something else.
2. **Checking…** (about 10 seconds), a short list filling in. Details are folded away; the person
   does not have to read them.
3. **The answer, always these two lines first:**
   - **Is it you?** "This is not something you did." / "This looks like a setting on your church's
     Halley." / "Nothing wrong found."
   - **Is your work safe?** From the **server's** last confirmed save of the draft, never from the
     browser: "Your changes to *Retreat* are saved on the server (9:38pm)." When the server cannot
     confirm (unreachable, workspace down): "Halley can't check right now whether your last changes
     were saved. Don't close this page." Never a guess.
4. **What you can do now:** the catalog's fix buttons for what failed, with their usual
   confirmation, and the workaround when there is one ("You can still send the page for review
   without the photo"). A known limitation is said now.
5. **Tell my editor** (contributors) / **Tell my admin**: one tap. An optional note box ("anything
   they should know, like a deadline?") and an optional one-tap question; sending never waits for
   either. Then: "Marcus has been told." The report in **My reports** shows **Seen by Marcus** once
   he opens it.

Before sending, one plain line says what goes with it: "What you were doing, Halley's checks, and
a list of the steps in Halley before the problem (no words you typed, no pages, no photos). Your
admin may pass the technical part, never your note, to the people who make Halley."

### Requests about the website

No fault found and the person was editing content: **Ask the draft's assistant** pre-fills its
message box; the person presses Send.

## What editors and admins get

- **The report** (Improvements → Reports, and by email when email is set up): what the person was
  doing, their note, the check results, the storyboard. Editors see the person's report and check
  results; **only admins** see server log lines and telemetry. Buttons: **Reply to them**, **Mark
  solved**; for admins also **Download the details** and **Prepare a GitHub issue**.
- **Reminders**: a report not opened in 3 days is sent again to all admins; after 7 days the
  reporter is told plainly ("No one has looked at this yet; you might ask Marcus directly").

## Admin → Status (no AI; works without sign-in through a break-glass token)

The page Sam opens first. Plain text that can be copied, times with their time zone.

- **Each part**, ✓/✗ **with "since"**: control plane, each workspace host (running, uptime,
  restart count, image tag, memory against the host's total), the model service (key accepted,
  catalog has the configured models, budget), GitHub (credential works, rate limit), email,
  the database, **free disk** on each volume Halley writes (and how much reports and logs use).
  "✗ GitHub since Tue 14:02, 37 failures".
- **Configuration**: every setting Halley expects, by name: set, missing or rejected, with where
  to fix it ("the AI service rejected `ANTHROPIC_API_KEY`; change it in `.env` and restart"). No
  values.
- **Last successes**: last publish, last sign-in, last draft start.
- **Recent errors**: log lines filtered by component and level, request id, time zone.
  **Download logs** (exists).
- **Version and updates**: the running version, image tag and commit; the newest release and its
  notes (from the project's public releases, read without credentials, can be switched off); for
  each release between: whether it needs new settings, whether it changes the database, and how
  to go back (the previous tag, and the backup taken by `scripts/update.sh`).
- **Break-glass access** for when sign-in is what is broken: `HALLEY_STATUS_TOKEN` in `.env`;
  `/status?token=…` shows this page read-only, without sign-in, rate-limited, and logged. Empty by
  default: then only signed-in admins can see it.

**Alerts** (push, not pull): when a check stays ✗ for 15 minutes, admins are emailed once (if
email is set up), and a red banner shows on every admin's dashboard until it clears. The compose
files get a Docker **healthcheck** for each service, so Synology Container Manager and `docker ps`
show "unhealthy" even when nobody opens Halley.

**The runbook** (`docs/runbook.md`, linked from Status and from the server-down page): what to
check when Halley does not answer, the four commands, which container's logs to read, disk-full,
restart loops, and going back to the previous tag. Written for Container Manager and for SSH.

## Degraded modes

| What is broken | What still works |
|---|---|
| The React app crashes or will not load | `/support`, a small **server-rendered** page (no React, no Service Worker), runs browser checks and server checks and sends reports. The crash screen links to it. |
| The server does not answer, or the reverse proxy returns 502/503/504 | The existing Service Worker (`halley-preview-sw.js`) already serves `offline.html` when offline. It also serves it on a 502/503/504 navigation response, and the page says: "Halley's server is not answering. It is not you. Your work saved before this is safe on the server." It offers **Copy a message for your admin**: a fixed template with check results, app version and relative times; no ids, hosts or IPs; shown before copying. Only for people whose browser has the Service Worker, which is anyone who has used Halley over HTTPS. |
| Signed out, cannot sign in | `/support` without a session runs browser checks and shows up/down only (no version, no components). After a failed sign-in, the sign-in page itself says why, to that person only ("this Google account is not on your church's list; ask your admin" vs "Halley's sign-in is not answering"). |
| A draft's workspace will not start | The draft check says so, the safe-work line comes from the server's last save, **Try again**, and the report carries the workspace's error code. |
| The model is down | Nothing in support uses it. Status names the setting. |
| GitHub is down / the token is wrong | Reports still reach admins in Halley. |
| Email is not set up or down | Reports, reminders and alerts appear in Halley (dashboard count and banner). |
| The host itself (disk full, restart loop, bad update) | Docker healthchecks, the runbook, Status's disk and restart figures, and the update section. Support cannot fix a dead host; it makes it visible sooner. |

## The evidence

All captured by code. Stored per tab in memory and `sessionStorage` (survives a crash or reload,
cleared on sign-out and tab close), at most 200 entries or 30 minutes. An admin can switch
collection off for the whole install.

- **Steps**: route templates (`/drafts/:id/pages/:path`), never URLs; presses of controls that
  carry a `data-support-key` from the catalog (added to the screens of the journeys first, more
  over time); error and stall codes; failed requests to Halley (method, route template, status,
  error code); uncaught errors as type + hash of the normalised message + build sha (source maps
  on the developer's side), never the message text.
- **Telemetry, coarse**: relative times (seconds since the first step), the slowest and failed
  requests' durations, WebSocket drops and reconnects, workspace and preview start times, Service
  Worker version, device class (phone, tablet, computer) and browser family. No screen size, no
  network type, no wall-clock times.
- **Server side**, attached by the server only for request ids it recorded **for this person's own
  session** in the time window (never trusting ids sent by the browser): the control plane's and
  the workspace runner's log entries for those requests. **Full lines stay on the admin's report
  page.** What may leave the install is a fixed schema: component, level, error code, route
  template, status, duration, request id, counts, relative first and last seen. No message text,
  no runner output, no CI output, no stack values.
- **Versions**: server, app and runner commits.
- **The person's note**: shown to editors and admins, never leaves the install.

No screenshots. No screen recording.

## Replay

- **Low fidelity, the storyboard**: the steps and telemetry rendered as a numbered timeline in
  words, from codes and templates only: "1. Editor (draft A). 2. Pressed **Replace image**.
  3. Upload request failed after 40 s (500, `E_UPLOAD_STORAGE`). 4. Message: upload failed.
  5. Pressed **Try again**. 6. Failed again." On the report page, and in the bundle as text.
- **Medium fidelity, a synthesized replay**: on the developer's machine, a development-only page
  of the web app (`/__replay`, present only in development builds) loads a bundle and **re-renders
  Halley's own screens** from the route templates, support keys, state and error codes, filled with
  **made-up example data** (a draft called "Example page", placeholder images). It steps through
  the storyboard on the real components: the right screen, the button pressed, the spinner, the
  error message as the catalog words it, the timings. Nothing from the church is in it, by
  construction, because nothing from the church is in the bundle. The page accepts only bundles
  that pass the schema, ignores anything else, and has no network access to the install.

There is no DOM recording: it would capture everything and then have to remove things, and a
masking bug would be a privacy incident.

## Passing it to the developer

- **The bundle**: a `.tar.gz` holding `bundle.json` (`schema_version`, versions, install id,
  steps, telemetry, allowlisted log fields, check results, storyboard text) and `storyboard.txt`.
  Readable with `tar`, `less` and `jq`; replayable with `/__replay`.
- **It stays in the install.** On the report page an admin can view it part by part, remove parts,
  and **Download the details**. The download is built from exactly the bytes shown; its SHA-256
  and part list are shown and written to the activity log.
- **Optional encryption** for sending it on: to a recipient key the admin sets explicitly
  (`HALLEY_SUPPORT_RECIPIENT_KEYS`, age public keys, one or more, e.g. the developer's working key
  and his offline backup; empty by default, no key shipped in the image). The download screen shows
  "Encrypted for: *name* (fingerprint …)". Each key has an id in the bundle header.
- **Transport**: none built in. The GitHub issue (below) carries the bundle id; when the developer
  asks for it, the admin sends the file by whatever channel they already use. No bundle is ever
  stored in a git branch or an issue body.
- **Consent**: the reporter's send screen says an admin may pass the technical part on (see "The
  guided check"); their note never leaves.
- **The developer's side** (`docs/support-bundles.md`, published): bundles kept at most 90 days,
  deleted on request by bundle id, stored on an encrypted disk, not pasted into third-party AI tools
  except as the non-personal schema it is.

## Leaving the install: GitHub issues

Optional, off by default, admins only, per report.

- **Destination**, chosen per issue by the admin: the install's own repository (private by
  default; for a church that tracks its own problems) or the project's repository
  (`HALLEY_FEEDBACK_UPSTREAM`, for example `vrwarp/halley`), where the developer reads it.
- **Credential**: `HALLEY_FEEDBACK_GITHUB_TOKEN`, a fine-grained token limited to Issues: read and
  write on the chosen repositories, separate from the publishing credential. Status checks: the
  token works; its scopes are exactly that; it is not the publishing token; the own repository is
  private; its expiry date, with an alert two weeks before. The docs say to create it under a
  church-owned GitHub organisation, not a personal account.
- **The issue text** is built by code from a fixed template and contains no logs, no steps
  beyond their codes, no telemetry, no free text: title (area + code), versions, signature, the
  failing checks and codes, the number of reports and installs, device class and browser family,
  and the bundle id. The admin sees the exact final markdown before **Open issue**. No AI writes
  any part of it.
- **Gate**: only reports with a failure code or uncaught error, or that an admin marks as a bug.
- **Duplicates**: by signature (error code + route template + status, or check code) and version;
  proposed, never merged automatically; adding to one is reviewed like a new one.
- **After**: the report shows the issue's state and closing reason. Comments are not relayed.

The repository side (labels, an issue form for these reports, triage) is the repository
maintainer's to define; see open questions.

## Security rules

- Support's endpoints are ordinary authenticated API routes with **per-role field lists**,
  table-tested: editors never get log lines, telemetry, or content (checkpoint messages, error
  excerpts) of drafts that are not theirs.
- Probes are `POST` with CSRF protection, rate-limited per person and per IP; unauthenticated
  `/support` runs no outbound probes and accepts no reports.
- Fix buttons in support call the same endpoints as elsewhere; the server enforces every condition
  the UI shows (audited, one test per button).
- Logs: tokens, query strings, emails, internal hostnames and private IPs are stripped when written.
- Report emails are plain text, escaped.
- **The site preview is on the app's own origin** (`/p/<draft>/…`, an iframe without a sandbox).
  Code in a church's site, including AI-written code, can therefore read the app's storage
  (the evidence buffer included) and call the API as the signed-in person. This predates support
  and is a **must-fix of its own**: serve previews from a separate origin (or at least a sandboxed
  iframe without `allow-same-origin`). Until then, the evidence buffer holds nothing that is not
  already visible to that page.
- Every support action, bundle download (with its hash) and GitHub write is in the activity log.

## Cost

Nothing to run: no model calls, no new service. The one paid-for thing that could change is none.

## Phases

0. **Remove level `full`.** Tag a release. Delete the developer package, the canary launcher,
   draft moves, the routing driver, `/next/`, the improved-version UI (switch, invitations, What
   changed, labels), canary admin, snapshots, their tests, docs and compose services and
   settings. Keep: reports (filing, threads, My reports, on-behalf, email intake), uploads,
   answer links, the privacy scan if still used, the activity log. **Removal note** for installs:
   which containers, images, volumes and network go; the `COMPOSE_PROFILES` and `.env` keys to
   delete; the `/next/` proxy entry; whether anything in those volumes matters (no: moved drafts'
   work is on their branches; reports live in the main database); a backup step; copy-paste
   commands and the same in Container Manager; how to check; memory and disk freed; what happens
   if skipped (the old containers keep running and should be stopped; the new version ignores
   them); the version where this happens; how to go back.
1. **Honest errors and Status.** The error-code catalog; structured logs with request ids,
   scrubbed when written; honest errors with **Copy details** on upload, draft start, publish and
   sign-in first, then the inventory to zero; stall detection; Admin → Status with break-glass
   access, alerts, healthchecks, the update section; the runbook; the Service Worker's
   502/503/504 fallback page.
2. **The guided check and reports.** Entry points, `/support` (server-rendered), the checks,
   **Tell my editor/admin** with note, seen state, reminders, the evidence buffer and coarse
   telemetry, server-side log entries by the person's own request ids, the storyboard, the report
   page with per-role fields, **Download the details** (plain and optionally encrypted).
3. **Passing it on.** The synthesized replay (`/__replay`), GitHub issues (destination, token
   checks, template, gate, signatures), `docs/support-bundles.md`.

Each phase ships on its own and updates `docs/help/` for everything people see.

Not planned: a chatbot, model use anywhere in support, DOM or screen recording, screenshots,
bundles in git or issue bodies, relaying GitHub comments, a monthly digest.

## Testing

- Unit tests: each check (answers, times out, "did not answer"); the scrubber against a corpus of
  real token shapes, hostnames and IPs; the per-role field lists (table-driven); the evidence
  filters (no URLs, no rendered text, no message texts); the catalog (no unknown codes, no
  interpolation beyond the allowlist); the bundle schema and the replay page's rejection of
  invalid bundles; request-id binding to the person's own session.
- **A canary test**: unique strings seeded into member names, emails, draft and page titles, slugs,
  file names, page content and the person's note; one journey run end to end; the report's
  leaving parts (bundle, issue text, copy-for-admin text) searched for every canary in plain,
  lowercase, slug, URL-encoded and base64 forms. Any hit fails.
- Browser tests on the real stack, five, each failing when its fix is removed: upload fails (J1),
  publish link check (J3), workspace will not start (J4), model key rejected (J23), app crash
  (J25). More only when they earn their CI time.

## Gap to resolution

Round 2:

| Gap (who) | Resolution |
|---|---|
| A spinner with no error has nothing to tap (Dana) | Stall detection offers help by itself |
| "Your work is saved" must never be wrong (Dana, author) | From the server's last confirmed save only; "can't check" otherwise |
| No confirmation the editor got it; deadlines unknown (Dana) | "Marcus has been told", **Seen by Marcus**, optional note box |
| "Replay" sounds like phone screen recording (Dana) | No recording at all; the send line says "a list of the steps in Halley… no words, pages or photos" |
| Status dies with the control plane, needs sign-in (Sam) | Break-glass token access; Docker healthchecks; runbook; Service Worker fallback page |
| Nothing tells the admin something broke (Sam) | Alerts after 15 min (email + dashboard banner), healthchecks |
| Updates are when installs break; phase 4 was backwards (Sam, Priya) | Update section in Status in phase 1, runbook, removal note |
| Status needs containers, disk, settings, "since", copyable logs (Sam) | All on Status |
| Bundle readable by nobody in a private repo; git branch permanent; token would widen (critic, Sam) | Bundle stays in the install; admin downloads; no transport built in; issue carries the bundle id |
| Key custody, forks, no forward secrecy (author, critic, Sam) | No key shipped; recipient keys set explicitly; two recipients; key ids; fingerprint shown; no public storage |
| Hostile bundles attacking the developer (critic) | No DOM in bundles; plain JSON with a schema; replay page validates and renders only from codes |
| DOM replay leaks through masking; heavy on phones; cross-cutting (critic, author, Sam) | Dropped; synthesized replay from codes and fixtures on the developer's machine |
| Log "scrubbing" misses names; IDOR on request ids; editors seeing logs (critic) | Leaving data is a fixed schema; server binds ids to the person's session; logs admin-only |
| Telemetry identifies people (critic) | Coarse: relative times, device class, browser family only; install-wide off switch |
| Unauthenticated `/support` recon, cost, allowlist enumeration (critic, author) | Without a session: browser checks and up/down only; sign-in reason only on that person's own failed attempt |
| Service Worker risks; never cached for some (critic, Sam, author) | `/support` is server-rendered; only the existing SW's offline page is extended |
| Preview iframe on the same origin (critic) | Verified true; recorded as a must-fix of its own |
| Screenshots render all text (critic) | Dropped |
| Email needs a credential (author) | Email only where already set up; everything also in Halley |
| Error-code catalog ownership (author) | `packages/shared/support-codes.ts`, owned by the repository maintainer, tested |
| 25 browser tests will rot (author, Sam) | Five named browser tests plus unit and canary tests |
| One admin away for weeks (critic) | Reminders to admins, plain word to the reporter after 7 days |
| Onward consent (critic) | One line on the send screen; note never leaves |
| Bundle format and tooling (author) | tar.gz with JSON (schema_version) and text; `jq`/`less`; no custom CLI |
| Removal note contents (Sam) | Listed in phase 0 |

Round 1 resolutions still hold except where replaced above (the encrypted bundle to a shipped key,
the `support-bundles` branch, screenshots and the masked replay of revision 2 are gone).

## Open questions

1. Retention: reports 180 days after closing, with evidence and telemetry stripped after 30 days?
2. Should contributors' reports go to their editor as well as the admins?
3. Phase 0 removes `full` entirely. Any install besides this one using it? (Assumed none.)
4. Repository side: labels, issue form and triage rules for `from-support` issues (for the
   repository maintainer).
5. The same-origin preview: fix it before or alongside phase 2?
