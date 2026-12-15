# Plan: Halley support (a guided check that still works when things are broken)

Status: revision 4, for implementation. Reviewed over three rounds by the panel:

- Dana, volunteer;
- Marcus, office administrator;
- Pastor Helen;
- Sam, tech admin;
- the author;
- Priya, another church;
- Jordan, repository maintainer;
- Riley, contrarian;
- a security, privacy and product critic.

Round 3 ended with all nine at "ready with conditions". This revision answers those conditions;
see "Gap to resolution (round 3)". The journeys are in `docs/support-cujs.md`.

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
- **Is your work saved?** "Saved" means the draft's last checkpoint has reached the control
  plane's backup of the draft's branch (the branch backup that runs after every checkpoint). It
  survives the draft's workspace being lost.
  - When the browser has no newer changes: "Your changes to *Retreat* are saved (9:38pm)."
  - When the browser holds newer, unsaved edits: "Saved up to 9:38pm. Your last changes are not
    saved yet."
  - When the server cannot be asked:

    > "Halley can't check right now. Your work up to your last save is kept; anything after it
    > may not be. Leave this page open and try again in a few minutes. If it closes, come back
    > later: your draft reopens where it was last saved."

  The server records the time of each successful branch backup per draft (new column), and the
  editor knows whether it holds unsaved inline edits.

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
   - Then a second, optional button: **Also text Marcus**. It opens the phone's share sheet with
     a fixed message: "I sent a Halley report about adding a photo, with a link to it." The text
     and the report point to the same place, and nothing personal is in the message.
   - **Take back** is available until someone opens the report.

### Answers

- In the report, editors and admins have **Reply**, with one-tap answers ("On it", "Tomorrow",
  "Done", "Can't fix, here's a workaround") or a line of their own.
- The reporter sees the reply in **My reports** and as a notice in Halley.
- Nothing is shown about who has or has not opened a report.

## Who receives reports, reminders and alerts

**Admin → Support settings**:

- **Support reports on/off.** Off: no **Tell…** buttons; honest errors and the guided check stay.
- **Report recipients**: by default every editor and admin, and admins only for reports from
  editors. Admins may narrow the list.
- **Away until**: each editor or admin can set this on their own account. Reports skip them
  meanwhile.
- **Reminders**: on by default. A report not answered within its **needed by** date (or 3
  working days, Monday to Friday, when it has none) is shown again on the recipients' dashboard
  and in one reminder email. They never go to the reporter.
- **Alerts on/off, and alert recipients**: chosen by name. With nobody chosen, alerts show only
  as the dashboard banner.

## Admin → Status (no AI)

Plain, copyable text, with times shown in their time zone.

- **Each part, ✓ or ✗ with "since" and the number of failures.**
  - Every Halley service reports its own facts in its health answer: start time, how many times
    it has started, version, memory used and its limit. Nothing reads Docker's socket.
  - Parts checked: the control plane, the workspace host(s), the database, free disk on each
    volume Halley writes (and how much reports and logs use), the model service, GitHub, and
    email.
- **Settings**: each setting Halley expects, by name only: set, missing or rejected, with where
  to fix it. The expiry date of the GitHub token, when GitHub reports one, with a warning two
  weeks ahead.
- **Last successes**: the last publish, the last sign-in, the last draft start.
- **Recent errors**: filtered by part and level, with request ids. **Download logs** (this
  exists already).
- **Updates**:
  - The running version and the newest release, read from the project's public releases
    (cached, rendered as plain text, can be switched off).
  - From the newest release's `release.json`, for each release in between:
    - settings added (required or optional) and removed;
    - whether the database changes, and the oldest version you can go back to without
      restoring the backup.
  - **Before you update**, as plain warnings: "This update needs a new setting you don't have:
    `X`".
  - **Going back**: one command, `scripts/update.sh --rollback`, and the same in Container
    Manager. When the update changed the database, going back also restores the backup that
    `update.sh` took before updating; the page says so.
  - The promise, stated plainly: "Your pages are on GitHub and in your drafts; your settings are
    in `.env`. An update and going back keep both."

`release.json` is generated in CI, not written by hand. It is built from:

- the diff of `.env.example` between releases;
- the list of database migrations;
- the previous image tag.

It is attached to each release.

**Probes run on a timer and cost nothing.** Every minute they check the control plane, the
workspace hosts, the database and the disk. Every 15 minutes they check the model service
(listing models, never generating), GitHub (the rate-limit endpoint, which does not count against
the limit) and email (the driver's status). Nothing is stored beyond the current state and its
"since".

**Alerts**: a check that stays ✗ for 15 minutes:

- shows a red banner on every admin's dashboard;
- sends one email to the chosen recipients;
- sends a "recovered" email when it clears;
- sends at most 3 emails per day.

A blip that clears within 15 minutes (an overnight NAS restart) sends nothing.

**Docker healthchecks**: each service gets a shallow `/healthz` check (the process is up; the body
is fixed, with no version and no list of parts), done by a small Node probe. Container Manager
and `docker ps` then show "unhealthy". Healthchecks never depend on the database or the model, so
an outage elsewhere cannot cause a restart loop.

**When Halley itself is down**, Halley cannot say so. The runbook therefore sets up one alert that
does not depend on Halley:

- a Synology notification rule on the container's health; or
- an optional uptime checker such as Uptime Kuma, which can push to a phone.

### The runbook (`docs/runbook.md`, linked from Status and from the offline page)

For Container Manager and for SSH:

- "Halley does not answer";
- the four commands, and which container's logs to read;
- a full disk;
- a restart loop;
- going back to the previous version;
- "sign-in is broken" (how to reach Status, or read logs, without signing in).

A **printable one-page version** is meant for the office drawer.

## Degraded modes

| What is broken | What still works |
|---|---|
| The React app crashes | The crash screen shows the error type and offers **Get help with this** and **Copy details**. `/support` is a small static page with a little JavaScript. It runs the browser checks and the server checks, and sends reports. |
| The server does not answer, or the reverse proxy returns 502, 503 or 504 | The existing root-scoped Service Worker (`halley-preview-sw.js`) already serves `offline.html` for offline page loads. It will also serve it on a 502, 503 or 504 page load, unless the response is one of Halley's own. That page says: "Halley's server is not answering. It is not you. Halley can't check your work right now: anything saved before this is kept on the server." It offers **Copy a message for your admin** (a fixed text: what failed, the app version, the time) and a link to the runbook. It never caches app HTML. The Service Worker's version can be bumped to switch this off. |
| Signed out, cannot sign in | The sign-in page says why to the person who just tried ("this Google account is not on your church's list; ask your admin" or "Halley's sign-in is not answering"). `/support` without a session shows browser checks and up/down only. |
| A draft's workspace will not start | The draft check says so and says what is saved (from the branch backup). It offers **Try again**. The report carries the workspace's error code. |
| The model is down | Nothing in support needs it. Status names the setting. |
| Email is not set up or down | Everything shows in Halley: report notices, reminders, the banner. Status says whether email is on. |
| The host itself | Docker healthchecks, the independent alert from the runbook, Status's disk and restart figures. |

## Publishing: a broken link need not block Friday

The **Built page links** check stays. When it is the only failing check, editors and admins get
**Publish anyway** with the list of broken links and a confirmation ("3 links on the site will lead
nowhere until fixed"). This is recorded in the activity log. Every other failing check
(**Production build**, **Type & Astro check** and so on) still blocks the publish. The publish
screen names each broken link with its page, and **Open the page with the broken link** goes to that
page.

## The evidence

Captured by code and kept per tab, in memory and in `sessionStorage`: it survives a crash or a
reload, and is cleared on sign-out and when the tab closes. At most 200 entries or 30 minutes.
Admins can switch collection off.

- **Steps**:
  - route templates, never URLs; each draft is a per-bundle label ("draft A");
  - presses of controls that carry a support key from the catalog (the journeys' screens first);
  - error and stall codes;
  - failed requests to Halley (method, route template, status, code);
  - uncaught errors as error type plus the top frame of Halley's built code (file and function),
    never the message text.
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
  - CI proves that the production build has no `/__replay` and no fixtures, and replays one saved
    sample bundle.

## Passing it to the developer

- **The bundle** is a `.tar.gz` holding `bundle.json` (with `schema_version`) and
  `storyboard.txt`. It has a random id, made new for each bundle. Admins can view it on the report
  page and use **Download the details**. It is readable with `tar`, `less` and `jq`, and can be
  replayed in `/__replay`.
- **No encryption and no removing parts**: the bundle is non-personal by construction, so the
  admin sees all of it and sends it as it is.
- **To the developer**, chosen by an admin on the report page:
  - **Open a GitHub issue**: a link to the project's issue form
    (`.github/ISSUE_TEMPLATE/from-support.yml`) with the fields filled in. The admin submits it
    as themselves on GitHub. The page says first: "This will be public, and opened under your
    GitHub account."
  - **Email the developer**: the same text, to the support address published in
    `docs/support-bundles.md`. This needs no GitHub account.
  - Either way, the bundle id is in the text. The developer asks for the bundle when he needs it,
    and the admin sends the download.
- **Limits**: at most 3 upstream issues or emails per install per week, counted by the install.
- **Afterwards**: the report keeps the issue link. When the admin has linked an issue, its state
  (open, or closed as completed or not planned) is shown with a fixed sentence for each.
  Comments are not relayed.
- **The developer's side** (`docs/support-bundles.md`, CODEOWNERS: the author): who receives
  bundles (the author only), 90 days' retention, deletion on request, and that they are not
  pasted into third-party AI tools.

## The repository side (Jordan)

- **The issue form** `from-support.yml` has these fields:
  - code, signature, version and commit;
  - build: official image or modified;
  - area, failing checks, device class and browser family, bundle id;
  - a required confirmation that the text contains no names or church details;
  - a notice never to attach bundles.
- **Labels**: `from-support`, `needs-triage`, `type:bug`, `type:confusing`, `type:feature`,
  `type:support`, `area:*`, `needs-bundle`, `waiting-on-reporter`, `old-version`, `fork`,
  `duplicate`, `security`.
- **A small Action, with no AI**, applies these rules:
  - versions older than latest minus one get `old-version` and one canned comment;
  - modified builds get `fork`;
  - codes not in the catalog get `needs-triage`;
  - issues labelled `waiting-on-reporter` or `needs-bundle` close after 21 days.
- **Triage**: one open issue per signature, looked at weekly.
- **`SECURITY.md`**, with private vulnerability reporting turned on.
- **`release.json`** is generated in CI (see Status). Changing `.env.example` or the migrations
  without CI regenerating it fails the build. CI also runs a migration test that upgrades a
  database from the previous release.
- **The five browser tests** have a time budget. If pull-request CI goes past about 10 minutes,
  they move to a nightly job.

## The same-origin preview (its own fix, before phase 2)

The site preview runs on the app's own address (`/p/<draft>/…`) in an iframe without a sandbox.
A site's scripts can therefore read the app's storage and call Halley's API as the person who is
looking at the preview, including an admin. This predates support. It is fixed as its own piece
of work before phase 2 adds report and bundle endpoints:

- The preview iframe gets `sandbox` without `allow-same-origin`.
- The preview authenticates with a short-lived signed preview token in its path, and the preview
  routes refuse the session cookie.
- A spike first checks what this breaks: live reload, the preview's Service Worker routing, and
  inline editing through the bridge.

It ships as a patch release with a plain note. Publishing a GitHub security advisory is the
owner's decision.

## Board statement (`docs/support-privacy.md`, written before building)

One page in plain words for a church board:

- what support collects;
- what stays in the church;
- what can be sent to Halley's developer, with a real example;
- who decides to send it (the church's admins, by name in Admin → Support settings);
- who receives it, and how long it is kept;
- that the developer's replay uses made-up content, never the church's;
- that support can be switched off without affecting the website.

## Phases

0. **Remove level `full`.**
   - First, tag and publish a final release that still contains it. That release is the
     rollback target, and its images stay published. Stop building the developer image.
   - The removal lands as separate pull requests, each passing CI:
     1. compose services, profiles and `.env` keys, with a warning in `update.sh` when
        `COMPOSE_PROFILES` still names the old profile;
     2. the UI and routes, including `/next/`, the improved-version screens, invitations,
        What changed, the switch and canary admin;
     3. the packages, tests and canary launcher;
     4. a database migration dropping their tables (forward only);
     5. the docs and `docs/help/`.
   - Reports (filing, threads, My reports, on behalf of someone, email intake), uploads and the
     activity log stay.
   - Write `docs/support-privacy.md`.
   - **Removal note**, in the release notes and in `docs/upgrading.md`:
     - the containers, images, volumes and network that go away;
     - the steps in order: back up, pull the new version, stop and remove the old containers;
     - `COMPOSE_PROFILES` and the `.env` keys to delete;
     - the API key and the GitHub token `full` used, to revoke;
     - `docker image prune`, so the disk is freed;
     - the DSM steps to delete the `/next/` reverse-proxy rule;
     - that nothing in those volumes is needed;
     - how to check the result;
     - the memory and disk freed;
     - what happens if the note is skipped (the old containers keep running and should be
       stopped);
     - that going back to the tagged release brings `full` back without its data.
1. **Honest errors and Status.**
   - The catalog with its CI rules; structured logs with request ids, scrubbed when written;
     honest errors on upload, draft start, publish and sign-in, then the ratchet down to zero.
   - The two lines on errors (with the new branch-backup time), stall detection, and
     **Publish anyway** for broken links.
   - Admin → Status with probes, alerts, Support settings (alerts), Docker healthchecks,
     `release.json`, the update section, the runbook, and the offline page on 502, 503 and 504.
   - The repository side: `SECURITY.md`, the issue form, the labels, the Action.
1b. **The same-origin preview fix.**
2. **The guided check and reports**: entry points, `/support`, the checks, **Tell the
   editors/admins** with note, needed-by date, **Also text Marcus** and **Take back**, replies,
   reminders, recipients and away, the evidence and telemetry, server log entries by request id,
   the storyboard, the report page, **Download the details**.
3. **To the developer**: **Open a GitHub issue** and **Email the developer**, limits, issue state,
   `docs/support-bundles.md`, then the synthesized replay.

Every phase updates `docs/help/` for what people see, and passes `pnpm help:stale`,
`pnpm help:labels` and `pnpm help:build`.

Not planned: a support chatbot, AI in diagnosis or in anything that leaves the install, screen
recording, screenshots, bundles in git or in issues, relayed GitHub comments, a break-glass status
URL, Docker socket access, read receipts.

**Measured after phase 1 and phase 2**, for the next round of decisions:

- how many generic messages remain;
- which buttons people press (**Get help**, **Tell…**, **Also text…**);
- how often the developer needed the bundle, or the replay, beyond `storyboard.txt`;
- how alerts were noticed.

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
- **Five browser tests**, each shown to fail when its fix is reverted (checked by hand once):
  - the upload fails (J1);
  - the publish link check, including **Publish anyway** (J3);
  - the workspace will not start (J4);
  - the model key is rejected (J17);
  - the app crashes (J18).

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

1. Report retention: 180 days after closing, evidence stripped after 30 days?
2. Publish a GitHub security advisory for the same-origin preview, or a plain patch-release note?
