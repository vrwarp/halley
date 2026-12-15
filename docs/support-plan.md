# Plan: Halley support (a guided check that still works when things are broken)

Status: revision 11, for implementation; all nine reviewers ready to build. Reviewed over eleven rounds by the panel:

- Dana, volunteer;
- Marcus, office administrator;
- Pastor Helen;
- Sam, tech admin;
- the author;
- Priya, another church;
- Jordan, repository maintainer;
- Riley, contrarian;
- a security, privacy and product critic.

Round 10 ended with seven of nine at "ready to build" and two (Sam, Helen) with one condition
each, both answered here. The review history is in `docs/support-plan-history.md`. Where a claim could be
tested, it was: the preview's behaviour in a sandbox was checked in Chromium (no `Referer`, no
cookie, `Origin: null`, `localStorage` throws), which is why the preview design below changed. The journeys are in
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

CODEOWNERS (see the repository side) names the author for the lock file and retirements. `AGENTS.md` gains one rule: reuse an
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
- **Is your work saved?** The answer is about one question: can she close this now without losing
  anything? The server compares three things:
  - the **branch backup**: the copy of the draft's branch in the control plane's own git mirror, a
    bare repository in the control plane's data volume. It survives the draft's workspace being
    lost. It is already pushed **after every checkpoint** (every assistant change, inline edit and
    undo), 2 seconds after it, and paused only while a publish runs (`session-safety.ts`). So
    "saved" is the normal case. The server compares the backed-up commit with the workspace's
    current commit and whether the workspace has uncommitted files; it records the backup time per
    draft (new column).
  - the workspace's latest change: as above.
  - whether the browser holds inline edits that have not been sent yet.

  What it says:
  - All three agree: "Your changes to *Retreat* are saved (9:38pm). You can close this."
  - The backup is a few seconds behind: "Your latest change is being backed up. Keep this page
    open a minute." It turns into the first line by itself.
  - The backup is behind for longer (the mirror failed): "Saved up to 9:38pm. Your changes after
    that are in the draft but not in its backup yet. Keep this page open; if this does not change
    in a few minutes, tell your editors." (**Tell…** is right there.)
  - The server cannot be asked, or the workspace does not answer: "Halley can't check right now.
    Your draft was last backed up at 9:38pm; if this page closes, it reopens from there." When the
    browser does not know a backup time, it says so: "Halley can't check when your draft was last
    backed up." It adds: "Try again in a few minutes. If it still says this, tell your editors or
    text them."

  The time is always shown when known. Every "try again" in support comes with what to do if it
  fails a second time. On a phone, the first sentence carries the instruction ("Keep this page
  open a minute."); the rest follows on a second line.

**Who to tell, by name.** Wherever support says to tell someone, it names them, from the actual
recipients: "tell Marcus" (or "Marcus or Grace"), never "your editors". When the person reading
is themselves the one who would be told (an editor told to tell the editors, the only admin told
to tell the admin), the next step is what *they* can do instead: for an editor, "Tell Sam (admin)";
for an admin, "Open **Status**" and the runbook's matching section. File names are always shown
after the page they belong to: "the *Retreat sign-up* page (`sign-up.astro`)".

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
   - **Take back** for 10 minutes after sending, whether or not anyone has looked at it. It
     removes the report from Halley; emails already sent stay in mailboxes, and the button says
     so ("Take back (emails already sent can't be recalled)"). A reply already written stays
     visible to the person who wrote it, marked "taken back".
   - With **Support reports** switched off, the **Tell…** button is replaced by "Reports are off
     here." and **Also send a text**, with the message filled in. With reports on but every
     recipient away, it says "Nobody can receive reports right now." with the same button.
   - After one working day with no reply, the reporter gets one in-app notice: "Nobody has
     answered your report yet." with **Also send a text** to the named recipient (a person's
     mobile from her own contacts, never a number Halley fills in). That is the only thing sent
     to her about an unanswered report.

### Answers

- In the report, editors and admins have **Reply**, with one-tap answers ("On it", "Tomorrow",
  "Done", "Can't fix, here's a workaround") or a line of their own.
- The reporter sees the reply in **My reports** and as a notice in Halley. A report without a reply
  shows "No reply yet" there, plainly, plus the one-day notice above.
- Nothing is shown about who has or has not opened a report.

## Who receives reports, reminders and alerts

**Admin → Support settings**:

- **Support reports on/off.** Off: no **Tell…** buttons; honest errors and the guided check stay.
- **Report recipients**: by default every editor and admin, and admins only for reports from
  editors. Admins may narrow the list.
- **Away until**: each editor or admin can set this on their own account. Reports skip them
  meanwhile.
- **Working days**: Monday to Friday by default; admins can tick the days their office works
  (many churches work Sundays and not Mondays).
- **Reminders**: on by default. A report without a reply by the working day before its **needed
  by** date (or after 3 working days when it has none) is shown again on the recipients'
  dashboard and in one reminder email. They never go to the reporter. If every recipient has gone
  away since the report was filed, the reminder goes to all admins. An install with a single admin
  can switch reminders off.
- **Emailed-in requests** (people like Helen who email the office instead of signing in) get an
  email back when someone replies, with the reply, and one email when the recipients are reminded
  about it ("Your request is waiting. Marcus will pick it up on Tuesday. If it's for a funeral or
this Sunday, phone the church office."). The day comes from the office's working days; without
them it says "when he's next in". A recipient who is away is never named; it names one who is
not, or says "when someone is next in". Email is their only channel.
- **Alerts on/off, alert recipients, and the delay**: recipients are chosen by name from editors
  and admins. On an install with **one admin**, that admin is the recipient by default. With more
  than one admin, nobody is chosen by default (so it is never just "whoever installed Halley"):
  the alerts show as the banner, and every admin's dashboard asks "Who should be told when
  Halley breaks?" until someone chooses. The delay before an alert is 15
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
- **Email**: when email is set up, the check says what it proved ("the mail server accepted a
  sign-in at 9:12pm"), not only that settings are present. When Halley cannot send email, Status
  and every admin's dashboard say plainly: "Halley can't send email. You will not get report
  emails, alerts or update notices." Without email set up at all, Status says the same once, so an
  admin knows those emails will never come.
- **Back up now**: makes the same consistent copy of the database that the daily backup and
  `scripts/update.sh` make (`VACUUM INTO`, then an integrity check). It says where it is only
  when it knows:
  - installs whose data is a folder on the NAS (the README's Synology setup) pass that folder to
    the control plane (`HALLEY_DATA_HOST_DIR`, set in the compose file next to the folder, listed
    under "Lines to add" for existing installs); Status then names it as File Station shows it;
  - otherwise the data is in the Docker volume `halley-data`, which File Station cannot show.
    Status says exactly that, and the runbook gives the SSH commands to copy a backup out and put
    one back (`docker cp`), instead of File Station clicks.

  It says "This does not include your `.env` settings file." The 3 most recent are kept. Status
  can also check the folder it names: the control plane writes `HALLEY-DATA-<install id>.txt` in
  `/data`, and Status says "you should see this file there".
- **The pre-update copy is automatic.** In order:
  - **When**: the control plane starts on a version different from the one that last ran. Before
    running any migration, it makes a consistent copy of the database, named with both versions
    (`pre-update-1.10.0-to-1.11.0-<time>.sqlite`).
  - **Where the facts live**: "the version that last ran" is in the database (`app_version`),
    updated only after every migration has succeeded. The record of each copy, and whether a start
    on its new version has since finished its migrations, is kept **outside the database**, in
    `pre-update/state.json` next to the copies, because going back replaces the database file.
  - **Reuse**: if a copy for the same pair of versions exists and the state file says no start on
    the new version has finished since it was made, that copy is kept and no new one is made, so a
    migration that fails halfway and a container restarting in a loop never push out the good copy.
    Once an update has finished (or after going back), the next attempt at the same pair makes a
    fresh copy.
  - **Which are kept**: the two most recent pairs, outside every other count, so going back never
    removes the copy it needs. `edge` builds compare by build time, so on `edge` the copies cover
    only the last two pulls; the runbook says so.
  - **On failure**: if the copy cannot be made (a full disk, a failed integrity check), the
    half-written file is deleted and **nothing is migrated**: the control plane stops with one log
    line, `pre-update backup failed: <reason>; not migrating`, which the runbook's restart-loop
    section names. So an update through Container Manager never goes ahead without a backup;
    pressing **Back up now** first is a good habit, not the only safety.
  - **Status** shows each copy's date and versions. The going-back steps name the **one** file to
    put back for each way of updating.
  - **Tests**: a migration fails partway and the container restarts three times: the original copy
    is still the one for that pair. And: update, go back by putting the copy back, make an edit,
    update again: there is a new copy, and it contains that edit.
- **One list of backups on Status**: every kind (daily, **Back up now**, pre-update, `update.sh`),
  how many it keeps, the date of the oldest, and the space they use. Putting a database back does not bring back a photo
  deleted for good from the drafts (it lives in the drafts, not the database); the runbook says
  so in one line. This is for people who update through Container Manager, where
  `update.sh` does not run.
- The admin pages are sent with `Cache-Control: no-store`.
- **Updates**:
  - The running version and the newest release, read from the project's public releases
    (`/releases/latest` only, never pre-releases; asked once a day; rendered as plain text; can be switched
    off). When a new release needs a setting this install does not have, admins also get one email
    saying so (sent once per release; that it was sent is stored, so restarts do not repeat it;
    the same switch turns it off). The email and the release notes say, at the top: "Before
    updating, press **Back up now** on Status", and link straight to the going-back clicks. While
    those clicks have not been tried on a real NAS, **the email and the notes themselves** say so
    in the same place: "The going-back steps have not yet been tried on a Synology NAS."
  - **Lines to add to your compose file**: an update never changes an install's own copy of the
    compose file. So anything new that must go in it is listed in `release.json` (from a
    changeset of kind `compose`) and shown under "Before you update" with the exact lines. CI
    fails when the shipped compose files change without such a changeset. Healthchecks do not
    need this: they are a `HEALTHCHECK` in each image's Dockerfile and arrive with the pull.
  - From the newest release's `release.json`, for each release in between:
    - settings added (required or optional) and removed;
    - whether the database changes, and the oldest version you can go back to without
      restoring the backup.
  - **Before you update**, as plain warnings: "This update needs a new setting you don't have:
    `X`".
  - **Going back**: `scripts/update.sh --rollback`, or click by click in Container Manager (the
    runbook has the steps with the previous tag filled in from Status). When the update changed
    the database, going back also needs the backup from before the update put back; the runbook
    has those clicks too (File Station, with the container stopped; or the SSH steps when the data
    is in a Docker volume). Putting a database back moves its `-wal` and `-shm` files aside first,
    as `update.sh` already does.
  - The promise, stated plainly: "Your pages are on GitHub and in your drafts' branches; your
    settings are in `.env`. Going back keeps both. If the database backup is put back, everything
    recorded in Halley since the update is lost: reports and replies, the activity log, people
    added, new drafts' records."
  - These steps are run once on a real Synology (DSM 7.2, the owner's own install) **before** the
    first release whose notes tell admins to rely on them; that run is phase 0's own release. Until
    it has been done, Status labels the going-back steps "not yet tried on a real NAS". Removing
    the label is a release-checklist item tied to the version it was tried with, not a switch.
  - The runbook adds: after putting a database backup back, check whether anyone was added since
    the update, and tell the editors which reports and replies are gone so people can resend them.

`release.json` is assembled by the release workflow from **changesets** and attached to the
release; it is never committed. A changeset is a small file each pull request adds when it changes
something an admin must know about. It records:

- settings added (required or optional, with the default), renamed or removed;
- a database migration, and whether it is reversible, with the oldest version you can go back to
  without restoring the backup;
- whether the change is breaking.

A changeset is a YAML file in `.changes/`, checked against a Zod schema in `packages/shared`
(no outside tool). CI fails when `.env.example` or the migrations change without one.
`.env.example` marks required settings with `# required`, which CI checks against the changesets.

**Today there are no releases**: no tags and no GitHub releases. CI pushes sha-tagged images to
Docker Hub on every push to `main` and moves `latest` to them, and the shipped compose file runs
`${HALLEY_TAG:-latest}`, so a default install runs whatever `main` was when it last pulled. The
packages carry no single version (0.1.0, and 0.2.0 for `shared`). Phase R (below) changes this
before anything relies on releases. Until the first release exists, Status's update section says
"No published releases yet" and shows the running commit only.

A release is made from the changesets added between the previous tag and this one; changesets
are never deleted, so no bot commits to `main`.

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

**Docker healthchecks**: each service keeps its shallow `/healthz` check (the process is up; the body
is fixed, with no version and no list of parts), done by a small Node probe. Container Manager
and `docker ps` then show "unhealthy". Healthchecks never depend on the database or the model, so
an outage elsewhere cannot cause a restart loop.

**When Halley itself is down**, Halley cannot say so. Setting up one alert that does not depend on
Halley is the runbook's first step, not an option:

- **an external uptime check** (a free service that checks the site's public address and
  notifies a phone). Only something outside the NAS notices that the NAS itself is off. It is set
  up under the church's own email address, not a volunteer's, and the runbook has a short table
  "Outside accounts: what, whose email, who can sign in" to fill in, printed with the one-page
  version. If a free service starts charging, that goes to the church, not paid quietly by a
  volunteer, and no church money is spent on it without the church's board or council agreeing.
  Whoever reads that mailbox notices any bill, so pick a mailbox someone reads at weekends. The
  tech admin sets it up; a church without one skips it and has Status and the alerts only. It
  notifies the tech admin's phone; the runbook gives the editors one sentence for a Sunday
  morning ("Halley is down; the website itself is still up; call <name>");
- as well, Synology's own notification when a container stops unexpectedly. Both that and
  notifying on "unhealthy" are unconfirmed; the runbook says so until they are checked on a real
  DSM 7.2;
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

- (the images already have a `HEALTHCHECK` each; it stays);
- it backs up the database only (a consistent copy, with an integrity check) to
  `/data/backups/pre-update-<time>.sqlite` in the data volume, and copies it to
  `<project folder>/backups/<time>/` on the host;
- it also copies `.env` there (new), with permissions 600 like the database copy; `--no-env-copy`
  skips it;
- it keeps the 5 most recent update backups in **both** places, `.env` copies included (new,
  `--keep N`); the daily backups keep 7, as today (`HALLEY_DB_BACKUP_KEEP`);
- the runbook, and its one-page printout, say in bold: **this folder holds your keys and passwords. Do not put the Halley
  project folder in a shared folder others can browse, or in one that is synced or backed up
  anywhere you would not put `.env`.**
- the size is the size of the database, a few MB for a typical church.

**Logs and retention on the NAS**:

- The compose files cap Docker's logs at 3 files of 10 MB per service.
- Closed reports are kept 180 days; their evidence and telemetry are removed after 30 days.

## Degraded modes

| What is broken | What still works |
|---|---|
| The React app crashes | The crash screen shows the error type and offers **Get help with this** and **Copy details**. `/support` is a small static page with a little JavaScript. It runs the browser checks and the server checks, and sends reports. |
| The server does not answer, or the reverse proxy returns 502, 503 or 504 | The existing root-scoped Service Worker (`halley-preview-sw.js`) already serves `offline.html` for offline page loads of the app. It will also serve it on a 502, 503 or 504 page load of the app, never for `/p/` preview pages, and never when the response carries Halley's own `X-Halley` header (so Halley's own errors are not masked). The page says: "Halley's server is not answering. It is not you. Halley can't check your work right now." When the browser knows the branch-backup time the server last reported, the page shows it ("Last backup confirmed: 9:38pm"), and nothing else about her work. It offers **Copy a message for your admin** (a fixed text: what failed, the app version, the time) and a link to the runbook. It reloads by itself once Halley answers again. It never caches app HTML. The Service Worker's version can be bumped to switch this off. Before building, check that the worker really controls app page loads; the preview fix must keep this working. |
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
- **A change that breaks the site.** When **Production build** or **Type & Astro check** fails,
  the publish screen names, in plain words, the page the failure points to and then its file,
  where Halley can tell from the check's output (Astro, Vite and TypeScript each name a file; when
  none is named, it says so).
  - When that file was changed in this draft, it names the change by its checkpoint title and
    time, largest ("*Add the retreat sign-up form*, Thursday 8:12pm"), then the page and file. It
    does not name a person: the assistant usually wrote the code.
  - It offers **Publish without this page**. Publishing already has a mechanism to leave files out
    of a publish (`excludePaths`, today only reachable from undo drafts). It commits a revert of
    those files before pushing, and on success the draft becomes published and read-only, so on
    its own the left-out change would be lost. So Halley **creates a continuation draft
    automatically**, by this mechanism (not the existing **Make a copy**, which starts fresh and
    belongs to whoever pressed it):
    - before pushing, the commit with everything (`preExcludeSha`) is pushed to the control
      plane's mirror under a kept ref, so it does not depend on the workspace surviving;
    - the kept ref is `refs/heads/halley/kept/<draft>/<run>` (the mirror accepts only
      `refs/heads/halley/*`); the ref itself is never pushed to GitHub (its content is, as the
      parent of the exclude commit in the pull request's branch, which **Delete for good** knows).
      It is deleted once the continuation exists;
    - a **continuation-pending record** (its own table: session, run id, `pre_exclude_sha`, the
      left-out paths, the original owner, state, attempts, the continuation's id) is written in
      the same transaction that records the merge, **before** the publish run's row is deleted
      (`markPublished`, `failDeploy` and the retry paths all delete it), and cleared only when the
      continuation exists;
    - **when the publish run's merge commit is recorded**, by one function that every path
      calls (the normal finish, a merge whose deploy check failed, resuming after a control-plane
      restart, and a pull request merged by hand on GitHub), the control plane builds the
      continuation's branch in the mirror, with no workspace running: it fetches the merged `main`
      commit (publishing squash-merges, so `preExcludeSha` is never part of `main`) and adds the
      left-out paths taken from `preExcludeSha`, deletions included, as one checkpoint. It is a
      stored step, once per publish run: it survives a restart, is retried, and **Try again**
      never makes a second draft;
    - it is owned by the **original draft's owner** (Dana, not Marcus), with `parentSessionId` and
      the title "Continued: Retreat", or "Continued: Retreat (2)" if that exists (never
      "Continued: Continued:");
    - if building it fails, the publish screen says so with a code, and that the change is still
      kept in the published draft's history (the kept ref), and Marcus gets **Try again**;
    - a test moves `main` (another draft published in between) and uses a contributor as the
      original owner; it asserts that the continuation starts from the merged commit, that its
      difference from `main` is exactly the left-out files, and that its owner can edit it. It
      also covers a control-plane restart during `waiting_ci` and a merge whose deploy check
      failed, asserting that the pending record survives `failDeploy` and that **Try again**
      makes exactly one draft.

    The continuation opens with one line at the top: "This holds the *Retreat sign-up* page that
    didn't go out on Friday 12 December. Make any fixes here. If it's no longer needed, you can
    delete this draft." A continuation with no new changes after 30 days is listed on the editors'
    dashboard once ("Not needed any more?"); nothing is deleted by itself.
    `docs/help/publishing.md` (which today says there is no way to publish only part of a draft)
    changes with it.
  - The screen says exactly what will happen, before he confirms: "The *Retreat sign-up* page
    will not be published. Its changes move to a new draft, *Continued: Retreat*, for next time."
    When the left-out file is an existing page, it says so loudly: "The live *Bulletin* page will
    stay as it is now (last week's)." When the file is new in this draft, any page that links to
    it is named too, because leaving it out can break that link.
  - When the failing file is shared by other changed pages (a layout or component), leaving it out
    can make the next file fail. After two files have been left out, the screen stops offering it:
    "This draft needs fixing before it can go live," with **Ask the assistant to fix this** (the
    message pre-filled with the check's output) and **Get help with this**.
  - Everyone who made a checkpoint touching that file gets one in-app notice, by page name: "The
    *Retreat sign-up* page was left out of this week's publish because the website would not build
    with it. Its changes are in the draft *Continued: Retreat*. You don't need to do anything now;
    Marcus will sort it out, or text him if it's urgent." Nobody is told they broke anything.
  - When the failing file was not changed in this draft: "This problem is already on the live site,
    not in your draft," with the role-aware next step ("Tell Sam (admin)", or for an admin,
    **Status** and the runbook) and **Get help with this**.
  - These checks still block publishing; nothing that fails to build goes live.
- **Removing something for good.** Leaving a page out of a publish only keeps it off the site.
  For something that must never be published, or must come down (a photo without permission, a
  private detail), editors and admins have **Delete for good** on a photo, page or file. It is
  built **after phase 1's steps 3 to 9** (it is rare, and Dana's and Marcus's own requests come
  first), as three pull requests, and may slip without holding anything else back. Its rule is
  principle 3: it reports what it found and did, never what it attempted, and it says plainly
  what it cannot do.
  - **Finding it.** Halley re-encodes what it is given (uploads become WebP with a thumbnail, the
    image tool writes new files, the copy given to the assistant is resized), so it does not search
    by bytes. It follows **where the photo came from**: each upload's staged id, the files the image
    tool made from it, the paths those files had in every draft branch, and the
    `[Uploaded Image] stagedId=…` marker in the assistant's stored conversation. The confirmation
    lists every place found ("in Dana's draft *Youth camp*, Grace's copy of it, *Continued: Youth
    camp*, and **on your live website** since Friday"). The result says "no copy of this photo as
    Halley stored it"; it adds "If someone saved the same photo again from their phone, that is a
    separate file: look on the pages listed."
  - **In drafts** (every draft that added it, copies and continuation drafts included), one draft
    at a time, so the NAS is never asked to start several workspaces at once:
    1. writes to that draft are refused with a code ("This draft is being cleaned; try again in a
       minute");
    2. a final backup of the workspace is taken under its repository lock, so no recent edit is
       lost, and a per-draft backup hold is set (released in a `finally`, even on failure);
    3. the workspace is stopped (a stopped one is not started);
    4. in the mirror, the draft's own commits since it started are rebuilt as one commit without
       the photo's files. "Undo will not be able to go back past this point";
    5. the workspace is re-created from the rewritten branch, which removes autosave and undo refs,
       reflogs, `ORIG_HEAD`, build output and the staged upload with it;
    6. in the assistant's stored conversation (`pi.sqlite`), each image with that staged id is
       replaced by "removed for good"; then the database is `VACUUM`ed and its WAL checkpointed,
       and old `pi.sqlite.before-restore-*` files are removed. The chat transcripts the control plane
       keeps (`transcript_captures`, `session_archives`) are cleaned the same way;
    7. its screenshots and publish snapshots are deleted.
  - **Then it checks**: every workspace's object store (not only the affected ones: **Make a copy**
    clones the whole object store) and every mirror ref, the stored conversations and the upload
    store, by the same origin trail. Objects reachable from `main`'s history are **excluded** from
    this search and reported separately as "in your website's history" (see below), so the result
    never contradicts itself; a test pins that rule. Where the search finds an unreferenced
    leftover (for example in a copied workspace), it runs `git gc --prune=now` there and searches
    again. The result screen reports what this found. Tests: a photo deleted while another draft holding it is open, whose owner
    makes an inline edit straight after; and a checkpoint made under 2 seconds before the delete,
    which is kept, minus the photo.
  - **Already on the live website** (it reached `main`):
    - the screen says first: "This photo is on your live website now."
    - **Remove it from the website** prepares a removal draft **from the live site**, so only the
      removal is published, nothing anyone else is still working on. It deletes the photo's files
      and lists every page that uses it; the assistant's message box is pre-filled with "Remove
      *bonfire.jpg* and every place it is used", so the pages are fixed before the removal is
      published through the normal checks (a missing picture would otherwise fail them). Until
      that publish has merged, **Unfinished: photo still on your live website** stays on the
      dashboard of every admin and of the person who pressed the button.
    - open drafts that only have the photo because they started from the live site are not
      rewritten: the screen names them ("still in 4 open drafts' starting point; it leaves their
      pages when they next take in the live site") and their owners are told.
    - **it stays in your website's history.** Removing a file from a website does not remove it
      from the website's history: the earlier versions still contain it, in Halley's own copies
      and on GitHub. The screen says so plainly: "Your website's history on GitHub is **public**:
      anyone can still find this photo there by looking through earlier versions." (or "private:
      only people who can sign in to the GitHub account *stmarks-web*"). Taking it out of history
      is a rare, careful job for whoever holds that GitHub account: the runbook's **Removing
      something from your website's history** page gives the steps (briefly lifting the branch
      protection, rewriting the history with `git filter-repo`, pushing, asking GitHub to purge its
      cached copies). Halley's own copies of the history are cleaned by the same page's last steps,
      which are a procedure, not a button: publish or delete the open drafts first, then stop
      Halley, remove the mirror's folder or volume, and start it again, so Halley clones the
      cleaned history afresh. The steps start with whose account is needed: "This
      needs someone who can sign in to GitHub as *stmarks-web*, the account whose access Halley
      uses (to check: go to github.com and sign in with that name). If you don't know who that is,
      it's the person who set up Halley." **Unfinished: photo still in your website's history**
      stays on the admins' dashboards until an admin clears it; the runbook page ends with how to
      check that GitHub no longer has it. An admin can mark it "Asked the person who holds the
      account", after which it shows once a week instead of every day. (An automatic daily check
      comes in a later version, if the feature is used.)
    - a photo that only ever reached GitHub in a pull request for review (never merged) is in that
      pull request's history; the runbook covers that case too, with the same **Unfinished** item.
  - **What it says it does not change**, in plain words:
    - "This photo was given to the AI assistant on Thursday and sent to the AI service then.
      Halley has stopped sending it, but cannot take back what was sent. What the service does
      with it depends on its terms: see **Admin → AI service**." (That page links the chosen
      service's data policy.)
    - "Earlier messages in this draft's chat may still describe it."
    - **Backups**: "Halley's backups made before now may still contain it, in the chat records
      they copy: daily backups for 7 days, update backups until 5 newer ones
      exist, and the copies made before an update until two more updates (which can be months).
      Your NAS's own backups follow its settings."
    - **Email**: Halley deletes its own copy of an email the photo came in with. The church's
      mailbox (for example `office@`) is not touched; the screen says "The email is still in the
      office@ mailbox; delete it there if you want." (Deleting it from the mailbox for you comes
      in a later version.)
    - Whether the chat records the control plane keeps (`transcript_captures`,
      `session_archives`) hold the image itself or only a marker is checked when this is built,
      and the backup sentence is worded from that fact.
  - **The result screen never starts with "Done"** while anything is left. It starts with what is
    true: "Removed from Halley's drafts. Still on your live website until *Remove bonfire.jpg* is
    published, and in your website's history on GitHub (public). Sam has been told." The removal
    draft's **Publish** button is on that same screen. The person
    named is never someone who is away. People who do not need to act are told "You don't need to
    do anything else." Only when nothing is left does it say "Done."
  - **Who is told**: the owner of every affected draft, kindly: "The photo *bonfire.jpg* was
    deleted for good from your draft *Youth camp* by Marcus, because it must not be published.
    Please don't add it again. You don't need to do anything else."
  - **The confirmation** names what is deleted and where it was found, says "This can't be undone",
    and on a phone needs a second, separate tap on a button that appears only after the first.
  - It is recorded in the activity log without the file's content.

  **Publish without this page** is never the tool for this; the help documents say so.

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
    church's way): the page shows the support address and the fixed text, each with **Copy**, for
    people who use email in a browser, and an **Open in my email program** link (`mailto:`). The
    admin sends it; Halley sends nothing. The text is the same as the example in
    `docs/support-privacy.md`; a test builds that example from a fixture and fails when the two
    differ.
  - **Open a GitHub issue**: the page first says "This will be public, and opened under your GitHub
    account." It then opens a GitHub search for the exact text `sig:<signature>` among `from-support` issues.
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
  bundles (the author, who owns the repository, only; "maintainer" in this plan means the
  repository maintainer role, who does not receive bundles), 90 days' retention, deletion on request, and that the developer
  sees the sender's email address or GitHub name. It says honestly that the developer works with
  AI coding tools on their own computer, where a bundle is opened, so those tools may read it;
  that is why a bundle is built to contain nothing about the church's people or content.

## The repository side (Jordan)

- **The issue form** `from-support.yml` has these fields:
  - code, version and commit;
  - signature, in its own field, written as `sig:<signature>`; the admin's search quotes it
    (`"sig:E_DRAFT_START_TIMEOUT"`). Phase 3's first pull request tries that search against real
    GitHub issues and records the result in `docs/support-bundles.md` (GitHub splits on
    punctuation);
  - area, failing checks, device class and browser family, bundle id;
  - build (filled in from the image label; it is editable text, so triage trusts it, nothing
    else does);
  - a required confirmation that the text contains no names or church details;
  - a notice never to attach bundles.
- **`.github/ISSUE_TEMPLATE/config.yml`** turns off blank issues and points setup and how-to
  questions to the runbook and the help documents.
- **Required checks** are only jobs that run on pull requests (`verify`, the starter template,
  the smoke test, compose and scripts, Pester, the two `dockerhub-pr.yml` builds), with names
  copied from a real pull-request run; never the push-only Docker Hub jobs.
- **Labels**, to start: `from-support`, `needs-triage`, `needs-bundle`, `waiting-on-reporter`,
  `old-version`, `edge`, `fork`, `unknown-code`, `duplicate`, `security`. Others are added when a
  real issue needs one.
- **A small Action, with no AI**, triggered only on `issues` `opened` and `edited` (never
  `pull_request_target`), with only `issues: write` and `contents: read` permission, reading the issue's fields
  through `env` or `github-script` and never by putting the issue body into a shell command,
  applies these rules:
  - versions older than latest minus one get `old-version` and one canned comment;
  - issues whose build field says modified get `fork` (a hint for triage, not proof);
  - every issue from the form arrives with `from-support` and `needs-triage` (set by the form's
    own `labels:`);
  - codes not in the catalog also get `unknown-code`;
  - a new issue whose `sig:` field exactly matches an open issue gets a comment linking it and
    `duplicate`;
  - (in a separate scheduled workflow with only `issues: write`, which never reads issue bodies)
    issues labelled `waiting-on-reporter` close after 21 days (`needs-bundle` never closes by
    itself, because bundles arrive privately).
- **Triage**: one open issue per signature; repeats are 👍s. No promised cadence.
- **`SECURITY.md`**, with private vulnerability reporting turned on, now.
- **`release.json`**: from changesets (see Status). CI also runs a migration test that upgrades a
  database from the previous release.
- **Pull requests stay reviewable**: about 800 changed lines at most, excluding generated files,
  lock files and fixtures, with their help documents in the same pull request. A CI check
  enforces it, re-running when labels change; the owner can override it with the `large-pr` label.
  Deletions do not count, so phase 0's removals do not need it.
- **`CODEOWNERS`** (new): the author for the catalog's lock file and retirements,
  `.github/workflows/**`, `.changes/` schema and the four documents below. With one author it is
  documentation of who owns what, not a control.
- **Branch protection on `main`**, now, not at the end of phase R: required status checks (named by
  job, so renaming a CI job updates protection in the same pull request; branches need not be up
  to date), no force-push, no deletion, enforced for admins too. The existing workflows get a
  top-level `permissions: contents: read`. Halley is written mostly by its author with
  coding agents, under one account, and GitHub does not let anyone approve their own pull
  request, so a mandatory second-person review on every pull request would either stop all work
  or be bypassed. The human gate is where releases leave the repository: the `release`
  environment's approval and the `v*` tag ruleset. That approval is given by the same person who
  pushed the tag, so it is a deliberate pause, not a second pair of eyes; "prevent self-review"
  stays off, or nothing would ship. If a second maintainer joins, one approving
  review and code-owner review are added then. **This is the owner's decision** (see open
  questions).
- **Bundles never enter the repository**: a fixed file name pattern for bundles in `.gitignore`,
  and a CI check that rejects any file that looks like a bundle (`bundle.json` with
  `schema_version`, or its tarball) outside the one synthetic fixture. The nightly sample bundle
  is generated from fixtures, never a real one.
- **The new browser tests** may add at most about 3 minutes to the pull-request CI run, measured as
  the median of the last 10 runs before phase 1 (the main job's limit is 20 minutes); beyond that
  they run nightly. WebKit runs of J28 are nightly, plus once before each release.
- **Review load, written down**: with one author and coding agents, the merge rate is the owner's
  review rate. Phases R, 0 and P come first; the rest follows at that pace.
- **Documents outside `help:stale`** (`runbook.md`, `upgrading.md`, `support-privacy.md`,
  `support-bundles.md`) are owned by the author in CODEOWNERS and checked by the release
  checklist.

## The same-origin preview (fixed first)

The site preview runs on the app's own address (`/p/<draft>/…`) in an iframe without a sandbox. A
site's scripts and packages, including AI-written page code, can therefore read the app's storage
and call Halley's API as the person looking at the preview, including an admin. That is outside
code acting as a member, which is the boundary this plan guards. It predates support. This plan,
which describes it, is in a public repository, so the fix (phase P) **starts now, in parallel with
phase 0, and ships as soon as it is ready**. The release order is fixed, and written into the
release checklist before R's first pull request merges:

1. **First tag** (R day): R's first pull request (stop `main` moving `latest`, the tag workflow,
   the version stamped from the tag) merges and the first `v*` release is cut the same day, so
   installs never stop receiving updates.
2. **P's patch release**, cut when P is ready. **It is also the final release that still has level
   `full`**: phase 0's removal pull requests may be opened and reviewed meanwhile, but merge only
   after this tag. So the rollback target includes the fix. Going back to the first tag, or to an
   untagged image, brings the preview problem back, and its notes say so.
3. The release without `full`.

Admins hear about P through the GitHub release and a pinned issue. The README says now, before P,
how to get GitHub's email for new releases (**Watch → Custom → Releases**). Status's own update
check comes in phase 1; once it exists, a release marked as a security fix shows a red line on
every admin's dashboard.

**What a sandbox does, tested.** In Chromium, a document served with `Content-Security-Policy:
sandbox allow-scripts` inside `<iframe sandbox="allow-scripts">`:

- sends **no `Referer`** and **no cookie** with its own requests to Halley's host, even with
  `Referrer-Policy: same-origin` (its origin is opaque, so every request is cross-origin);
- sends `Origin: null` on `fetch`, and the response is blocked by CORS;
- throws on `localStorage`;
- but a stylesheet it loads sends its own address as the `Referer` for the stylesheet's `url()`s.

So routing the preview's root-relative requests by `Referer`, as revision 6 planned, does not
work, and the preview cannot rely on the session cookie at all. Chromium is the only browser
tested so far: the same checks run on WebKit (Safari's engine) in CI before P's release, and
nightly after it. The design:

- **A preview key in the path, kept with the draft.** Each draft's preview lives at
  `/p/<draft>~<key>/`: `~` cannot appear in a draft id, and the key is 22 URL-safe characters.
  The key is random, read-only and for one draft. It is stored in the database with the draft,
  so it survives workspace restarts, idle reaping and cold starts, and preview tabs and review
  links keep working. It is Astro's `base` (`computePreviewBase`), so Astro's own links and assets
  carry it. A warm-pool slot mints its key when it starts (`warm-pool.ts` bakes the base then), and
  the draft adopts that key when it claims the slot, so warm starts stay fast. It changes only
  when an editor presses **New preview link** (restarting that draft's workspace). Nothing rotates
  it automatically when someone loses access: for a small church, the read-only key and that
  button are enough. Every internal caller that goes straight to
  the preview uses the keyed base: screenshots and the `sessionPrefix` check in
  `routes/internal.ts`, the fallbacks in `review.ts` and `publish-snapshots.ts`, and the starting
  page's health address. A copied preview address gives read access to one draft, which is usually about to be
  public anyway; that is acceptable for a small church.
- **Everything under `/p/` authenticates by key alone**: pages, assets, the editor's read
  endpoints (`inspect`, `styles`, `routes`, `images`) and the health poll. None of it looks at the
  session cookie. A wrong or old key gets "This preview has expired. Open the draft again."
- **Cross-origin from the sandbox.** Because the preview's origin is opaque, its module scripts,
  fonts and the editor's own reads are cross-origin requests to Halley. Every `/p/` response
  carries `Access-Control-Allow-Origin: *` (never with credentials), and `/p/` answers preflight
  requests for the editor's JSON reads. Nothing under `/p/` is secret beyond the key in its
  address.
- **The old cookie route goes.** `/__halley_p/<draft>/…` (served by `handleServiceWorkerRewrite`,
  authenticated by cookie, at the app's own address) existed only for the Service Worker's preview
  routing. It is deleted, with the worker's rewrite and its `clientSessions` map, and `__halley_p`
  is removed from the `Referer` pattern in `static.ts` (and its other checks in `static.ts`, and the
  worker's `isReservedTopLevelPath` and `extractSessionFromUrl`). The worker's "preview tab isolation" job
  ends; it keeps only the app shell and the offline page, and a comment says why it must not
  control preview pages again.
- **No WebSockets under `/p/`.** Astro runs with `hmr: false`, so every WebSocket upgrade under
  `/p/` is refused, and the `/p/` and `vite-hmr` paths in `ws-bridge.ts` are deleted.
- **Root-relative addresses are rewritten by the server.** The control plane already proxies every
  preview response. For `text/html` and `text/css` responses under `/p/`, it rewrites
  root-relative addresses (`src`, `href`, `srcset`, `action`, `poster`, `url()` in stylesheets,
  `<style>` blocks and `style=""` attributes, `@import`, and `Location` on redirects) to the
  keyed base, as the response streams (large responses are never held whole in memory), so `<img src="/images/x.png">` written by hand or by
  the assistant loads. Stylesheet `url()`s it misses still work, because a stylesheet sends a keyed
  `Referer`; the existing `Referer` routing in `static.ts` stays for that case only, splits
  `<draft>~<key>` and checks the key. Every `/p/` response, stylesheets included, sends
  `Referrer-Policy: same-origin`: tested in Chromium, a stylesheet then still sends its keyed
  address to Halley and sends nothing to a font or image on another site, so the key does not
  leak to third parties that way. (A site's own analytics script can still read the address; the
  key only reads one draft, and the help documents do not call preview links private.) Addresses built in the site's JavaScript at run time are not rewritten: they fail **in the
  preview only**, never on the published site, and the help documents say so.
- **Sandbox.** The iframe gets `sandbox="allow-scripts allow-forms allow-popups allow-modals"`
  without `allow-same-origin`. **Every response the preview can receive**, under `/p/` and through
  the `Referer` routing, carries `Content-Security-Policy: sandbox allow-scripts allow-forms
  allow-popups allow-modals`. A document request (`Sec-Fetch-Dest: document` or `iframe`) that
  arrives through the `Referer` routing is redirected to its keyed `/p/` address instead of being
  served at the app's own address. So a preview opened in its own tab, which escapes with
  `location = '/x'`, gets either the sandboxed preview or the real app in a fresh page with none of
  its own script.
- **What the sandbox breaks in the preview, accepted**: site scripts that use `localStorage` or
  `document.cookie` (cookie banners, theme switches) fail; embedded YouTube livestreams and maps
  inherit the sandbox and may show blank. The preview shows a one-line notice when an embed is on
  the page, and the help documents explain it. The published site is unaffected.
- **Live reload** is already driven by the app (Astro runs with `hmr: false`; the app posts
  `halley:reload` and polls `/__editor/health`). The app's direct `win.location.reload()` becomes
  a message, and the preview's reload listener checks `e.source === parent` instead of
  `e.origin === location.origin` (which is `"null"` in a sandbox).
- **The bridge** (`usePreviewBridge.ts` and the preview's script) uses messages only: the app posts
  to that frame's window with target `*` and never puts anything secret in a message; it accepts
  a message only when its source is that frame's window. The preview accepts messages only from
  its parent. The app no longer reads the frame's document or window. **Messages from the frame
  are untrusted input**: the app maps a fixed list of message types (save an inline edit, restart
  the workspace, report load state and history) to fixed endpoints for the draft it has open, and
  never takes a draft id, path or endpoint from a message. The list covers everything the
  preview's script calls today: save an inline edit, undo, redo, `mutate`, `patch`,
  `upload-image` (the file is passed in the message and uploaded by the app), restart the
  workspace, and report load state and history.
- **Writes go through the app.** Inline-edit saves (today `POST /p/<draft>/__editor/*` with the
  cookie), the other edits above, and the restart button on the starting and crash pages become
  messages to the app, which calls new `/api/sessions/:id/editor/*` routes with the session
  cookie. The checks the
  preview route applies today (`canSteerSession`, the proposal lock, published or browse-only
  drafts) move with the call. In its own tab, the starting page says "Open the draft to restart
  it." The preview's own routes become read-only.
- **The API checks `Origin`** (new middleware, none exists today). Phase P also lists every `GET`
  under `/api/*` that changes something (invitation or confirmation links), because a top-level
  `GET` from a sandboxed popup still carries the `Lax` cookie and no `Origin`; each becomes a
  `POST` behind a page with a button. The middleware: on `/api/*` only, it refuses
  `Origin: null` always and a foreign origin on state-changing methods, and allows a missing
  `Origin`. `/internal/*`, the OAuth callback and inbound email are left alone. The session cookie
  stays `SameSite=Lax`.
- **The log scrubber removes preview keys**, and a publish hygiene check rejects a committed file
  that contains a `/p/<draft>~` address (the assistant could copy one from `import.meta.env.BASE_URL`).
- **Fallback for everything else**: anything the spike finds broken that is not listed above is
  degraded or switched off in the preview; addresses built in the site's JavaScript fail in the
  preview only, with a notice. J28 failing on Chromium blocks the release. On WebKit, J28's
  **security** checks (no API call from the frame or its own tab, no draft content at the app's
  address) must pass for the release to be called a security fix for Safari; if they do not, the
  release still ships for everyone else and its notes say "Safari is not yet protected". Other
  WebKit gaps (things that work less well) go to the owner's decision within a week. Nothing else the
  spike finds delays it. Links in the preview to other sites open sandboxed and may not work in
  the preview.
- **J28 is an automated browser test**, on Chromium and WebKit, on an ordinary site written by the
  assistant. It holds a table of every way into the preview proxy, and fails when a new one appears
  without a row. A site script cannot call the API from the frame, nor from the preview in its own
  tab, including after `location = '/x'`, `location = '/__halley_p/<draft>/'` and a keyless
  `/p/<draft>/`; none of these serves draft content at the app's address. In the same test `/images/x.png` renders, a CSS background loads, live
  reload works, and an inline edit saves through the app. It fails when the sandbox, the CSP
  header, the rewrite or the key check is removed.
- **Pull requests**, each shippable: (1) the bridge rewrite, with writes, restart and reload going
  through the app (works without the sandbox too); (2) the stored key in the base path with the
  warm pool, key-only authentication and CORS under `/p/`, internal callers, the hygiene check;
  (3) the HTML and CSS rewrite; (4) deleting `/__halley_p/` and the worker's preview routing and
  WebSocket paths, the sandbox, the CSP headers, the document redirect, the `Origin` middleware,
  J28 on both browsers.
- **`SECURITY.md`** and private vulnerability reporting are turned on now, before any code. A
  GitHub security advisory, published with the patch release, is the owner's decision; the panel
  recommends it.
- **Considered and not chosen**: serving the preview from a second origin. Another port on the
  same host still receives the session cookie, so it is weaker than the sandbox; another host name
  needs DNS and a certificate at every install. It is not a fallback.

## Board statement (`docs/support-privacy.md`, written now)

One page in plain words for a church board (written with this revision, before building):

- what support collects;
- what stays in the church;
- what can be sent to Halley's developer, with a real example;
- who decides to send it (any of the church's admins, one report at a time);
- that a copy of an emailed text also stays in the sending admin's own "sent" folder;
- who receives it, and how long it is kept;
- that the developer's replay uses made-up content, never the church's;
- that support can be switched off without affecting the website.

## Phases

Every step below is one pull request of about 800 changed lines at most (excluding generated
files), with its help documents, shippable on its own.

R. **A release process**, before phase 0's first removal pull request merges:
   - pushes to `main` keep their immutable sha tags (and an `edge` tag) but **no longer move
     `latest`**; only a `v*` tag release moves `latest` and adds the version tag;
   - one version number, stamped from the tag into every image and package, shown on Status, in
     **Copy details** and in the issue form;
   - the release workflow builds all three images (the developer image too, until phase 0's
     compose change removes it), labels them as official, stamps the build-time
     support settings (issue-form and support addresses), pushes them (each Dockerfile has its
     own `HEALTHCHECK` line, so `edge` builds and forks have it too) to
     Docker Hub, and creates the GitHub release; later it attaches `release.json` and keeps the
     source maps in the image;
   - Docker Hub credentials only in environments, none at repository level: an `edge`
     environment usable from `main` only, and a `release` environment usable from `v*` tags only,
     which needs the owner's approval for each run; plus a tag ruleset on `v*`. A Docker Hub token
     can push any tag, so this is what stops a pushed branch with an edited workflow from moving
     `latest`;
   - the first pull request (stop moving `latest`, add the tag workflow) lands on the same day as
     the first `v*` release, so default installs never stop receiving updates;
   - `edge` and sha builds carry the version `edge-<sha>`; the issue Action labels them `edge` and
     never `old-version`;
   - `release.json` is cumulative (each release lists every change since the oldest release Status
     can go back to), so Status reading `/releases/latest` alone can show everything in between;
   - release tags on Docker Hub are never deleted, so digests pinned in `upgrading.md` stay;
   - `.changes/` with its schema and CI check (kinds include `setting`, `migration` and `compose`);
   - `CODEOWNERS` and the pull-request size check; `SECURITY.md`;
   - owner: the author builds it; the repository maintainer reviews it.
   Owner actions, before any phase-P or phase-0 merge, each checked with `gh api` rather than
   assumed: private vulnerability reporting on and `SECURITY.md` merged; branch protection on
   `main`; the tag ruleset; the two environments holding the Docker Hub credentials; the
   repository-level Docker Hub secrets **deleted** and the token **rotated** (it has been readable
   by every workflow on `main`). The migration test seeds its database
   from the first tagged release.
0. **Remove level `full`.**
   - The final release that still contains it is P's patch release (the second tag; see the
     release order). That release is the rollback target. Removal pull requests are opened only
     when P's last pull request is in review, and merged after its tag. If P is not tagged within
     6 weeks of phase R's first tag, the final release with `full` is cut anyway, its notes say
     plainly that the preview problem is not fixed in it, and phase 0 goes ahead. `docs/upgrading.md` pins its images by digest. Stop building the
     developer image.
   - The branch backup stays: `session-safety.ts` and `backupSessionBranch` are kept, and the
     removal only takes out the canary's own callers.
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
     - the containers, images and network that go away, and the Docker volumes by name
       (`halley-developer`, `halley-canary-workspaces`, `halley-builds`, checked against the old
       compose files when writing the note). Container Manager on DSM 7.2 may have no screen for
       deleting volumes, so the note gives the SSH commands (`docker volume rm …`). Folders are
       mentioned only for installs that changed those volumes into folders by hand;
     - the steps in order: back up, pull the new version, stop and remove the old containers;
     - `COMPOSE_PROFILES` and the `.env` keys to delete;
     - that the developer used the install's own model key and GitHub credential through the
       control plane: **nothing to revoke**; only `HALLEY_DEVELOPER_TOKEN`, if set, goes;
     - `docker image prune`, so the disk is freed;
     - the DSM steps to delete the `/next/` reverse-proxy rule;
     - that nothing in those volumes is needed;
     - how to check the result, and the memory and disk freed;
     - what happens if the note is skipped (the old containers keep running and should be stopped).
P. **The same-origin preview fix**, in parallel with phase 0, as its own patch release as soon as
   it is ready (see its section; three pull requests).
1. **Honest errors and Status**, in this order:
   1. structured logs with request ids, scrubbed when written; **Copy details**; log caps as
      "lines to add" to the compose file; the runbook with the independent alert as its first
      step;
   2. **Publish anyway** for broken links; naming the failing page, file and change, and "already
      on the live site";
   2b. **Publish without this page** with the automatic continuation draft, the notice and the
      cap;
   3. the catalog with its CI rules (lock file, unions, lint rule, ratchet);
   4. honest errors on upload, draft start, publish and sign-in;
   5. the save line (branch-backup time) and stall detection;
   6. Admin → Status: parts, settings, last successes, recent errors, **Back up now**;
   7. probes, alerts and Support settings (alerts);
   8. changesets, `release.json` and the update section; `update.sh` keeping 5 backups and `.env`;
   9. the offline page on 502, 503 and 504;
   10. **Delete for good**, as three pull requests (inside Halley; the live website; the dashboard
      items and the runbook page). It may slip without holding anything else back. The daily
      GitHub check and deleting from the church's mailbox come in a later version, only if the
      feature is used.
2. **The guided check and reports**, one pull request each, in this order:
   1. `/support` and the checks, including an editor or admin running the check on a draft they
      can open (the existing draft permission; it shows checks and codes, never the chat);
   2. **Tell the editors/admins** with note, needed-by date, **Also send a text** and **Take
      back**;
   3. replies, "No reply yet", and the one-day notice;
   4. recipients, working days, away and reminders; email replies to emailed-in requests;
   5. the evidence and telemetry;
   6. server log entries by request id;
   7. the storyboard and the report page;
   8. **Download the details**;
   9. retention.
3. **To the developer**: the repository side (the issue form, the labels, the Action, bundle
   hygiene), **Email the developer** and **Open a GitHub issue** (signature search), issue state,
   forks, `docs/support-bundles.md`; then the synthesized replay.

Not planned: a support chatbot, AI in diagnosis or in anything that leaves the install, screen
recording, screenshots, bundles in git or in issues, relayed GitHub comments, a break-glass status
URL, Docker socket access, read receipts. The help documents tell people they can use their
phone's own screen recorder and send the video to their editor.

**Usage review after 6 months**, written now, with one test. Nothing leaves an install, so use is
measured from the owner's own church's database and by asking the other admins (Sam, Priya), not
counting the owner's own testing. Reports from people who are not admins, across the installs
asked: fewer than 5 in 6 months means the reports subsystem (phase 2's steps 2 to 4 and 7 to 9)
is removed and **Also send a text** with the code and check result replaces it. The guided check
is exempt. Editors and admins are told in the release notes and the update email before anything
goes. The replay follows its own deletion rule.

**Before phase 2 starts**, the owner writes down which phase-2 and phase-3 items go first if
review time runs short.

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
  (the bundle, the issue text, the email-the-developer text, Copy details, the copy-for-admin text) is searched for them in
  plain, slug, URL-encoded and base64 forms.
- **Six browser tests**, each shown to fail when its fix is reverted (checked by hand once):
  - the upload fails (J1);
  - the publish link check, including **Publish anyway** (J3);
  - the workspace will not start (J4);
  - the model key is rejected (J17);
  - the app crashes (J18);

  plus J28, the preview cannot act as you, with the preview fix.

## Review history

The review rounds and how each condition was resolved are in `docs/support-plan-history.md`.
Earlier rows there describe designs that were later replaced; **this file is the current design**.

## Open questions

1. Publish a GitHub security advisory with the preview patch release (recommended), or a plain
   patch-release note?
2. Branch protection: checks only (with the human gate on releases), as written, or also a
   mandatory approving review on every pull request, which needs a second person with write
   access?
3. The board statement names the receiver as the author of Halley. Whether to add the author's own
   name (and roughly where they are), as the pastor asked, is the owner's decision.
