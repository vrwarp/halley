# Plan: the help flow

Status: draft 2, for review. Round 1 (all nine reviewers: ready with conditions, all conditions
about the help flow) is answered in "What changed in draft 2" at the end.

## The one rule

**Everything in this plan serves the help flow**: from the moment someone in the church is stuck or
something in Halley breaks, to them getting help, to a person answering them, and, when needed, to
the developer getting what they need to fix it (logs, telemetry and a replay of the steps).

**Out of scope, whatever a reviewer raises** (recorded on the parked list, never a condition): the
preview sandbox; releases and update notices; repository settings; backups and updates; publishing
changes; deleting content for good; phone alerts and uptime monitoring.

## Setting

One church, one install. The developer is the owner, who is also an admin. A handful of people who
trust each other, mostly on phones. Proportionate: nothing personal leaves the church, no secrets
in logs.

## Words

People see plain sentences and real names. No codes, "workspace", "request id" or status numbers
in the main sentence: those live in the folded **Details**. "Your admin" is always a name ("Sam").
The assistant is called what the app already calls it.

## What exists today (after removing self-improvement)

- **Reports** (**A problem** / **An idea**), **My reports**, a report page with a **Conversation**,
  **Close this report**, **File a report for someone**, email intake. Editors and admins see all
  reports under **Improvements**. Switched by `HALLEY_IMPROVEMENTS`, which defaults to off.
- Email: only a "new report" email, to admins only, and only when outbound email is set up.
- `/api/health/ready` and `/api/health/doctor` (database, workspace supervisor, email, GitHub).
- Server logs: an in-memory buffer of 1,500 control-plane lines, lost on restart; **Admin → Server
  logs → Download logs**.
- A crash screen that shows the raw error text and **Report this**; an `offline.html` that says
  "You're offline" only when the network fails; **Diagnostics (for support)** in the editor menu.

The help flow builds on reports. "Help reports" become **on by default** (`HALLEY_IMPROVEMENTS=off`
still turns them off).

## The flow

### 1. Something goes wrong: an honest error (slice A, being built)

Every failure on the paths people use (upload, opening or starting a draft, sending for review,
publishing, signing in, the AI assistant, the app crashing, the server not answering) shows:

- one plain sentence from the **code catalog** (one file, the single source of codes and sentences;
  codes are never renamed or reused);
- **Try again** where it helps, or the specific fix (**Make the photo smaller**);
- "This is not something you did." **only** when the catalog marks that code so (never for a size
  limit, never for an unknown code);
- whether their work is saved ("Your changes to *Retreat* are saved (9:38pm). You can close this."
  and the honest in-between and "can't check" versions);
- **Get help** as the one button, with **Details** folded away (the code, the time, the version,
  **Copy details**).

The AI service has its own honest errors: "You've reached today's limit for the assistant; it
resets at midnight." and "The assistant isn't available right now; Sam has been told by the
check." (key rejected or payment refused).

When something hangs for 20 seconds (45 for opening a draft): "This is taking longer than it
should." with **Get help**, and, when the work is saved, "You can close this and come back; your
draft will be here."

### 2. The server keeps what happened (failure records)

Whenever the server returns an error with a code, it stores a small **failure record**: the code,
who, which draft, when, the request id, and the matching server log lines, including the workspace
supervisor's and runner's lines for that draft (matched by draft and time window, not only by
request id, because starting a draft runs in the background). Lines pass through an **allowlist**:
fields, codes, route templates, statuses, timings, Halley's own stack frames; never free-text
messages that could hold names or titles. When the runner fails to start, the record says why when
it can tell (out of memory, exited, timed out). Records are kept 90 days (as attachments on closed
reports are).

Everything later reads these stored records, never the in-memory buffer, so nothing is lost on a
restart. This also means that when Dana gave up and closed Halley, **Get help** later still knows:
it lists "Earlier today: the photo upload on *Retreat* failed (9:40pm)" with **Tell Marcus about
this**.

### 3. Get help: one entry point, two doors

**Get help** is in the account menu, the editor's **…** menu (replacing **Diagnostics**), on every
honest error, on the stall message and on the crash screen. Its first screen has two doors:

- **Something isn't working**: goes to the check (stage 4), with **Tell Marcus** visible from the
  first moment.
- **How do I…?**: no checks. A search over Halley's help topics, shown in the app (a small help
  viewer of `docs/help/`), and, when a draft is open and the assistant is available, **Ask the
  assistant** with the question filled in. With no draft open there is no assistant button; the
  help topics are there.

When it was opened from an error, it starts on the first door with what it knows. Recent problems
(stage 2) are listed at the top.

### 4. The check (no AI)

Real checks, each with a timeout, built on the existing health checks and cached for about a minute
(so repeated taps do not hammer anything, and no AI money is spent: the AI check only lists
models): Halley's server, this draft, storage space, the AI service (and the day's limit), GitHub,
email (if set up), plus what they were doing (upload: the size limit; publishing: the last run).

- Every check answers **works**, **broken** or **couldn't check**. Only **broken** produces a
  finding or a fix button. A timeout on slow Wi-Fi is "couldn't check", never "GitHub is broken".
- Findings show as they arrive; after 10 seconds anything still running shows as "still checking".
  **Tell Marcus** never waits.
- Each finding is one plain sentence with its fix where there is one, and, when only an admin can
  fix it, says so by name: "Publishing isn't working because Halley's GitHub access was refused.
  Sam needs to fix this; it isn't you. Your bulletin is saved. The website still shows last
  week's version."
- When the same problem was already reported recently and is open: "Marcus already knows about
  this (reported 8:10pm)." with **Add me to it** instead of a new report.

### 5. Tell someone

**Tell Marcus** (real names: the editors for a contributor, the admins for an editor; everyone
eligible by default, or the ones an admin chose):

- One tap sends it. Optional: a note, and **needed by** (a date). What goes with it (what they were
  doing, the findings, the steps, the failure records) is folded under **What Halley will send
  Marcus**, readable as a short list for whoever wants to look.
- **Delivery is told honestly**:
  - email set up: "Sent to Marcus and Grace. They'll get an email." The recipients get an email
    (editors included; today only admins do);
  - email not set up: "Saved for Marcus and Grace. They won't know until they open Halley." and
    **Text Marcus** becomes the main button.
- **Also text Marcus** is always there: on a phone it opens the share sheet with a short message
  and the report's link; on a computer **Copy a message**.
- **needed by** soon: when the date is within two days, or it is the weekend: "If it's for
  Sunday, text Marcus too." with **Text Marcus**.
- Nobody can receive (reports off, or no editors/admins besides the sender): "Nobody can receive
  this in Halley." with **Text…** and the help topic.
- A report sent by mistake: **Close this report** (it already exists).

The existing **Report a problem or suggest an improvement** window stays for ideas and for anything
people want to write in their own words; **A problem** in it offers the check first, with **Skip**.

### 6. Getting an answer

- In the report, editors and admins reply with **Seen, on it**, **Done**, or their own words.
- **Pass to Sam** (for editors): one tap, the admins are emailed, and the reporter sees "Marcus
  passed this to Sam."
- The reporter is told by **email** (when set up) and by an **unread marker** on **My reports**:
  "Marcus replied: Seen, on it." No in-app notice system is built.
- One rule for nudges: if a report has no reply after one day (Monday to Friday, in the office's
  time zone, set in **Admin → Help**), the recipients get one reminder email and the reporter gets
  one email: "Nobody has answered yet. You could text Marcus." Nothing more.
- **People who emailed in** (Helen): on arrival, one plain email to their own address: "Your
  request reached the church office. Marcus has it." Each reply Marcus writes has **Also email
  this to Helen** (on by default for replies to her, off for notes between Marcus and Sam); the
  one-tap answers are turned into a plain sentence for her ("Marcus has seen your request and is
  working on it."). Notes between staff are never emailed to her. When email is not set up, Marcus
  sees "Helen won't get this by email; call or write to her."

### 7. Looking into it (editors and admins)

The report page shows, above the conversation:

- what they were doing, the plain sentence, and the findings at the time;
- **Run the check again**;
- **the steps**, as a short visual timeline (the low-fidelity replay): each step is a row with the
  screen's name and icon, what was pressed, and where it failed, with times ("Opened *Retreat* →
  Editor → pressed **Add photo** → upload failed after 2 seconds");
- **Server details** (folded; for whoever wants them): the stored failure records and log lines,
  allowlisted. When there are none: "The server's records for this are no longer available."
- **Details** with **Copy details**.

**Admin → Check Halley**: the same checks for the whole install, each ✗ with one plain sentence
about what it means for the website and what to do or whom to ask ("Replace the GitHub token in
the `.env` file and restart Halley"), the running version, when each part last worked (stored, so
it survives restarts), and the recent failure records.

**Halley isn't answering at all** (for the admin): a short page kept by the app's Service Worker,
so it opens even when the server is down: is the NAS on, how to restart Halley, where its logs
are, and that the church website itself is not affected.

### 8. The evidence (telemetry)

Collected by code in the browser, per tab, kept in memory and `sessionStorage` (at most 30 minutes
or 200 entries, cleared on sign-out):

- screens as route templates; presses of the buttons marked in code (never typing);
- error and stall codes; failed requests (method, route template, status, code, request id, from
  both normal requests and the live connection);
- uncaught errors: type and Halley's own stack frames (not the message text);
- timings, device class, browser family.

It goes with a report and is stored with it. **Never** in the evidence, the failure records, the
developer file, the issue text, **Copy details**, the text message or **Copy a message for your
admin**: names, email addresses, page text, file names, titles, notes, emailed request text, or
the church's own setup (domain, its website's GitHub organisation and repository, email server, AI
address, anything shaped like a key). A test seeds all of these, including an emailed request with
private details and setup values that really reach the logs, and checks none appears anywhere that
leaves.

### 9. To the developer

The developer is the owner. On a report, admins have, in this order:

- **Copy for the developer**: a short text (code, version with commit and whether it is a modified
  build, findings, steps, allowlisted server details).
- **Download the details**: the same as a small file (`details.json` and `steps.txt`) that can be
  opened and read; never attached to anything public.
- **Open a GitHub issue** (last): only opens the project's issue form, filled in, for a person to
  read and submit; Halley never creates issues and holds no token for it. The page says first
  "This will be public, under your GitHub account." The title is `[CODE] plain sentence`; it first
  opens GitHub's own search for that code, and when an issue exists, links to it to add a comment
  instead. The steps are capped so the link never gets cut off. The target repository is a setting
  (default: the project's repository). The issue form (`.github/ISSUE_TEMPLATE/from-halley.yml`,
  labels `from-halley` and `needs-triage`) ships with this slice.
- For an admin who is not the developer (another church): one line on the report page saying who
  makes Halley and how to reach them (the setting above), and what the GitHub issue needs.

A medium-fidelity replay (re-rendering Halley's screens) is not built; the visual steps timeline
is the replay. It can be revisited if the timeline proves not enough.

### 10. When most things are broken

- **The server does not answer**, including the reverse proxy's 502, 503 or 504: the Service
  Worker shows "Halley's server is not answering. It's not you, and the church website is not
  affected." with **Copy a message for Sam**, and reloads by itself when Halley is back. This part
  of the Service Worker is kept separate from the rest of it, and the existing routing tests must
  still pass.
- **Signed out and cannot sign in**: "Your email isn't on Halley's list yet. Ask the person who
  looks after Halley for your church to add you." or "Halley's sign-in isn't answering right now."
- **The app crashes**: the crash screen (replacing the one that shows raw error text) offers **Get
  help** and **Details**, works without the rest of the app, and keeps the steps from before.
- **The AI is down or out of allowance**: the help flow does not need it; **Ask the assistant** is
  hidden.

## Settings (Admin → Help)

Help reports on or off (on by default); who receives (everyone eligible, or chosen by name); the
office's time zone; the developer's contact and the issue repository.

## Slices

- **A** (being built): the code catalog, honest errors, the two lines, **Details**/**Copy details**,
  request ids (including the live connection), stalls.
- **B**: failure records (stored, allowlisted, with runner lines); **Get help** with its two doors
  and recent problems; the help viewer; the check with honest outcomes; the crash screen; the
  offline page and "Halley isn't answering at all".
- **C**: **Tell…** with honest delivery, emails to recipients and reporters, **Also text**,
  needed-by prompt, **Add me to it**, replies, **Pass to Sam**, the one nudge, emailed-in requests.
- **D**: the report page (steps timeline, server details, **Run the check again**) and **Admin →
  Check Halley**.
- **E**: to the developer (copy, download, GitHub issue and its form).

Each slice ships with its help documents and browser tests that inject a real failure and check the
exact sentence and buttons.

## Testing

Browser tests on the real stack: J1 (upload fails), J3 (draft won't start), J5 (crash), J6 (server
not answering, including a proxy 502), J8 (Dana tells Marcus, he replies, she is emailed), J10
(Marcus looks into it), J11 (Helen emails in). The leak test J16. Unit tests for every code and
every check, including each check's timeout.

## What changed in draft 2

| Raised by | Change |
|---|---|
| Dana, Marcus, Priya, Sam, Riley, author, critic | Delivery by email to recipients (editors too) and reporters, an unread marker, and honest "they won't know until they open Halley" when email is off |
| Dana | Failure records mean a problem can be told later; one **Get help** button, details folded |
| Riley, critic, Dana | Two doors: **How do I…?** needs no checks; **Tell** never waits; no-draft case defined; help viewer |
| Riley, critic | **Pass to Sam** |
| Author, critic, Sam | Failure records stored at the time, allowlisted, with runner lines; "no longer available" |
| Author | Checks: works / broken / couldn't check; "not you" only from the catalog |
| Marcus, Helen | "If it's for Sunday, text Marcus too"; emailed-in requests acknowledged, answered in plain words, staff notes never emailed |
| Helen, Jordan | The leak test covers emailed requests, notes and the church's setup |
| Sam | AI limit and key errors; proxy 502/504; scrubbed server details; time zone |
| Priya, Sam, Marcus | Every ✗ says what it means and what to do, by name; "Halley isn't answering at all" page |
| Jordan | Issue form only, allowlist, `[CODE]` titles, search link, existing-issue comment, form YAML and labels, capped steps |
| Riley, author, critic | Cut: Take back, Away until, working-days settings, extra reminders, the evidence switch, medium-fidelity replay |
| Owner's request | The replay is kept, as the visual steps timeline |

## Parked (raised, deliberately not here)

- Preview same-origin work (`claude/phase-p1..p4`); the release process (`claude/phase-r-…`).
- Update notices, update and rollback help, backups, NAS memory and disk, renewing keys, AI cost
  view.
- Publishing when publishing is broken; when a change goes live.
- Keeping all server logs across restarts beyond failure records; the general log download's
  contents.
- Monthly costs, what happens if the developer moves on, consent for photos.
- CI time, `SECURITY.md`, issues from forks.
