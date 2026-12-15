# Plan: Halley support (a guided check that still works when things are broken)

Status: proposal, revision 2 (with logs, telemetry and replay). Nothing here is built yet. Revision 1 (a support chatbot with tools)
was reviewed by the six personas of the self-improvement review and a security, privacy and
product critic, against the journeys in `docs/support-cujs.md`. Their findings, and the owner's
own ("it should not be a chatbot but guided, to get all the instrumentation needed, and designed
for when most things are broken"), are folded in; see "Gap to resolution".

## Why

The self-improvement feature (level `full`) ran an AI developer and a second copy of Halley. On a
real install it cost two containers and ~8 GB, stalled on model catalogs and subscription quotas,
and failed behind "Something went wrong" while the cause sat in a container log. It is being
removed.

What people actually need, in the reviewers' words:

- Dana (volunteer, phone, 9:40pm): first, "is it my fault, and is my work safe?" Then the thing
  done in one tap, and Marcus told without her texting him.
- Marcus (editor, Friday 11:50): the plain cause **on the screen where it failed**, with the fix
  button next to it. He will not open a chat under a deadline.
- Sam (admin, two hours a week): evidence (real log lines, timestamps, which container) in a page
  that works **when the AI does not**. The chat model's key being broken is exactly when he needs
  it.
- The maintainer: facts captured by code, not prose; few, deduplicated, actionable issues; no
  dormant code to carry.
- Helen and Priya: nothing leaves the church unless a person read the exact text and said yes; a
  plain monthly cost; an off switch.

So support is **not a chatbot**. It is a guided check: Halley asks a few one-tap questions, runs
its own checks on every part it depends on, shows what it found in plain words, offers the fixes
that apply, and, if that is not enough, assembles the evidence into a report. It is built to
work with as little of Halley working as possible. An AI model is optional and only ever words a
summary; nothing depends on it.

## Principles

1. **Diagnosis by code, not by a model.** Every check is a deterministic probe with its own
   timeout. Results are facts ("the draft's workspace did not answer within 10 s"), never guesses.
2. **Works when things are broken.** Support needs the fewest possible working parts (see
   "Degraded modes"). Each check tests one part and does not depend on the part it tests.
3. **Errors are fixed at the source.** Every "Something went wrong" in the app is replaced by its
   real cause in one honest sentence, with the obvious button. Support is the place where all of
   that is gathered, not a substitute for it.
4. **Nothing acts on its own.** Fixes are the app's own buttons, rendered by the app with fixed
   wording, pressed by the person. No model ever triggers an action.
5. **Private by default.** Reports stay in the install. Leaving it (GitHub) is an admin's explicit,
   per-report choice, on the exact text that will be published.
6. **One small surface.** Phase 1 adds no containers, no new credentials and no required model.

## What the person sees

### Entry points (they must survive a broken app)

- **Account menu → Get help** (replaces **Report a problem or suggest an improvement**).
- **Every error message** in the app carries a small **Get help with this** link that opens the
  check with that error already attached.
- **The app's crash screen** (the error boundary) offers it, so a broken screen is not a dead end.
- **`/support`**, a separate tiny page: no React app, no login required to open it, cached by the
  Service Worker. It works when the main app will not load, when the person is signed out, and
  when the server is down (it then runs only browser-side checks; see "Degraded modes").

### The guided check (the same on phone and computer)

1. **"What were you doing?"** One tap: editing a page, adding a photo or file, sending for review,
   publishing, signing in, opening a draft, something else. When opened from an error, this step is
   skipped. Optional: one free-text line ("what did you expect?"). Skippable.
2. **Checking (about 10 seconds).** A list that fills in live, in plain words, with ✓ / ! / ✗.
   Exactly which checks run depends on step 1 (see "The checks").
3. **The answer, first and always the same two lines:**
   - **Is it you?** "This is not something you did." / "This looks like a setting on your
     church's Halley." / "Nothing wrong found."
   - **Is your work safe?** "Your changes to *Retreat* are saved (last saved 9:38pm)." / "Your last
     two minutes of changes may not be saved; here is what to do."
   Then what was found, one sentence per failed check, no jargon.
4. **What you can do now.** Only fixes that apply, as the app's own buttons with their usual
   confirmation: **Try again** (draft start), **Get latest**, **Try publishing again**, **Make a
   copy…**, **Open the page with the broken link**, **Ask the draft's assistant** (pre-fills its
   message box; the person presses Send). Plus a **workaround** when there is a known one
   ("send the photo to your editor meanwhile"). A known limitation is said now, not weeks later.
5. **Still stuck → "Tell my editor/admin".** One tap. The report is assembled from what the check
   collected (see "The evidence"), shown to the person as a short, plain list of what will be sent,
   and sent **inside the install**: it appears under Improvements → Reports and the admins (and
   the person's editor, for contributors) get an email. Questions are optional, one tap each, and
   never block sending. Dana never has to text Marcus at 9:45pm; Halley tells him.

### What the editor or admin gets

An email and a report page: what the person was doing, the check results, the evidence, the
person's one line. Buttons: **Reply to them**, **Mark solved**, and, for admins only, **Prepare a
GitHub issue** (see "Leaving the install").

### Requests that are not about Halley

"The youth page shows last year's dates" is website content: the check sees no fault and offers
**Ask the draft's assistant**, pre-filled.

## The checks

Each check is one function with a timeout and a plain result. The server-side checks live behind
one endpoint, `GET /api/support/check?about=…`, that never fails as a whole: each part answers
on its own, and a part that hangs is reported as "did not answer" after its timeout.

| Check | Runs where | Needs |
|---|---|---|
| Browser online, page served by the current or a cached build, Service Worker version, app version vs server version | browser | nothing |
| Server reachable (`/api/health`), response time | browser | network |
| Signed in, session valid, role | server | control plane |
| The draft (when there is one): its state, workspace answers, last save time, unsaved changes in the editor, behind the live site | server + browser | control plane; the workspace is the thing tested |
| The last publish (when relevant): each step, CI result, deploy result, the first failing link or check by page, retry available | server | control plane; GitHub is the thing tested |
| Uploads: size and type limits vs the file chosen; the last upload request's status | browser + server | control plane |
| Chat assistant reachable: model proxy answers, key accepted, budget left today | server | control plane; the model is the thing tested |
| GitHub reachable with Halley's credential, rate limit | server | control plane |
| Email (where set up): last send result | server | control plane |
| Recent errors this person saw (from the evidence buffer) | browser | nothing |

Admins get **Admin → Status**: the same checks for the whole install (every draft's workspace
host, the model proxy, GitHub, email, disk), the configuration problems Halley knows of (for
example a model that cannot be used), the version, and the last error log lines **with
timestamps and the component they came from**, plus **Download logs**. It is a plain page, no
AI, and it is what Sam opens first.

## The evidence

Captured by code, never written by a model.

- **The evidence buffer** (browser): always on, but kept only in this tab's memory and
  `sessionStorage` (survives a crash or reload, gone when the tab closes or on sign-out), at most
  200 entries or 30 minutes. It records:
  - route templates (`/drafts/:id/pages/:path`), never URLs or query strings;
  - button and dialog **label keys** from the label registry, never rendered text;
  - errors and messages by their **code**, not their wording;
  - failed requests to Halley's server: method, route template, status, error code;
  - uncaught errors from Halley's own code: message code, file and function names only.
  Nothing typed, no page content, no names, no file names. It leaves the browser only inside a
  report the person sends.
- **The check results** above.
- **Server-side context**, attached by the server, not the browser: the request ids of the failed
  requests and the matching server log lines, **structured and scrubbed** (component, error code,
  count, first and last seen; tokens and query strings are stripped when logs are written).
- **Versions**: app bundle, server, workspace runner; browser and device class.
- **The person's own words**: the one optional line, marked as theirs.

Screenshots: optional, **only of Halley's own page** (rendered from the page, not the phone's
screen), never of admin screens, kept in the install. The person sees the picture before it is
attached.

### Telemetry

Also captured by code, kept with the evidence buffer and sent only inside a report:

- **Browser**: timings of Halley's requests (slowest, failed, retried), WebSocket drops and
  reconnects to the draft, how long the draft's workspace and preview took to start, Service
  Worker version and update state, screen size, device class, network type where the browser
  says, page visibility changes (the phone went to sleep).
- **Server**, attached by the server by request id and by draft: the control plane's log lines
  for those requests, the draft's workspace runner log lines (start, crash, restart), the publish
  run's step log and CI/deploy summary, the model proxy's result codes (not the conversation),
  queue and memory figures from the health check at that moment. All scrubbed when written
  (tokens, query strings, emails), and structured (component, level, code, time, request id).

### Replay

So the developer can see what happened instead of reading about it:

- **Low fidelity (phase 2): a storyboard.** The evidence buffer and telemetry rendered as a
  timeline: "Editor, draft A → pressed **Replace image** → upload request failed (500,
  `E_UPLOAD_TOO_LARGE`) → message `upload_failed` → pressed **Try again** → failed again". Built
  from codes and templates only, so it carries no content. Shown on the report page and inside
  the support bundle.
- **Medium fidelity (phase 3): a masked screen replay** of the last few minutes of Halley's own
  screens, recorded with a DOM recorder (rrweb or similar) in the tab's memory:
  - **all text masked** (replaced by grey blocks of the same length), except Halley's own fixed
    labels, which are unmasked by an allowlist of label keys, so the replay shows which button
    was pressed;
  - every input field masked, images replaced by placeholders, **the site preview frame not
    recorded at all** (it is the church's content);
  - taps, scrolling, screen size, dialogs opening, spinners that never stop, all visible.

  At most five minutes, compressed, kept only in this tab's memory; dropped when the tab closes.
  It leaves the browser only inside a report the person sends, and the person is told in one line
  that it is included ("a replay of the last few minutes of Halley's screens, with all text
  hidden"), with a switch to leave it out. An admin can turn replay off for the whole install.
  Admin screens are never recorded.

### Passing logs, telemetry and replay to the developer

Inside the install, admins see everything above on the report page (log lines, telemetry, the
storyboard, the replay player). For the developer, who has no access to the church's server:

- The GitHub issue stays the template (public or private repository, as chosen), with the
  signature and the observed facts; no logs, telemetry or replay in its text.
- Everything else travels as a **support bundle**: a compressed file with the check results,
  evidence, telemetry, scrubbed log lines, storyboard and (if included) the masked replay,
  **encrypted to the developer's public key** (`HALLEY_SUPPORT_RECIPIENT_KEY`, an age/X25519
  public key the maintainer publishes; installs of the maintainer's own code ship with it). Only
  the developer can open it, even when the issue is public.
- The admin approves the bundle with the issue, after seeing its contents in the same viewer,
  and can remove parts (for example the replay). How the bundle reaches the developer: attached
  to the issue as an encrypted block when small enough, otherwise uploaded to the destination
  repository as a file in a `support-bundles` branch, linked from the issue.
- A `halley support open <bundle>` command (in the repo's scripts) decrypts it on the developer's
  machine and opens the storyboard and replay player locally.
- **Download the details** on the report page gives the admin the same bundle unencrypted, for
  someone helping them in person.

## Degraded modes

| What is broken | What support still does |
|---|---|
| The main app will not load or crashes | `/support` from the Service Worker cache runs the browser checks and the server checks, and sends the report. |
| The server (control plane) is down | `/support` runs the browser checks, says plainly "Halley's server is not answering; it is not you", shows what the admin should look at, and offers **Copy a message for your admin** (plain text with the check results and versions) and **Download the details** (a small file). Nothing is lost by closing it. |
| Signed out, cannot sign in | `/support` works without a session: browser checks, server reachability, the sign-in check ("Google answered, Halley refused: your address is not on the list" vs "Halley's sign-in is not answering"), and the copy-for-admin message. |
| The draft's workspace will not start | The draft check says so, says the work is safe up to the last save, offers **Try again**, and the report carries the workspace's error. |
| The model (key, quota, catalog, proxy) is down | Nothing in support depends on it. The chat-assistant check reports it plainly ("the AI service rejected Halley's key"), and Admin → Status shows what to change. |
| GitHub is down or the token is wrong | Reports still reach the admins inside Halley; only **Prepare a GitHub issue** is unavailable, with the reason. |
| Email is down | Reports still appear under Improvements → Reports, with a count on the admin's dashboard. |

Every degraded mode is a test case (see "Testing").

## Leaving the install (GitHub issues)

Optional, admins only, per report.

- **Destination**: a repository the install owns, private by default (`HALLEY_FEEDBACK_REPO`).
  Forwarding to the maintainer's public repository is a separate, explicit admin choice per
  issue.
- **Credential**: a fine-grained token limited to **Issues: read and write** on that one
  repository (`HALLEY_FEEDBACK_GITHUB_TOKEN`), separate from the publishing credential. No classic
  tokens. A **Test the connection** button opens and closes a test issue and names any missing
  permission.
- **The issue is built by code** from a fixed template (below). An AI model, if one is configured
  and answering, may word only the title and the one-paragraph summary, length-limited and
  labelled "summary (AI)"; without a model the template is used as is.
- **Review is the exact text.** The admin sees the final markdown and every attachment, with
  everything the privacy scan removed or flagged highlighted (names, emails, phone numbers, the
  church's name and domain, page slugs, hostnames). Screenshots and the raw evidence never go
  into an issue; the admin may attach a screenshot to a private-repository issue only, one by one.
  There is no automatic mode.
- **Gate**: a report becomes a proposed issue only if it carries hard evidence (a failed server
  request, a server error, an uncaught error) or the admin marks it as a bug. "Confusing" and
  ideas are collected in Improvements → Reports and can be sent as one digest issue per month.
- **Duplicates**: matched by **signature** (method + route template + status + error code, or the
  failing check's code) and version, not by text similarity. A match is proposed, never merged on
  its own; adding to an existing issue is reviewed like a new one.
- **Limits**: at most a set number of issues per week per install (default 5).
- **After**: the report shows the issue's state and the maintainer's closing reason. Halley does
  not claim "fixed on your Halley" until it can check the deployed version (later phase).
  Comments on the issue are not relayed to members.

Issue template (the maintainer's, from the review):

```
Title: [area] short factual symptom
Version: <server sha> / <app sha>   Install: <anonymous id>
Reports: N people, M times, first/last seen   Signature: <method route status code>

## Observed (captured by Halley, not written by AI)
- Checks that failed: …
- Failed requests: …
- Errors shown: <codes>
- Uncaught errors: <code, file, function>
- Server log extract (scrubbed): …
- Device class / browser

## What they were doing (from the one-tap answer)
## Steps (from the evidence buffer; "reconstructed" when not)
## Did "Try again" help? yes / no / not tried
## Summary (AI, optional, max 5 lines)
Labels: bug | confusing | idea, from-support
```

No "Done when" from a model; the maintainer writes that.

## Security and privacy rules

- Support's server endpoints are ordinary authenticated API routes with per-role **field lists**:
  for a draft that is not the person's own, no checkpoint messages, no error excerpts that quote
  content. One test per role and field.
- Fix buttons in support call the same endpoints as the buttons elsewhere; the server enforces
  every condition the UI shows (audited, one test per button).
- No model reads logs, report text or issue text in phase 1. When a model words a summary, it
  receives only the template's structured fields, and its output can do nothing but fill the
  summary field.
- Logs: tokens, query strings and token-shaped strings are stripped when written (not only on
  download).
- Storage: reports, evidence and screenshots live in the install's database and uploads folder,
  kept 180 days after a report is closed (setting), deletable by an admin per report, listed in
  **Download logs**' header.
- Rate limits: checks and reports per person per hour; a global ceiling.
- Every support action and every GitHub write is in the activity log ("<person> via support",
  "<admin> opened issue #n").

## Cost

Phase 1 costs nothing to run: no model calls. A model, if later enabled for summaries, costs one
short call per proposed issue, a few cents a month, under its own cap shown as a monthly figure.

## Phases

0. **Remove level `full`.** Tag a release, then delete the developer package, the canary
   launcher, draft moves, the routing driver, `/next/`, and their tests and docs. Keep reports,
   uploads, answer links, the privacy scan, the activity log and the admin screens. Write the
   removal note for installs (containers, volumes, images, `COMPOSE_PROFILES`).
1. **Honest errors.** Replace every "Something went wrong" with its cause and button, starting
   with the journeys' screens: upload, draft start, publish, sign-in. **Admin → Status** (no AI).
2. **The guided check.** Entry points, `/support` with degraded modes, the checks, the evidence
   buffer and telemetry, server-side log lines by request id, the low-fidelity storyboard,
   "Tell my editor/admin" inside the install with email, the report page for admins.
3. **Passing it on.** GitHub issues (feedback repository and token, the template, review of the
   exact text, signature duplicates, weekly limit, issue state shown back), the encrypted support
   bundle and `halley support open`, the medium-fidelity masked replay.
4. **Later, only if the reports show the need:** an optional AI summary; "fixed on your Halley"
   by checking the deployed version; forwarding to the maintainer's repository; a guided **update
   check** for admins (what a new version changes, whether it needs new settings, how to go back),
   which Priya and Sam asked for and which belongs in Admin → Status.

Not planned: a chat panel with tools, admin actions through support, relaying GitHub comments, a
"follow my steps" mode the person has to switch on (replaced by the passive, masked buffer and
replay), recording the site preview, code reading.

## Testing

- Each of the twenty journeys in `docs/support-cujs.md` is a browser test on the real stack with
  the failure injected (workspace that will not start, publish that fails a link check, model key
  rejected, server down, signed out, GitHub token missing, email down).
- Unit tests for each check (answers, times out, reports "did not answer"), the evidence buffer's
  filters (no URLs, no rendered text), the scrubber, the template, the signature, the field lists
  per role.

## Gap to resolution

| Gap (who) | Resolution |
|---|---|
| Must pass logs and telemetry to the developer (owner) | Telemetry and scrubbed server log lines by request id in every report; the encrypted support bundle carries them to the developer (telemetry, replay, passing on) |
| A replay, low or medium fidelity (owner) | Storyboard from codes (phase 2); masked DOM replay of Halley's own screens, text and preview hidden (phase 3) |
| A chatbot is slow under pressure; people will not open a chat (Marcus, Sam, critic, owner) | No chatbot: a guided one-tap check; causes shown on the error screen itself (principles 1, 3) |
| Support depends on the model it should diagnose (Sam, maintainer, critic) | No model needed; the model is one of the things checked; Admin → Status has no AI (principles, checks) |
| Must work when things are broken (owner, Priya, Sam) | `/support` from the Service Worker cache, server-independent browser checks, copy-for-admin and download (degraded modes) |
| "Is it my fault? Is my work safe?" first (Dana) | The answer always starts with these two lines (guided check, step 3) |
| Questions at 9:45pm make people give up (Dana) | Optional one-tap questions; sending never depends on them |
| Tell Marcus without texting him (Dana, Helen) | "Tell my editor/admin" emails them from inside Halley |
| Workaround today matters more than the fix (Helen, Dana) | Known workarounds and limitations shown at once (step 4) |
| "Shall I…?" is no protection: people say yes to everything (Dana, critic) | No model-proposed actions; only the app's own buttons with their usual confirmations |
| Prompt injection reaching actions or issues (critic, maintainer) | No model reads untrusted text or triggers anything; summary only from structured fields |
| Logs and screenshots leaking to a model provider or a public issue (Sam, critic, Helen, Priya) | No logs to models; scrubbed extracts only in private reports; screenshots Halley-page-only, never in issues |
| Editors seeing others' content through status (critic) | Field lists per role, tested |
| Classic `public_repo` token is far too broad (Sam, maintainer, critic) | Fine-grained token, Issues only, one install-owned repository, separate from publishing; Test the connection |
| Public repository by default identifies the church; plan contradicted J15 (critic, Sam, Helen) | Private install-owned repository by default; forwarding upstream explicit per issue |
| Review piles up or is rubber-stamped (Marcus, maintainer, critic) | Reports reach admins by email; only evidence-backed reports become proposed issues; exact text with flags; admins only; no automatic mode; weekly limit |
| Vague reports dressed up as precise; invented details (maintainer, critic) | Facts by code; AI only words the summary, labelled; no AI "Done when" |
| Duplicates by "similarity" merge different bugs (maintainer) | Signature-based, proposed not merged |
| Step-following feels like surveillance (Dana, Marcus) | No recording mode; a passive evidence buffer of codes and templates, tab-only, sent only in a report |
| Trail would capture names, slugs, tokens (critic) | Route templates, label keys, error codes; no URLs, no rendered text; the replay masks all text but fixed labels and never records the preview |
| Logs and telemetry in a public issue (critic, Helen, Priya) | Never in the issue text; only in a bundle encrypted to the developer's key, approved by an admin who saw its contents |
| "Fixed" claimed before it is on the church's Halley (Sam, maintainer, Dana) | Show issue state and reason only; version check is a later phase |
| GitHub comments relayed to volunteers (critic, maintainer, Helen) | Not relayed |
| Admin actions and the canary still listed (Sam, critic) | Removed; no admin actions through support |
| Cost unexplained to a board (Helen, Priya) | Phase 1 has no running cost; any later model use shown as a monthly figure |
| Dormant `full` code costs the maintainer (maintainer, critic) | Phase 0 deletes it after tagging a release |
| No Marcus at small installs; review is extra work (Priya) | Reports go to admins inside Halley; GitHub is optional and off by default |
| Updating safely and going back (Priya, Sam) | Phase 4 update check in Admin → Status; out of phase 1 |
| Report retention, deletion, where data lives (Sam, critic) | Storage rule: install only, 180 days after close, deletable, documented |
| Abuse and loops (critic) | Rate limits per person, global ceiling; no loops (no agent) |
| Mobile and accessibility (critic, Dana) | One-tap steps sized for phones; keyboard and screen-reader rules in the spec; tested |
| Untestable AI diagnosis (maintainer) | Diagnosis is code; each journey is a browser test with the failure injected |

## Open questions

1. Retention: is 180 days after closing right?
2. Should contributors' reports go to their editor as well as the admins, or admins only?
3. Is the monthly digest of "confusing" and ideas worth having, or do they just stay in Reports?
4. Phase 0 removes `full` from the code. Any install other than this one that uses it?
5. Replay: on by default (with the one-line notice and the switch) or off until an admin turns it
   on?
6. Bundle transport when too large for the issue: a `support-bundles` branch in the destination
   repository, or a small upload endpoint the developer runs?
