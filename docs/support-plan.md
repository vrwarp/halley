# Plan: Halley support (a guided check that still works when things are broken)

Status: revision 5, for implementation. Reviewed over four rounds by the panel:

- Dana, volunteer;
- Marcus, office administrator;
- Pastor Helen;
- Sam, tech admin;
- the author;
- Priya, another church;
- Jordan, repository maintainer;
- Riley, contrarian;
- a security, privacy and product critic.

Round 4 ended with the volunteer at "ready to build" and eight at "ready with conditions". This
revision answers those conditions; see "Gap to resolution (round 4)". The journeys are in
`docs/support-cujs.md`; the statement for church boards is `docs/support-privacy.md`.

## Setting

Halley runs for small churches: a handful of people who know and trust each other, one admin or
two, one install or two in total. **Security is proportionate to that.** What is guarded is the
boundary with the outside world: nothing personal goes public, no secrets in logs or reports,
and code from outside (a site's scripts and packages, AI-written page code) cannot act as a
member. Defences against members misusing each other's data are not built beyond the roles the
app already has.

## Why

The self-improvement feature (level `full`) is removed: two containers, ~8 GB, model and quota
trouble, failures hidden behind "Something went wrong". What people need instead:

- Dana: "Is it my fault? Is my work saved?" Help that appears by itself when a spinner never
  stops, within half a minute. Marcus told, and an answer from him.
- Marcus: the cause and the fix where it failed; a broken link must not block the whole Friday
  publish.
- Sam and Priya: a status page, being told when something breaks, safe updates and a simple way
  back.
- Helen: nothing personal leaves the church, a one-page statement for the board, an off switch.
- The author and Jordan: request ids and honest errors; nothing that becomes a second product;
  a repository that stays healthy.
- The owner: logs and telemetry the developer can use, and a replay of what happened.

## Principles

1. **Diagnosis by code.** Every check is a deterministic probe with a timeout. No AI diagnoses
   anything, and nothing that leaves the install is written by AI. (The draft's own assistant
   still answers how-to questions about the website and the app, as it does today.)
2. **Fix errors at the source.** Every "Something went wrong" becomes one honest sentence with a
   code, the fix button, **Get help with this** and **Copy details**. A CI ratchet counts the
   remaining generic messages and only lets the count go down.
3. **Never guess.** Every statement about the person's work is checked on the server, or says "can't
   check right now".
4. **Nothing acts on its own.** Only the app's own buttons, pressed by a person.
5. **Nothing personal leaves the church.** Reports, notes and evidence go only to the church's
   own editors and admins (in Halley and, where email is set up, to their mailboxes). What may go
   to the developer is designed to be non-personal: codes, route templates, timings, versions.
6. **No running cost, no new container, no new required setting.**

## The error-code catalog

`packages/shared/src/support-codes.ts`: every user-facing error has:

- a stable code, namespaced by area (`E_UPLOAD_TOO_LARGE`, `E_DRAFT_START_TIMEOUT`,
  `E_PUBLISH_BROKEN_LINKS`);
- a plain sentence;
- the fix buttons that apply;
- the expected time for stall detection, where it applies;
- a workaround, where there is one.

**Display parameters** (a page title, a link target) are shown on screen only. **Leaving
parameters** (counts, sizes, durations) may also appear in Copy details, the storyboard and the
bundle.

Rules, enforced in CI:

- The server returns codes, and the web app looks the sentence up in the catalog. A lint rule
  rejects string literals passed to the error and toast components.
- Codes and support keys are TypeScript union types generated from the catalog, so an unknown
  code fails to compile.
- A `support-codes.lock` lists every code ever issued, and is append-only. Retired codes are
  marked `retired: <version>` and never reused.
- A test fails if a leaving parameter is not on its allowlist.

CODEOWNERS covers only the lock file and retirements. `AGENTS.md` gains one rule: reuse an
existing code; a new code needs a one-line reason in the PR. Catalog sentences are user-visible
text, so `pnpm help:labels` and the matching help documents apply.

## What the person sees

### Honest errors

Each error shows its sentence, its fix button(s), **Get help with this** and **Copy details**.

**Copy details** copies a short text: the code, the request id, the versions and the time.
Nothing else.

### "Is it you? Is your work saved?" on the error itself

Errors about a draft carry the two lines directly, so most people never need more.

- **Is it you?**
  - "This is not something you did."
  - "This looks like a setting on your church's Halley."
  - "Nothing wrong found."
- **Is your work saved?** The server compares three things:
  - the time of the last **branch backup**: the copy of the draft's branch in the control
    plane's own git mirror, a bare repository in the control plane's data volume on the server.
    It survives the draft's workspace being lost. The server records this time per draft (new
    column).
  - the workspace's latest change: its last checkpoint, and whether it holds uncommitted files.
    This covers the assistant's edits and inline edits that were already sent.
  - whether the browser holds inline edits that have not been sent yet.

  What it says:
  - All three agree: "Your changes to *Retreat* are saved (9:38pm)."
  - The workspace or the browser is ahead of the backup: "Saved up to 9:38pm. Later changes
    are in the draft but not backed up yet." When the browser itself holds unsent edits, it adds
    "Your last edit is still being saved."
  - The server cannot be asked, or the workspace does not answer: "Halley can't check right now.
    Try **Get help** again in a few minutes. If this page closes, your draft reopens from its
    last save."

  The time is always shown.

### Stalls get help by themselves

Every waiting state has an expected time in the catalog: upload, sending for review, publish start
and saving 20 s; a draft starting 60 s, with its progress text. Past that the waiting state shows
"This is taking longer than it should." with **Keep waiting** and **Get help with this**.

### The guided check

Opened from an error, a stall, the account menu (**Get help**) or the app's crash screen.

1. **What were you doing?** This is skipped when opened from an error or stall. Otherwise one
   tap: editing a page, adding a photo or file, sending for review, publishing, signing in,
   opening a draft, or something else.
2. **Checking…** for about 10 seconds. The list of checks is folded away.
3. The two lines above, then one sentence per finding.
4. The fix buttons and the workaround. "Something else" with nothing found offers **Ask the
   draft's assistant** (it pre-fills the message box) and the help topics.
5. **Tell the editors** (from contributors) or **Tell the admins** (from editors and admins).
   - One tap. Optional: a note, and a **needed by** date ("flyer goes out Friday").
   - Then: "Sent to Marcus and Grace." (It names the actual recipients.)
   - Then a second, optional button: **Also send a text**. On a phone it opens the share sheet with
     a fixed message ("I sent a Halley report about adding a photo: <link>"). Where there is no
     share sheet (a computer), it is **Copy a message** instead. The link shows nothing to anyone
     who is not signed in to Halley with access to the report.
   - **Take back** for 10 minutes after sending, whether or not anyone has looked at it.
   - With **Support reports** switched off, or with nobody able to receive a report (every
     recipient away), the **Tell…** button is replaced by "Reports are off here. You can text your
     editor instead." and **Also send a text**.

### Answers

- In the report, editors and admins have **Reply**, with one-tap answers ("On it", "Tomorrow",
  "Done", "Can't fix, here's a workaround") or a line of their own.
- The reporter sees the reply in **My reports** and as a notice in Halley. A report without a reply
  shows "No reply yet" there, plainly; nothing is sent to the reporter about it.
- Nothing is shown about who has or has not opened a report.

## Who receives reports, reminders and alerts

**Admin → Support settings**:

- **Support reports on/off.** Off: no **Tell…** buttons; honest errors and the guided check stay.
- **Report recipients**: by default every editor and admin, and admins only for reports from
  editors. Admins may narrow the list.
- **Away until**: each editor or admin can set this on their own account. Reports skip them
  meanwhile.
- **Reminders**: on by default. A report without a reply by the working day before its **needed
  by** date (or after 3 working days, Monday to Friday, when it has none) is shown again on the
  recipients' dashboard and in one reminder email. They never go to the reporter. An install with a
  single admin can switch reminders off.
- **Alerts on/off, alert recipients, and the delay**: recipients are chosen by name from editors
  and admins. **Nobody is chosen by default**: until an admin chooses, alerts show only as the
  banner, and Status asks the first admin who opens it to choose. The delay before an alert is 15
  minutes by default, and can be 30 or 60 (for NAS updates at night).
- Report and reminder emails carry a one-line summary, the note and the link; never log lines.

## Admin → Status (no AI)

Plain, copyable text, with times shown in their time zone.

- **Each part, ✓ or ✗ with "since" and the number of failures.**
  - Every Halley service reports its own facts in its health answer: start time, how many times
    it has started (a counter kept on its own volume), version, memory used and its limit
    ("no limit set" when the container has none). Nothing reads Docker's socket. These details
    are for signed-in admins and the internal network only; the public `/healthz` answers only
    "ok".
  - Parts checked: the control plane, the workspace host(s), the database, free disk on each
    volume Halley writes (and how much reports and logs use), the model service, GitHub, and
    email.
- **Settings**: each setting Halley expects, by name only: set, missing or rejected, with where
  to fix it. The expiry date of the GitHub token, when GitHub reports one, with a warning two
  weeks ahead.
- **Last successes**: the last publish, the last sign-in, the last draft start.
- **Recent errors**: filtered by part and level, with request ids. **Download logs** (this
  exists already).
- **Back up now**: makes the same consistent copy of the database that the daily backup and
  `scripts/update.sh` make (`VACUUM INTO`, then an integrity check) and says where it is. This is
  for people who update through Container Manager, where `update.sh` does not run.
- **Updates**:
  - The running version and the newest release, read from the project's public releases
    (`/releases/latest` only, never pre-releases; cached; rendered as plain text; can be switched
    off). When a new release needs a setting this install does not have, admins also get one email
    saying so, and the release notes say it at the top.
  - From the newest release's `release.json`, for each release in between:
    - settings added (required or optional) and removed;
    - whether the database changes, and the oldest version you can go back to without
      restoring the backup.
  - **Before you update**, as plain warnings: "This update needs a new setting you don't have:
    `X`".
  - **Going back**: `scripts/update.sh --rollback`, or click by click in Container Manager (the
    runbook has the steps with the previous tag filled in from Status). When the update changed
    the database, going back also needs the backup from before the update put back; the runbook
    has those clicks too (File Station, with the container stopped).
  - The promise, stated plainly: "Your pages are on GitHub and in your drafts' branches; your
    settings are in `.env`. Going back keeps both. If the database backup is put back, everything
    recorded in Halley since the update is lost: reports and replies, the activity log, people
    added, new drafts' records."
  - These steps have not been tried on a real Synology NAS during development. The first real
    update with them is done together with the owner's own Synology install, and the runbook is
    corrected from it.

`release.json` is assembled by the release workflow from **changesets** and attached to the
release; it is never committed. A changeset is a small file each pull request adds when it changes
something an admin must know about. It records:

- settings added (required or optional, with the default), renamed or removed;
- a database migration, and whether it is reversible, with the oldest version you can go back to
  without restoring the backup;
- whether the change is breaking.

CI fails when `.env.example` or the migrations change without a changeset. `.env.example` marks
required settings with `# required`, which CI checks against the changesets.

**Probes run on a timer and cost nothing.** Every minute they check the control plane, the
workspace hosts, the database and the disk. Every 15 minutes they check the model service
(listing models, never generating), GitHub (the rate-limit endpoint, which does not count against
the limit) and email (the driver's status). Nothing is stored beyond the current state and its
"since".

**Alerts**: a check that stays ✗ for the delay (15 minutes by default):

- shows a red banner on every admin's dashboard;
- sends one email to the chosen recipients;
- sends a "recovered" email when it clears; recovered emails do not count against the cap;
- sends at most 3 alert emails per day.

A blip that clears within the delay (an overnight NAS restart) sends nothing. Alert state lives in
the control plane's memory, so a control plane in a restart loop never sends one; that case, and a
NAS that is off, are what the independent alert in the runbook is for.

**Docker healthchecks**: each service gets a shallow `/healthz` check (the process is up; the body
is fixed, with no version and no list of parts), done by a small Node probe. Container Manager
and `docker ps` then show "unhealthy". Healthchecks never depend on the database or the model, so
an outage elsewhere cannot cause a restart loop.

**When Halley itself is down**, Halley cannot say so. Setting up one alert that does not depend on
Halley is the runbook's first step, not an option:

- **an external uptime check** (a free service that checks the site's public address and
  notifies a phone). Only something outside the NAS notices that the NAS itself is off;
- as well, Synology's own notification when a container stops unexpectedly. DSM's support for
  notifying on "unhealthy" is unconfirmed; the runbook says so until it is checked on a real DSM
  7.2;
- a checker running on the same NAS (such as Uptime Kuma) catches a dead container but not a dead
  NAS; the runbook says that too.

### The runbook (`docs/runbook.md`, linked from Status and from the offline page)

For Container Manager and for SSH:

- "Halley does not answer";
- the four commands, and which container's logs to read;
- a full disk;
- a restart loop;
- going back to the previous version;
- "sign-in is broken" (how to reach Status, or read logs, without signing in).

A **printable one-page version** is meant for the office drawer. The runbook also covers
`scripts/update.sh` concretely:

- it backs up the database only (a consistent copy, with an integrity check) to
  `/data/backups/pre-update-<time>.sqlite` in the data volume, and copies it to
  `<project folder>/backups/<time>/` on the host;
- it also copies `.env` there (new);
- it keeps the 5 most recent update backups (new, `--keep N`);
- the size is the size of the database, a few MB for a typical church.

**Logs and retention on the NAS**:

- The compose files cap Docker's logs at 3 files of 10 MB per service.
- Closed reports are kept 180 days; their evidence and telemetry are removed after 30 days.

## Degraded modes

| What is broken | What still works |
|---|---|
| The React app crashes | The crash screen shows the error type and offers **Get help with this** and **Copy details**. `/support` is a small static page with a little JavaScript. It runs the browser checks and the server checks, and sends reports. |
| The server does not answer, or the reverse proxy returns 502, 503 or 504 | The existing root-scoped Service Worker (`halley-preview-sw.js`) already serves `offline.html` for offline page loads of the app. It will also serve it on a 502, 503 or 504 page load of the app, never for `/p/` preview pages, and never when the response carries Halley's own `X-Halley` header (so Halley's own errors are not masked). The page says: "Halley's server is not answering. It is not you. Halley can't check your work right now." When the browser knows the last save time it had confirmed, the page shows it as that ("Last save confirmed: 9:38pm"), and nothing else about her work. It offers **Copy a message for your admin** (a fixed text: what failed, the app version, the time) and a link to the runbook. It reloads by itself once Halley answers again. It never caches app HTML. The Service Worker's version can be bumped to switch this off. Before building, check that the worker really controls app page loads; the preview fix must keep this working. |
| Signed out, cannot sign in | The sign-in page says why to the person who just tried ("this Google account is not on your church's list; ask your admin" or "Halley's sign-in is not answering"). `/support` without a session shows browser checks and up/down only. |
| A draft's workspace will not start | The draft check says so and says what is saved (from the branch backup). It offers **Try again**. The report carries the workspace's error code. |
| The model is down | Nothing in support needs it. Status names the setting. **Ask the draft's assistant** is hidden while the model check is ✗. |
| Email is not set up or down | Everything shows in Halley: report notices, reminders, the banner. Status says whether email is on. |
| The host itself | Docker healthchecks, the independent alert from the runbook, Status's disk and restart figures. |

## Publishing: one problem need not block Friday

Each draft is published on its own, so a problem in someone else's draft never blocks yours.
Within the draft being published:

- **Broken links.** The **Built page links** check stays. When it is the only failing check,
  editors and admins get **Publish anyway** with the list of broken links, by page and target
  ("the link to the rota on *Events* will lead nowhere until fixed"), and a confirmation. It is
  recorded in the activity log. **Open the page with the broken link** goes to that page.
- **A change that breaks the site.** When **Production build** or **Type & Astro check** fails, the
  publish screen names, in plain words, the page or file the failure points to and, when that file
  was changed in this draft, **which change** it was and who made it (from the draft's checkpoints:
  "the change *Add the retreat sign-up form* by Dana, Thursday 8:12pm"). It offers **Leave that
  change out**, which undoes that checkpoint (the existing undo) and runs the checks again, so the
  rest of the draft can be published. The change is not lost: it stays in the draft's history and
  can be restored. When the failing file was not changed in this draft, the screen says: "This
  problem is already on the live site, not in your draft," and offers **Get help with this**.
  These checks still block publishing; nothing that fails to build goes live.

## The evidence

Captured by code and kept per tab, in memory and in `sessionStorage`: it usually survives a crash
or a reload of the tab (a phone that closes a background tab loses it), and is cleared on sign-out
and when the tab closes. At most 200 entries or 30 minutes. Admins can switch collection off.

- **Steps**:
  - route templates, never URLs; each draft is a per-bundle label ("draft A");
  - presses of controls that carry a support key from the catalog (the journeys' screens first);
  - error and stall codes;
  - failed requests to Halley (method, route template, status, code);
  - uncaught errors as error type plus the top frame of Halley's built code (file, line and
    column, and the build's commit), never the message text. The image carries the app's source
    maps (Halley is open source, so they hide nothing) without serving them; the control plane uses
    them to name the source file and function of that frame when the report is filed.
- **Telemetry, kept coarse**: time since the first step, request durations (slowest and failed),
  WebSocket drops, workspace and preview start times, the Service Worker's version, and device
  class and browser family.
- **Server side**: the server attaches log entries only for request ids it recorded for this
  person's session. Full log lines are shown to admins on the report page. The parts that can
  leave form a fixed schema: component, level, code, route template, status, duration, request
  id, counts and relative times.
- **Versions**: the server, the app and the workspace runner.

No screenshots and no screen recording.

## Replay

- **The storyboard**, in every report: the steps and telemetry as a numbered timeline in words,
  built only from codes and templates.
- **The synthesized replay**, built last and limited to one weekend of work. On the developer's
  machine, `/__replay` (development builds only) loads a bundle and re-renders Halley's own
  screens. It uses the fake backend the end-to-end tests already have, and steps through the
  storyboard on the real components with made-up example content.
  - It covers the screens of the five tested journeys. Any other step is shown as storyboard text.
  - It checks every value against the catalog and route lists of the bundle's own version. It
    warns when the bundle's version differs from the checkout.
  - The development server locks `connect-src` to itself.
  - CI proves on every pull request that the production build has no `/__replay` and no fixtures.
    Replaying one saved sample bundle runs nightly, so it never blocks a pull request.
  - **Deletion rule**, written now: if the replay is unused for 6 months, or breaks and nobody
    needs it fixed, it is deleted, not repaired.

## Passing it to the developer

- **The bundle** is a `.tar.gz` holding `bundle.json` (with `schema_version`) and
  `storyboard.txt`. It has a random id, made new for each bundle. Admins can view it on the report
  page and use **Download the details**. It is readable with `tar`, `less` and `jq`, and can be
  replayed in `/__replay`.
- **No encryption and no removing parts**: the bundle is non-personal by construction, so the
  admin sees all of it and sends it as it is.
- **To the developer**, chosen by an admin on the report page, each time on purpose:
  - **Email the developer** (the recommended way, and what `docs/support-privacy.md` names as the
    church's way): a `mailto:` link that opens the admin's own email program with the fixed text
    filled in, to the support address. The admin sees it and sends it; Halley sends nothing.
  - **Open a GitHub issue**: the page first says "This will be public, and opened under your GitHub
    account." It then opens a GitHub search for the report's signature among `from-support` issues.
    If one matches, the admin adds a 👍, and a comment only when the version differs. If none
    matches, **Open a new issue** opens the project's issue form
    (`.github/ISSUE_TEMPLATE/from-support.yml`) filled in.
  - Either way, the bundle id is in the text. The developer asks for the bundle when they need it,
    and the admin sends the download.
- **The signature** is the error or check code, plus, for uncaught errors, the source file and
  function the control plane mapped the top frame to; without version or build hash, so it stays
  the same across releases and can be searched for before an issue exists. It is defined in
  `docs/support-bundles.md`.
- **Forks**: the issue-form address and the support address are build-time settings that only the
  project's release workflow sets, along with an image label marking an official build. In any
  other build they are empty and both buttons are hidden.
- **Afterwards**: the report keeps the issue link. When the admin has linked an issue, its state
  (open, or closed as completed or not planned) is shown with a fixed sentence for each.
  Comments are not relayed.
- **The developer's side** (`docs/support-bundles.md`, CODEOWNERS: the author): who receives
  bundles (the author only), 90 days' retention, deletion on request, that they are not pasted
  into third-party AI tools, and that the developer sees the sender's email address or GitHub name.

## The repository side (Jordan)

- **The issue form** `from-support.yml` has these fields:
  - code, signature, version and commit;
  - area, failing checks, device class and browser family, bundle id;
  - build (filled in from the image label, not chosen by the reporter);
  - a required confirmation that the text contains no names or church details;
  - a notice never to attach bundles.
- **Labels**: `from-support`, `needs-triage`, `type:bug`, `type:confusing`, `type:feature`,
  `type:support`, `area:*`, `needs-bundle`, `waiting-on-reporter`, `old-version`, `fork`,
  `duplicate`, `security`.
- **A small Action, with no AI**, applies these rules:
  - versions older than latest minus one get `old-version` and one canned comment;
  - modified builds get `fork`;
  - codes not in the catalog get `needs-triage`;
  - codes not in the catalog get `unknown-code`;
  - issues labelled `waiting-on-reporter` close after 21 days (`needs-bundle` never closes by
    itself, because bundles arrive privately).
- **Triage**: one open issue per signature; repeats are 👍s. No promised cadence.
- **`SECURITY.md`**, with private vulnerability reporting turned on (with the preview fix).
- **`release.json`**: from changesets (see Status). CI also runs a migration test that upgrades a
  database from the previous release.
- **Pull requests stay reviewable**: about 800 changed lines at most, excluding generated files,
  with their help documents in the same pull request.
- **The new browser tests** may add at most about 3 minutes to pull-request CI (today 20 to 25
  minutes); beyond that they run nightly.
- **Documents outside `help:stale`** (`runbook.md`, `upgrading.md`, `support-privacy.md`,
  `support-bundles.md`) are owned by the author in CODEOWNERS and checked by the release
  checklist.

## The same-origin preview (fixed first)

The site preview runs on the app's own address (`/p/<draft>/…`) in an iframe without a sandbox. A
site's scripts and packages, including AI-written page code, can therefore read the app's storage
and call Halley's API as the person looking at the preview, including an admin. That is outside
code acting as a member, which is the boundary this plan guards. It predates support, and the plan
describing it is in a public repository, so it is fixed **first**: right after phase 0, as a patch
release, before any phase 1 release.

- **The iframe** gets `sandbox` without `allow-same-origin`, and **every `/p/` response** carries a
  `Content-Security-Policy: sandbox …` header, so a preview opened as its own tab is sandboxed too.
- **The preview authenticates with a preview token** in its path: it covers one draft, is
  read-only and lasts minutes. It is refreshed by the editor through the bridge (`postMessage`)
  before it expires; a preview whose token has expired asks the editor for a fresh one, and reloads.
  Preview routes ignore the session cookie even though the browser sends it.
- **The API rejects requests with `Origin: null` or a foreign origin.** The session cookie stays
  `SameSite=Lax` (as today).
- **Preview responses send `Referrer-Policy: no-referrer`**, so the token does not leak to the
  site's third-party scripts and fonts. The log scrubber removes preview tokens.
- **A spike first** checks what this breaks: live reload, the preview's Service Worker routing,
  inline editing through the bridge. **Decided now**: if inline editing breaks, it moves to
  `postMessage` through the bridge, or is switched off until it does; the fix does not wait.
- **J28 is an automated browser test** that fails when the sandbox, the header or the token check
  is removed.
- **`SECURITY.md`** and private vulnerability reporting are turned on with it. A GitHub security
  advisory, published with the patch release, is the owner's decision; the panel recommends it,
  because that is how other installs learn the patch matters.

## Board statement (`docs/support-privacy.md`, written now)

One page in plain words for a church board (written with this revision, before building):

- what support collects;
- what stays in the church;
- what can be sent to Halley's developer, with a real example;
- who decides to send it (the church's admins, by name in Admin → Support settings);
- who receives it, and how long it is kept;
- that the developer's replay uses made-up content, never the church's;
- that support can be switched off without affecting the website.

## Phases

Every step below is one pull request of about 800 changed lines at most (excluding generated
files), with its help documents, shippable on its own.

0. **Remove level `full`.**
   - First, tag and publish a final release that still contains it. That release is the rollback
     target, and its images stay published. Stop building the developer image.
   - Pull requests:
     1. compose services, profiles and `.env` keys, with a warning in `update.sh` when
        `COMPOSE_PROFILES` still names the old profile;
     2. the UI and routes, including `/next/`, the improved-version screens, invitations, What
        changed, the switch and canary admin;
     3. the packages, tests and canary launcher;
     4. the docs and `docs/help/`, and `docs/upgrading.md`.
   - **One release later**, a database migration drops the old tables (forward only). Going back
     one release then still works against the database; going back to the last release with
     `full` needs the database backup from before the dropping release, which brings the old tables
     back.
   - Reports (filing, threads, My reports, on behalf of someone, email intake), uploads and the
     activity log stay.
   - **Removal note**, in the release notes and in `docs/upgrading.md`:
     - the containers, images, volumes and network that go away, and on Synology the bind-mounted
       folders to delete by hand if the install used them;
     - the steps in order: back up, pull the new version, stop and remove the old containers;
     - `COMPOSE_PROFILES` and the `.env` keys to delete;
     - that the developer used the install's own model key and GitHub credential through the
       control plane: **nothing to revoke**; only `HALLEY_DEVELOPER_TOKEN`, if set, goes;
     - `docker image prune`, so the disk is freed;
     - the DSM steps to delete the `/next/` reverse-proxy rule;
     - that nothing in those volumes is needed;
     - how to check the result, and the memory and disk freed;
     - what happens if the note is skipped (the old containers keep running and should be stopped).
P. **The same-origin preview fix**, as a patch release (see its section).
1. **Honest errors and Status**, in this order:
   1. structured logs with request ids, scrubbed when written; **Copy details**; Docker
      healthchecks; log caps in compose; the runbook with the independent alert as its first step;
   2. **Publish anyway** for broken links, and **Leave that change out**;
   3. the catalog with its CI rules (lock file, unions, lint rule, ratchet);
   4. honest errors on upload, draft start, publish and sign-in;
   5. the save line (branch-backup time) and stall detection;
   6. Admin → Status: parts, settings, last successes, recent errors, **Back up now**;
   7. probes, alerts and Support settings (alerts);
   8. changesets, `release.json` and the update section; `update.sh` keeping 5 backups and `.env`;
   9. the offline page on 502, 503 and 504;
   10. the repository side: the issue form, the labels, the Action.
2. **The guided check and reports**, in this order: `/support` and the checks; **Tell the
   editors/admins** with note, needed-by date, **Also send a text** and **Take back**; replies and
   "No reply yet"; recipients, away and reminders; the evidence and telemetry; server log entries by
   request id; the storyboard and the report page; **Download the details**; retention.
3. **To the developer**: **Email the developer** and **Open a GitHub issue** (signature search),
   issue state, forks, `docs/support-bundles.md`; then the synthesized replay.

Not planned: a support chatbot, AI in diagnosis or in anything that leaves the install, screen
recording, screenshots, bundles in git or in issues, relayed GitHub comments, a break-glass status
URL, Docker socket access, read receipts. The help documents tell people they can use their
phone's own screen recorder and send the video to their editor.

**Usage review after 6 months**, written now: Reply, reminders and **Away until** are kept if they
were used; if not, they are removed. The replay follows its deletion rule.

## Testing

- **Unit tests**:
  - each check (answers, times out, "did not answer");
  - the scrubber, against real token shapes, hostnames and IPs;
  - the recipients and field lists per role (table-driven);
  - the evidence filters;
  - the catalog rules and the lock file;
  - the bundle schema, and the replay page's rejection of invalid bundles;
  - request-id binding;
  - the save line against the branch-backup record;
  - alert hysteresis;
  - `release.json` generation.
- **A canary test**: unique strings in member names, emails, draft and page titles, slugs, file
  names, page content and the note. One journey is run end to end. Then every part that can leave
  (the bundle, the issue text, Copy details, the copy-for-admin text) is searched for them in
  plain, slug, URL-encoded and base64 forms.
- **Six browser tests**, each shown to fail when its fix is reverted (checked by hand once):
  - the upload fails (J1);
  - the publish link check, including **Publish anyway** (J3);
  - the workspace will not start (J4);
  - the model key is rejected (J17);
  - the app crashes (J18);

  plus J28, the preview cannot act as you, with the preview fix.

## Gap to resolution (round 4)

| Condition (who) | Resolution |
|---|---|
| Preview fix first; CSP on `/p/`; Origin null; token rules; Referrer-Policy; expiry; automated test; SECURITY.md; advisory (author, Jordan, Riley, critic) | Phase P right after phase 0; all listed; fallback decided; advisory is the owner's call, recommended |
| Save line must cover workspace changes; where the backup is (author, critic, Riley) | Three-way comparison (backup, workspace, browser); backup is the control plane's git mirror on the server |
| Offline page still claims work is kept (Sam, Riley, critic) | Only "Last save confirmed: time" when the browser knows it; `/p/` excluded; `X-Halley` marker; auto-reload |
| Take back reveals opening (Riley, author, critic) | 10 minutes, regardless |
| Going-back promise too broad; phase 0 rollback contradiction (author, Jordan, critic, Sam) | Promise says what a database restore loses; table drop one release later; going back to `full` needs the backup |
| `update.sh` concrete; Container Manager has no backup (Sam, Priya) | Contents, places, `.env` copy, keep 5, size; **Back up now** on Status; click-by-click steps; first real run on the owner's Synology |
| New-setting warning where people update (Priya) | Email to admins on a release needing a setting; top of the release notes |
| `release.json` needs declared facts (Jordan, author, critic) | Changesets per pull request; `# required` marker; generated at release, never committed; `/releases/latest` only |
| Removal note: keys, bind mounts (Sam) | Nothing to revoke (shared key and credential); bind-mounted folders listed |
| Down-detection on real DSM; same-NAS checkers (Sam, Riley) | External uptime check is the first runbook step; DSM unhealthy notification marked unconfirmed |
| Disk caps (Sam) | Docker log caps; report retention 180 days, evidence 30 |
| A real build failure blocks the whole publish (Marcus) | Names the change and who made it; **Leave that change out** |
| Statement before building, public tickets deliberate (Helen) | `docs/support-privacy.md` written now; GitHub is a deliberate choice each time; email is the church's way |
| Forks default to the project; signature undefined; search before filing (Jordan, critic) | Build-time settings from the release workflow; image label; signature defined; search first, 👍 for repeats |
| Email the developer via the church's mail (author, Jordan, critic) | `mailto:` from the admin's own mail; no limits |
| Nobody to receive; reports off (critic, Dana) | Button replaced with "text your editor" |
| Phase 1 too wide; CI budget (author, Jordan) | Ordered pull requests of ~800 lines; +3 minutes CI budget; replay sample nightly |
| Health details public (critic) | Admin and internal only; `/healthz` "ok" |
| Alerts: default recipient, delay, recovered cap, restart loop (Helen, Priya, Sam, author) | Nobody by default; 15/30/60 min; recovered not counted; restart loop covered by the external alert |
| "Also text Marcus" names one person, fails on computers (Riley, Priya, author) | **Also send a text**; **Copy a message** without a share sheet; the link shows nothing to outsiders |
| Deletion rules for unused features (Riley) | 6-month usage review; replay deletion rule |

## Gap to resolution (round 3)

| Condition (who) | Resolution |
|---|---|
| "Don't close this page" frightening, no way out (Dana, Marcus) | The "can't check" wording says what is kept, what may not be, and what to do; no "don't close" |
| Stall help within 20 to 30 s (Dana) | Expected times in the catalog; 20 s for actions, 60 s for draft start |
| A reply, not a read receipt; deadlines; undo (Dana, Marcus, Riley) | **Reply** with one-tap answers; **needed by** date; **Take back**; no "seen by" |
| Reminders by working days and deadline; away; not to the reporter (Marcus, Riley) | Needed-by or 3 working days; **Away until**; recipients only |
| Texting stays the channel (Dana, Riley) | **Also text Marcus** with a fixed message linking the report |
| Broken link blocks the Friday publish (Marcus) | **Publish anyway** when only **Built page links** fails |
| Board statement before building; off switch; chosen recipients (Helen) | `docs/support-privacy.md` in phase 0; **Support reports on/off**, **Alerts on/off**, recipients by name |
| Simple, tested going back with a promise; warning before an update (Priya) | `update.sh --rollback` and Container Manager steps on Status, the promise in plain words, **Before you update** warnings, a migration test in CI |
| Sending without GitHub (Priya) | **Email the developer**; GitHub optional and shown as public first |
| Short blips, quiet nights; token expiry (Priya, critic) | 15 min hysteresis, recovered email, 3 per day; GitHub token expiry warning |
| Status without Docker socket (Sam, author) | Each service reports its own facts |
| Down-detection independent of Halley (Sam) | Runbook sets up a DSM rule or an uptime checker |
| Probe schedule and cost (Sam) | Listed; no model generation, no counted GitHub calls |
| `update.sh` concrete (Sam) | It exists: backups in `<project>/backups` and `/data/backups`, `--rollback`; the runbook adds the Container Manager path and retention |
| Removal note complete (Sam, Jordan) | Phase 0 list, revocation, order, prune, DSM steps, split PRs, tagged release |
| Break-glass token risks (critic, Riley, author) | Dropped; the runbook covers broken sign-in |
| Same-origin preview before phase 2 (Jordan, Riley, author, critic) | Phase 1b, its own fix with a spike; the owner decides about a public advisory |
| Saved line durable and aware of unsaved edits (author, Riley, critic) | Branch-backup time recorded per draft; unsaved edits named; "can't check" otherwise |
| Update metadata by code (author, Jordan) | `release.json` generated in CI from `.env.example`, migrations and tags |
| Catalog governance (Jordan, author, critic) | Lock file, append-only, TS unions, lint rule, two kinds of parameters, CODEOWNERS on lock and retirements |
| Upstream issues without a church token; no install id; limits (Jordan, author, critic) | Prefilled issue-form link submitted by the admin; per-bundle random id; 3 per week |
| Encryption pointless if non-personal (author) | Dropped, with the removing of parts |
| Journeys contradict the plan (all) | Journeys rewritten to revision 4 |
| Emails vs "note never leaves" (critic) | Principle 5 restated: the church's own people, including their mailboxes, are inside |
| Report routing (critic) | Recipients defined in Support settings |
| Hashed error text guessable (critic) | Error type plus the top built frame instead |
| Offline page guessing (Sam, Riley, critic) | "Can't check your work right now" |
| Replay of little value; gate it (Riley, critic, author) | Built last, one weekend, limited to the five tested journeys; measured afterwards |
| "No AI" slogan contradicted (Riley) | Principle 1 states exactly where AI is and is not |
| CI time (Jordan) | Budget; nightly if over |

## Open questions

1. Publish a GitHub security advisory with the preview patch release (recommended), or a plain
   patch-release note?
