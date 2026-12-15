# Plan: the help flow

Status: draft 1, for review. This replaces the broad `support-plan` as the thing being built.

## The one rule

**Everything in this plan serves the help flow**: the path from the moment someone in the church
is stuck or something in Halley breaks, to them getting help, to someone answering them, and, when
needed, to the developer receiving what they need to fix it. Nothing else is in scope.

**Out of scope, whatever a reviewer raises** (recorded on the parked list at the end, never as a
condition): the preview sandbox and other security hardening of the preview; releases, tags and
update notices; repository settings and governance; database backup and update machinery;
publishing changes (Publish anyway, continuation drafts); deleting content for good; alerts to
phones and uptime monitoring.

## Setting

One church, one install, one developer (the owner, who is also the admin). A handful of people who
trust each other. Security is proportionate: nothing personal leaves the church, no secrets in
logs, and that is all.

## What exists today (after removing self-improvement)

- **Reports**: anyone can send **A problem** or **An idea** from the account menu or the editor's
  **…** menu, with a title, a description, a draft and an optional picture. **My reports**, a
  report page with a **Conversation**, **Close this report**, **File a report for someone**, and
  email intake for people who do not sign in. Editors and admins see everyone's reports under
  **Improvements**, with an **Activity log**.
- **Admin → Server logs → Download logs.**
- **Generic errors**: many failures show "Something went wrong" with nothing to do next.

The help flow builds on reports rather than replacing them: a report is what "telling someone"
creates.

## The flow, stage by stage

### 1. Something goes wrong: an honest error (slice A, being built)

Every failure on the paths people use (upload, opening or starting a draft, sending for review,
publishing, signing in, the app crashing, the server not answering) shows:

- one plain sentence saying what failed, from a catalog of stable codes;
- **Try again** where trying again can help;
- "This is not something you did." when that is true, and whether their work is saved ("Your
  changes to *Retreat* are saved (9:38pm). You can close this.", or the honest in-between and
  "can't check" versions);
- **Get help with this** and **Copy details** (code, what was being done, time, request id,
  version, browser; nothing personal).

When an action hangs (20 seconds; 60 for starting a draft), "This is taking longer than it
should." appears with **Get help**.

### 2. Get help: one entry point

**Get help** is in the account menu, the editor's **…** menu, on every honest error, on the stall
message and on the crash screen. It always opens the same guided help, with whatever it already
knows filled in.

### 3. The guided check (no AI)

1. **What were you doing?** One tap: editing a page, adding a photo or file, sending for review,
   publishing, signing in, opening a draft, or something else. Skipped when Halley already knows
   (opened from an error or a stall).
2. **Checking…** about 10 seconds of real checks with timeouts: Halley's server, this draft's
   workspace, storage space, the AI service (listing models only), GitHub, email (if set up), and
   anything specific to what they were doing (for an upload: the size limit; for publishing: the
   last publish run). The list of checks is folded away; it is there for whoever wants it.
3. **What it found**, in one sentence per finding, each with its fix button where there is one
   (**Try again**, **Open the draft again**, **Make the photo smaller**...). Above them, the two
   lines: is it you, and is your work saved.
4. **Nothing wrong found**: for "something else", it offers **Ask the draft's assistant** (the
   message box filled in, for how-to questions about the website) and the matching help topics.
   For anything else, step 5.

No AI decides anything. The draft's assistant is only offered for how-to questions, and is hidden
when the AI service check failed.

### 4. Tell someone

**Tell Marcus** (it names the real people: the editors for a contributor, the admins for an editor;
or the ones an admin chose):

- One tap sends it. Optional: a note, and a **needed by** date ("flyer goes out Friday").
- It creates a report, filled in: what they were doing, what the check found, the code, and the
  steps that led here (the evidence, stage 7). The person can see everything before it goes.
- Then: "Sent to Marcus and Grace." and **Also send a text** (the phone's share sheet with a short
  message and a link to the report; **Copy a message** on a computer).
- **Take back** for 10 minutes.
- When nobody can receive it (reports switched off, or everyone away): "Nobody can receive this
  right now." with **Also send a text**.

The existing **Report a problem or suggest an improvement** window stays for ideas and for
anything people want to describe in their own words; **A problem** in it runs the guided check
first.

### 5. Getting an answer

- In the report, editors and admins have **Reply** with one-tap answers ("On it", "Tomorrow",
  "Done", "Can't fix, here's a workaround") or their own words.
- The reporter sees the answer in **My reports** and as a notice. Until then **My reports** says
  "No reply yet". After one working day without an answer, the reporter gets one notice: "Nobody
  has answered yet." with **Also send a text**.
- Recipients get one reminder the working day before the **needed by** date (or after three
  working days). **Away until** passes reports to the others meanwhile.
- People who emailed in a request get an email back with the answer.

### 6. The editor or admin looking into it

The report page shows, above the conversation:

- what they were doing, the code and its plain sentence, and what the check found then;
- **Run the check again** (now, for that draft);
- the **steps**: a short numbered timeline in words ("opened draft A → Editor → pressed Add photo →
  upload failed (413) after 2.1 s");
- the **server's log lines** for that person's requests around that time (matched by request id),
  shown to editors and admins only;
- **Copy details**.

For the admin there is also **Admin → Check Halley**: the same checks for the whole install, the
last time each part worked (last publish, last sign-in, last AI answer, last email), and the
recent errors with their codes. This is the page to open when most things are broken.

### 7. The evidence (logs and telemetry)

Collected by code, per browser tab, kept in memory and `sessionStorage`, at most 30 minutes or 200
entries, cleared on sign-out:

- screens visited, as route templates (never addresses with names);
- presses of the buttons that matter (marked in code), never typing;
- error and stall codes; failed requests to Halley (method, route template, status, code, request
  id); uncaught errors (type and the top frame of Halley's own code, never the message text);
- timings (how long requests and the workspace took), device class and browser family.

When a report is sent, the evidence goes with it. The server adds its log lines for the request
ids in it. Nothing personal (names, email addresses, page text, file names, titles, notes) is ever
put in evidence; a test seeds made-up personal data and checks it never appears.

### 8. To the developer

On a report, admins have:

- **Download the details**: a small file (`bundle.json` and `steps.txt`) with the code, the
  checks, the steps, the server's log lines (scrubbed to codes, routes, statuses, timings), the
  version and the browser. Non-personal by design; the admin can open and read it.
- **Open a GitHub issue**: opens the project's issue form, filled in with the code, version, checks
  and steps (no names), after first searching for an existing issue with the same code.
- **Copy for the developer**: the same text, for email or chat.

### 9. Replay (last, time-boxed)

On the developer's own machine, a development-only page replays a downloaded file: Halley's own
screens, filled with made-up content, stepping through the recorded steps, so the developer sees
roughly what the person saw. Built last, limited to the screens of the most common journeys, and
dropped if it is not used.

### 10. When most things are broken

- **The server does not answer**: the app's Service Worker shows a page saying Halley's server is
  not answering and it is not them, with **Copy a message for your admin**, and it reloads by
  itself when Halley is back.
- **Signed out and cannot sign in**: the sign-in page says whether they are not on the list (ask
  your admin) or sign-in is not answering.
- **The AI service is down**: nothing in the help flow needs it.
- **The app crashes**: the crash screen offers **Get help with this** and **Copy details**, and
  the evidence from before the crash survives in `sessionStorage`.

## Settings (Admin → Help)

**Help reports on/off**; who receives (everyone by default, or chosen by name); **Away until** per
person; reminders on/off; the office's working days; evidence collection on/off.

## Slices, in order

- **A**: honest errors, codes, **Copy details**, request ids, the two lines, stalls (being built).
- **B**: **Get help** entry points and the guided check with its probes; the offline page.
- **C**: **Tell someone** (one tap, note, needed-by, recipients, **Also send a text**, **Take
  back**) on top of reports; the evidence; replies, "No reply yet", reminders, away.
- **D**: the report page for editors and admins (steps, log lines, **Run the check again**) and
  **Admin → Check Halley**.
- **E**: to the developer (**Download the details**, GitHub issue, copy).
- **F**: replay (may slip).

Each slice is shippable on its own, with its help documents, and its browser tests.

## Testing

Browser tests on the real stack for: an upload that fails (J1), a draft that will not start (J3),
the app crashing (J5), the server not answering (J6), Dana telling Marcus and Marcus replying
(J8), and Marcus looking into it (J10). A leak test for evidence, **Copy details**, the bundle and
the issue text. Unit tests for every probe and every code.

## Parked (raised, deliberately not in this plan)

- The preview's same-origin problem (branches `claude/phase-p1..p4`), and serving the preview from
  its own hostname.
- The release process (branch `claude/phase-r-release-1797410000`).
- Database backup, update and rollback improvements; alerts to phones; uptime monitoring.
- Publishing changes; deleting content for good.
