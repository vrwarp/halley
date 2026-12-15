# Plan: the help flow

Status: **final** (draft 4). Round 3 (the last): Dana, Priya, Jordan, Helen, Marcus and the author
ready to build; the critic, Sam and Riley each had one condition, answered here (see "What changed
in draft 4"). Building starts from this version.

## The one rule

**Everything in this plan serves the help flow**: from the moment someone in the church is stuck or
something in Halley breaks, to them getting help, to a person answering them, and, when needed, to
the developer getting what they need to fix it (logs, telemetry and a replay of the steps).

**Out of scope, whatever a reviewer raises** (recorded on the parked list, never a condition): the
preview sandbox; releases and update notices; repository settings; backups and updates; publishing
changes; deleting content for good; alerts and uptime monitoring; a GitHub issue flow.

## Setting

One church, one install. The developer is the owner, who is also an admin. A handful of people who
trust each other, mostly on phones. Proportionate: nothing personal leaves the church, no secrets
in logs.

## Words

Plain sentences and real names. No codes, "workspace", "request id" or status numbers in the main
sentence; those live under **Details**. Every button that sends something names everyone it goes
to. Nothing claims someone knows something unless Halley actually told them.

**Names.** "Marcus and Grace" are the people a report goes to (the editors for a contributor, the
admins for an editor). "Sam" in a sentence about what only an admin can fix means the admins, by
their display names; with none set, "the person who looks after Halley"; when the reader is an
admin, "This one is yours to fix." A contributor's text buttons always go to their own editors, not
to an admin.

## What exists today (after removing self-improvement)

Reports (**A problem** / **An idea**), **My reports**, the report page with a **Conversation**,
**Close this report**, **File a report for someone**, email intake (it sorts incoming mail into
known users, unknown senders with or without authentication, spoofed and dropped), and
**Improvements** for editors and admins. `HALLEY_IMPROVEMENTS`, default off. A "new report" email to
admins only. `/api/health/ready` and `/api/health/doctor`. An in-memory buffer of 1,500
control-plane log lines. A crash screen showing raw error text; an `offline.html` saying "You're
offline"; **Diagnostics (for support)** in the editor menu.

Help reports become **on by default**; `HALLEY_IMPROVEMENTS=off` still turns them off, and **Admin →
Help** says so when it does.

## The flow

### 1. Something goes wrong: an honest error (slice A, being built)

On every path people use (upload, opening a draft, sending for review, publishing, signing in, the
assistant, a crash, the server not answering):

- one plain sentence from the **code catalog** (one file; codes never renamed or reused);
- **Try again**, or the specific fix (**Make the photo smaller**);
- "This is not something you did." only for codes the catalog marks so;
- whether their work is saved ("Your changes to *Retreat* are saved (9:38pm). You can close
  this.", and the honest in-between and "can't check" versions);
- **Get help** as the one button; **Details** folded (code, time, version, **Copy details**).

The assistant: "You've reached today's limit for the assistant; it resets at 7pm." (the real reset
time, shown in the person's own time) and "The
assistant isn't available right now. Sam needs to fix this; it isn't you." with **Send Sam a
text**.

After 20 seconds (45 for opening a draft): "This is taking longer than it should." with **Get
help**, and, when the work is saved, "You can close this and come back; your draft will be here."

### 2. Failure records: what happened is kept

A **failure record** is stored on the server whenever:

- the server returns an error with a code;
- a background job fails (a draft that fails or times out starting);
- the browser shows an honest error, a stall or the crash screen: it sends its code and its
  recent **steps** (stage 8) to the server at that moment.

Which codes make a record is marked in the catalog: server and background failures do; the person's
own input (a photo that is too big, a draft they can't edit) does not. The endpoint that receives
records from the browser requires a signed-in session; failures on the sign-in screen stay in the
browser. A record the browser could not send (the server was down, the network dropped) is kept in
`localStorage`, capped, tied to the signed-in person and cleared on sign-out, and sent on the next
load; until then **Get help** says "The details from that time couldn't be saved yet."

Each record holds the code, who, which draft (by id), when, request ids, the steps, and the matching
server log lines: the control plane's, and the workspace supervisor's and runner's for that draft
and time window. Log lines pass an **allowlist** (fields, codes, route templates, statuses,
timings, Halley's own stack frames; never free text). Today the runner's output does not reach the
control plane's log buffer (the host driver passes it straight to the terminal), so slice B1
captures a small per-draft ring of allowlisted runner and supervisor lines when the runner is
started, in host and container mode. The record states the cause only when a line shows it (out of
memory, exited, timed out); otherwise it says what was seen and where to look: "Halley didn't see
why. Look at the workspace container's log around 9:40pm." The allowlist is default-deny: a new log
field is dropped until someone adds it, and a test proves it. Records are capped: one per
person, code and draft per five minutes, with a count. Kept 90 days.

Everything later reads failure records, never the in-memory buffer. So when Dana gives up and
closes Halley (or her phone discards the tab), **Get help** later lists "Recently: the photo upload
on *Retreat* failed (9:40pm)" with **Tell Marcus and Grace about this**, steps included, the next
day too.

### 3. Get help

**Get help** is in the account menu, the editor's **…** menu (replacing **Diagnostics**), on every
honest error, the stall message and the crash screen. It is **one screen**:

- **Recently**: the person's recent problems from failure records ("The photo upload on *Retreat*
  failed (9:40pm)"), each with **Tell Marcus and Grace about this**.
- **Tell Marcus and Grace** (stage 5), with the check (stage 4) running behind it and its findings
  added as they arrive. Opened from an error, the screen starts here with what it knows.
- **How do I…?**: a search over Halley's help topics shown in the app (the help documents already
  generated for the assistant, served by the control plane, not a second copy); inside a draft with
  the assistant available, **Ask the assistant**; and under the results, **Ask Marcus and Grace**,
  which sends a question (no check, the same honest delivery and **Send Marcus a text**).
- **When the admin is the one stuck** and nobody else can receive: "This one is yours to fix." with
  **Admin → Check Halley**, the developer line (stage 9) and **Save this for later**.

Every **Tell** carries the current tab's steps, error or not.

### 4. The check (no AI)

Built on the existing health checks, each with a timeout, cached about a minute, costing no AI
money (the AI check only lists models): the server, this draft, storage space, the AI service and
the day's limit, GitHub, email (if set up), plus the action (upload: the size limit; publishing:
the last run).

- Each check: **works**, **broken** or **couldn't check**. Only **broken** gives a finding or a
  fix. Anything still running after 10 seconds shows "still checking".
- Findings in plain words, naming who fixes it:
  - GitHub: "Publishing isn't working because Halley's GitHub access was refused. Sam needs to fix
    this; it isn't you. Your bulletin is saved. The website still shows last week's version."
  - AI: "The assistant can't answer because Halley's AI key was refused or its payment failed. Sam
    needs to fix this; it isn't you."
  - Storage: "Halley is out of space, so it can't save new photos or drafts. Sam needs to fix this;
    it isn't you."
  - Email: "Halley can't send email right now, so people won't get emails about reports. Sam needs
    to fix this. Texting works."
- **Same problem already reported**: only for codes the catalog marks as affecting the whole
  install (GitHub, the AI key, storage, email), or the same code on the same draft, with the report
  still open and from the last 24 hours. The line says only what is true: "Dana told Marcus and
  Grace about this at 8:10pm."; "Marcus has seen it." only after a reply or **Seen, on it**; and
  "They may not know yet; text Marcus." when that report's delivery was "Saved" or failed. **This
  happened to me too** adds her failure record to that report; its recipients see "Grace had this
  too (8:20pm)" with the unread marker (no separate email). Anything else is its own report.

### 5. Tell someone

The button names everyone it goes to: **Tell Marcus and Grace** (the editors for a contributor, the
admins for an editor, or those an admin chose).

- One tap sends it. On a phone, **Send** and **Send Marcus a text** are first; a note and **What
  Halley will send** (a short readable list) are small and optional.
- **Delivery is honest, for every message Halley sends** (this one, **Pass to Sam**, the reminder):
  - sent: "Sent to Marcus and Grace. They'll get an email.";
  - email not set up: "Saved for Marcus and Grace. They won't know until they open Halley." with
    **Send Marcus a text** as the main button;
  - the email failed to send: "Saved for Marcus and Grace, but the email couldn't be sent." with
    **Send Marcus a text**; Check Halley shows email ✗.
- Recipients see an unread marker on their report list and in the account menu, whatever email
  does.
- **Send Marcus a text** opens the phone's share sheet (Halley holds no phone numbers) with a short
  message and the report's link; on a computer, **Copy a message**.
- **Friday evening to Sunday**: "If it's for Sunday, text Marcus too." with **Send Marcus a
  text**.
- Admins get the email for a report only when it is addressed or passed to them.
- Nobody can receive (reports off, nobody else eligible): "Nobody can receive this in Halley." with
  **Send … a text** and the help topic.
- Sent by mistake: **Close this report**.

The existing **Report a problem or suggest an improvement** window stays for ideas and for writing
in your own words; it reaches the same people (Marcus and Grace), and **A problem** offers the check
first, with **Skip**. Reports from **Get help** are
marked "From Get help".

### 6. Getting an answer

- Replies: **Seen, on it**, **Done**, or own words, each one tap. When the reply goes by email to
  someone who emailed in, a short sentence of what was done is asked for. When Grace taps **Seen, on
  it**, Marcus sees it too.
- **Pass to Sam** (editors): honest delivery as above; the reporter sees "Marcus passed this to
  Sam."; the report stays on Marcus's list as "Waiting for Sam", and when Sam replies or closes it,
  that changes and Marcus gets the unread marker.
- The reporter is told by email (when set up) and by the unread marker on **My reports** and in the
  account menu.
- **One nudge**: a report with no reply and no activity after one day (Monday to Friday, in the
  server's time zone) gets one reminder to the recipients (email, and the unread marker) and one to
  the reporter ("Nobody has answered yet. You could text Marcus.", by email and, when email is off,
  as the unread marker on **My reports**). A flag in the database, checked
  by a periodic sweep, so a restart never loses or repeats it.
- **People who email in** (Helen):
  - they can only ever get two kinds of email: one acknowledgement, and replies a person ticked
    **Also email this to Helen** on. Never "passed to Sam", never a nudge, never staff notes;
  - the acknowledgement ("Your request reached the church office. Marcus has it.", naming whoever
    actually has it, or "the office"; on Friday evening and weekends adding "If it's needed for
    Sunday, please phone the office.") is sent only when the intake's verdict is a known user, or an
    unknown sender **with authentication** (`email/classify.ts`); "answered before" may narrow
    this further but never replaces authentication. Never to bounces, automatic mail
    (`Auto-Submitted`), mailing lists or no-reply addresses; at most once per sender per day; never
    repeating what they wrote. A forged-sender test checks it;
  - **Also email this to Helen** follows the same sender rule, and is on by default only for
    replies addressed to her; a one-tap answer becomes a plain sentence;
  - when email is not set up: "Helen won't get this by email; call or write to her.", and the report
    keeps an unread "Call Helen" marker for Marcus until he replies.

### 7. Looking into it (editors and admins)

The report page shows, above the conversation:

- what they were doing, the plain sentence, the findings then;
- **Run the check again**;
- **the steps** as a visual timeline (the replay): each row is a screen's name and icon, what was
  pressed and where it failed, with times. Steps store draft ids; titles are looked up only when
  the page is shown, so no title is ever stored in steps or sent anywhere;
- **Server details** (folded): the failure records and their allowlisted lines, or "The server's
  records for this are no longer available.";
- **Details** with **Copy details**.

**Admin → Check Halley**: the same checks for the whole install, each ✗ with its plain sentence and
what to do ("Replace the GitHub token in the `.env` file and restart Halley") and **Copy a message**
for whoever set Halley up; the running version; when each part last worked (stored); recent failure
records.

### 8. The steps and other telemetry

Collected by code in the browser per tab (memory and `sessionStorage`, at most 30 minutes or 200
entries, cleared on sign-out), and sent to the server with a failure record (stage 2):

- screens as route templates, drafts as ids; presses of buttons marked in code (never typing);
- error and stall codes; failed requests (method, route template, status, code, request id, normal
  requests and the live connection);
- uncaught errors: type and Halley's own stack frames (not the message text);
- timings, device class, browser family.

**What leaves the church** (anything for the developer, **Copy details**, **Copy a message for
Sam**): never names, email addresses, page text, file names, titles, notes, emailed request text,
or the church's setup (domain, its website's repository, email server, AI address, anything shaped
like a key). The text message to Marcus may carry the report's link, since it goes to someone in
the church. A test seeds all of these (built at runtime, using example.org values, never as
key-shaped literals in the repository), including an emailed request with private details and
setup values that reach the logs, runs the journeys, and checks every output; a control case routes
one seeded value into one output on purpose and must be caught.

### 9. To the developer

The developer is the owner. On a report, admins have:

- **Copy for the developer**: a short text (code, version with commit and whether it is a modified
  build, findings, steps, allowlisted server details), for a note or a coding agent.
- **Download the details**: the same as a small readable file (`details.json`, `steps.txt`).
- Beside both: "No names, passwords or church details are in this. It's safe to send." Both start
  with a fixed first line ("Halley details, version X, commit Y"). Stack frames are relative to the
  repository, never absolute install paths. When the admin is the one stuck, one marked button,
  **Send this to whoever set up Halley**, replaces the choice.
- The **developer line**, filled in by Halley: "Halley is made by the Halley project
  (github.com/vrwarp/halley). If you don't have a GitHub account, ask the person who set up Halley
  for you."

### 10. When most things are broken

- **The server does not answer**: one Service Worker page, "Halley's server is not answering. It's
  not you, and the church website is not affected.", **Copy a message for Sam**, reloading by
  itself when Halley is back; a folded **For Sam** part (is the NAS on, how to restart Halley, where
  the logs are, and two lines an admin can write in **Admin → Help** for this install). Narrow rule:
  only for page loads, only when the network fails or a 502/503/504 lacks Halley's own response
  header; a single slow request gets that action's honest error instead. It ships **off for the
  first week** after it is built and is switched by **Admin → Help → Server-not-answering page**
  (and `HALLEY_OFFLINE_PAGE=off` in `.env`). When it is off, each device's Service Worker drops
  this part at its next successful page load (the app shell keeps working); a browser test proves a
  device that had it loses it. The existing routing tests still pass. A first
  visit on a new device can still show the proxy's own page; the help topic says so.
- **Signed out and cannot sign in**: "Your email isn't on Halley's list yet. Ask the person who
  looks after Halley for your church to add you." or "Halley's sign-in isn't answering right now."
- **The app crashes**: a crash screen without raw error text, **Get help** and **Details**, working
  without the rest of the app; it sends its failure record with the steps.
- **The AI is down or out of allowance**: the help flow does not need it; **Ask the assistant** is
  hidden.

## Instrumentation and replay: what is built, and what is explored

The owner's request was logs, telemetry and a replay. This section keeps every idea in view, built
or not, each with its privacy rule (nothing personal leaves the church; allowlists, never filters).

**Built in slices A to C:**
- browser steps (route templates, marked presses, codes, failed requests with request ids, Halley
  stack frames, timings, device and browser), sent with failure records and every **Tell**, with an
  outbox;
- server failure records (control plane, supervisor and runner lines, allowlisted, 90 days);
- the steps timeline: the low-fidelity replay, on the report and in `steps.txt`;
- **Check Halley**'s last-worked times and recent failures; **Copy for the developer** and
  **Download the details**.

**Slice F: exploration, after B.** Each item starts as a short spike with a written result
(what it shows, what it costs, what it could leak), and is built only if the spike shows it helps:

1. **Telemetry fields dropped from the earlier plan**: live-connection drops and reconnects, how
   long the draft's workspace and preview took to start, the Service Worker's version. Cheap; likely
   built.
2. **One trace id from end to end**: an id for a whole action (a publish, an upload, opening a draft)
   carried from the browser through the control plane, the supervisor and the runner, so one
   failure shows every hop.
3. **The assistant's turn trace**: per turn, which tools were called, how long the model took,
   retries, quota and key errors, as codes and timings (never the prompt or the reply text), so AI
   trouble stops being a black box.
4. **A per-draft server timeline**: workspace started, stopped, crashed; publish runs and their
   stages; syncs with the live site. The server's counterpart to the browser steps, shown beside
   them in the timeline.
5. **Masked visual replay**: record the page's structure and the pointer, with every piece of text,
   every input and every image replaced by blocks before it leaves the browser, so the developer sees
   layout and clicks without content. Spike question: can masking be made default-deny and tested
   (the leak test must pass against recorded replays)?
6. **Medium-fidelity replay**: re-render Halley's own screens with made-up content, driven by the
   steps (cut from slices A to E as costly; kept here because the owner asked for it). Compare with
   item 5; build at most one of the two.
7. **Trends**: how often each code happens and how slow key actions are over weeks, from failure
   records and timings, on **Check Halley**.

## Settings (Admin → Help)

Help reports on or off (on by default; shows when `.env` overrides it); who receives (everyone
eligible, or chosen); the two **For Sam** lines.

## Slices, in build order

Something useful exists after each one; **A and B are the help flow**, and C to E improve it.

- **A** (being built): the code catalog, honest errors, the two lines, **Details**, request ids,
  stalls.
- **B1**: failure records (server, background and browser, with steps and the outbox), the runner
  line capture, the crash screen.
- **B2**: a first **Get help** (from an error it opens **Tell**; from the menu, **Recently** and
  **Tell**), **Tell** with honest delivery, emails and unread markers, **Send … a text**, replies,
  **Pass to Sam**. After B2, J1, J5, J9 and J12 pass.
- **B3**: the nudge sweep and emailed-in requests (Helen).
- **C**: the report page (the steps timeline, server details, **Copy details**), **Copy for the
  developer**, **Download the details**, the developer line.
- **D**: the full **Get help** screen (**How do I…?**, the help viewer, **Ask Marcus and Grace**), the
  check, **This happened to me too**.
- **E**: **Admin → Check Halley**, the server-not-answering page.
- **F**: instrumentation and replay exploration (see that section); spikes may start after B.

Each ships with its help documents and browser tests that inject a real failure and assert the
exact sentence and buttons.

## Testing

Browser tests on the real stack: **J1** (upload fails), **J3** (draft won't open), **J5** (crash),
**J6** (server not answering, including a proxy 502), **J9** (Dana tells Marcus and Grace; Marcus
replies; she is emailed), **J12** (told later, after the tab was closed), **J14** (Marcus looks
into it and passes it to Sam), **J16** (Helen emails in). The leak test **J21** with its control
case. Unit tests for every code and check, each check's timeout, the record cap, the nudge sweep and
the acknowledgement rules.

## What changed in draft 4

| Raised by | Change |
|---|---|
| Critic | Acknowledgement and "Also email this" only for authenticated senders; forged-sender test |
| Sam | The server-not-answering page has a named switch, ships off for a week, and is removed from devices when off |
| Riley | "Already reported" says only what is true, and matches only install-wide codes or the same draft |
| Riley | One **Get help** screen; **Ask Marcus and Grace** for questions; every **Tell** carries the steps; a first **Get help** in B2 |
| Author, critic, Riley | Outbox for records that could not be sent; runner line capture is real work; slice B split |
| Author, Jordan | Which codes are recorded; signed-in endpoint; default-deny allowlist; relative stack frames; fixed first line |
| Marcus, Helen, Sam, Priya, Dana | **Done** is one tap; "Waiting for Sam" updates; Sunday line in Helen's acknowledgement; "Call Helen" marker; true reset time; admins emailed only for their reports; "safe to send" line; names rule |

## What changed in draft 3

| Raised by | Change |
|---|---|
| Critic, author, Riley | Browser and background failures make records too; steps go to the server, so "told later" keeps everything |
| Author | Record cap; never invent a cause |
| Critic, author, Riley, Helen | Acknowledgement and emails to people who email in: known senders only, never automated mail, once a day, the only two kinds of email they can get |
| Sam | No "Sam has been told" unless true; honest delivery for every message, failed sends shown; unread marker for recipients |
| Priya | The developer line is filled in by Halley; admins stuck get "This one is yours to fix" |
| Riley | From an error, straight to Tell; cross-links between doors; build order puts reaching a person first |
| Riley | Cut the GitHub issue flow, the needed-by date (weekend rule instead), the time-zone setting |
| Author, Jordan | Narrow Service Worker rule; one page with **For Sam**; leak-test control case; runtime fixtures |
| Marcus | Weekend prompt without a date; "Waiting for Sam"; **Seen, on it** visible to both editors |
| Dana | "Send Marcus a text"; "Tell Marcus this happened to me too"; short phone layout |
| Everyone | The four ✗ sentences written out; journey numbers fixed |

## Parked (raised, deliberately not here)

Preview same-origin work; the release process; update notices and rollback; backups; NAS memory and
disk; renewing keys; AI cost view; publishing when publishing is broken; when a change goes live;
alerts and uptime monitoring; keeping all logs across restarts; a GitHub issue flow (for when a
second install exists); a request queue for emailed-in content requests; monthly costs; what happens
if the developer moves on; consent for photos; CI time; `SECURITY.md`.
