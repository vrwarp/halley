# The help flow: concept (phase 2 synthesis)

Built from all eight personas' ideas (`ideas.md`) under `CHARTER.md`. Every requirement R1 to R11
is served; where ideas compete, both are kept as **options** for the owner. Nothing that serves a
requirement was dropped. Working name: **Halley Help** (the name is a question for the owner).

## The idea in one paragraph

Halley Help is a calm, distinctive **tech-support desk built into Halley**. It is always one tap
away (a lifebuoy on every screen, a shake or long-press, and every error screen), and it is
**already listening**: a **flight recorder** on the device and **correlated logs** on the server
mean that by the time someone asks for help, Halley already knows what they were doing and what
broke. An **agent walks alongside** them through **guided cards, not a chat**: it guesses their
goal, runs a visible **health check ("the lights")**, says whether it was them ("You didn't break
anything"), offers a **workaround or a safe repair**, and **writes the feedback** for them. It
then brings the developer **the best possible request**: a **GitHub issue opened and tracked
automatically**, carrying a hypothesis, a **stitched browser-to-server timeline**, a
**text-free replay**, and a **reproduction** the developer's coding agent can run. When the issue
moves, the person is told in plain words; when it is fixed, they are told and taken back to try
again. And it is built in **layers that never go dark**: it works on the device when the server,
the AI, email or GitHub are down, and keeps the evidence across crashes.

## 1. Always one tap away, already listening (R1, R7, R8, R9)

- **The lifebuoy**: a soft, always-present button on every screen, including error screens, the
  sign-in page and the offline page, with its own small error boundary. Label options: "I'm
  stuck" (Ruth), "Something's not right" (Expander), "Help" (owner question).
- **Other ways in**: shake the phone or long-press the Halley logo (Tomás); **long-press anything →
  "This isn't working"**, which records that control as the report's subject (Expander); a "That
  didn't work" mini-button next to key actions that marks the moment (Tomás).
- **Every error is a doorway**: "Something went wrong" disappears from Halley. Each failure shows a
  calm card: "That didn't work. **You didn't break anything.** Your work is saved." with **Try
  again**, **Get help**, **Carry on**, and a readable **reference code** (e.g. `HLP-7K2Q`) that
  Joy can look up when someone phones her (Joy, Imani, Expander).
- **Already listening**: an always-on **flight recorder** keeps the last 10 minutes on the device
  (IndexedDB): screens as route templates, taps by element role, every request with its request
  id, status and timing, live-connection drops, assistant run ids, errors, long freezes, device and
  network facts. Nothing leaves the device unless help is used (Ken, Blackout, developer).
- **A case starts at the failure**, before anyone taps: an error, a server error or a 30-second
  hang freezes a case with its evidence; unused cases expire after a day. Silent failures (a save
  retried in the background, a preview that never loaded) are kept too, so Help can ask: "I
  noticed 2 things went wrong in the last hour. Was it one of these?" (developer, Expander).
- **Struggle detection**: repeated taps on the same thing, undo-redo loops, back and forth, a
  disabled button tapped, the same question asked three times; the lifebuoy pulses gently: "Looks
  fiddly. Want a hand?", never a pop-up. Option: offer help, or only file a quiet "people get stuck
  here" note (owner question) (Ruth, Tomás, Joy, Imani, Ken, Expander).

## 2. The agent walks alongside (R4, R5, R6, R7)

**Guided cards, not chat.** Big cards, one question each, two to four big answers (with small
pictures where pointing is easier than describing), optional voice or typing, never a blank box,
never "How can I help you today?". A calm rhythm that people learn: **What were you hoping to do →
What happened → Let me check → Here's what I found → Let's try this → Here's what I'll send**, with
a progress line (Gathering → Understanding → Helping → Sending).

- **Goal first**: "It looks like you're trying to **change the photo on the Youth page**. Right?"
  inferred from the trail, the screen, the draft and the draft's chat; two alternatives before any
  typing. The confirmed goal is pinned as a **goal card** ("Goal: post Sunday's announcement · Step
  2 of 4") and ticked when achieved: finishing means the goal is done, not only the report sent.
- **It knows the person** (inside the church): "On Thursdays you usually update the announcements";
  "Last month photos gave you trouble; that was fixed, so this is new"; it remembers half-finished
  goals across a break and across devices.
- **What I know so far**: a visible panel listing what Halley already saw, in plain words
  ("draft *Youth page*, iPad, tapped *Add image* twice, preview didn't answer for 40 seconds"),
  which the person can correct.
- **The lights** (signature moment): a ~5-second live check, shown as a chain: **Your phone ✓ →
  Church server ✓ → Your draft ✗ → Preview – → Assistant ✓ → Email ✓ → GitHub ✓**, with real
  timings. It answers "is it me?" at a glance and gathers instrumentation at the same time.
  Behind it, read-only **support lenses**: health, supervisor and runner state, runner logs,
  control-plane logs, the AI allowance, email intake, GitHub reachability, the person's recent
  assistant runs, recent errors across everyone ("Two others had preview trouble in the last
  hour").
- **Evidence-based reassurance**: "This wasn't anything you did. Halley's preview stopped on its own
  at 10:04." Only said when true; and it gently corrects misreadings ("Your words are still here.
  I can see them.").
- **Helps them along**:
  - **workaround first, report anyway**: "While the developer looks at this, you can post the
    announcement now and add the photo later"; "Ask the assistant to change the time [Do it for
    me]" (hands the exact request to the draft's assistant);
  - **safe, reversible repairs**, each recorded in "Already tried": restart my draft's preview or
    workspace, retry a failed save, resend a failed email, retry a failed GitHub send, clear this
    phone's app cache; then **checks itself** whether it worked ("Publish went through. I'll still
    tell the developer.");
  - **ghost hand**: a soft glowing outline on the real button to press next, with **Do it for
    me**; **do it together** mode, a slim strip that ticks steps off as it watches;
  - **rescue**: unsaved text kept safe on the device;
  - **plain account answers**: "The assistant has done its work for today; it comes back at 7pm."
- **Try it while I watch**: the agent asks the person to repeat the action once while
  high-detail capture is on; the agent narrates ("you tapped Publish… it's waiting on the preview
  check… that's the stuck step"). The developer's favourite moment.
- **A hard boundary**: Halley Help never edits the website. "I'm the help desk, not the editor.
  Here's where to do it." Its only actions are support actions.
- **When the AI is down**: the same cards run on a **scripted brain**: hand-written decision trees
  for the twenty commonest situations, known-fix rules and fingerprints. The agent's write-up is
  added when the AI returns ("brief written after recovery"). The guide gets less fluent; it never
  disappears. It has its own small daily allowance, so it never fails because the day's editing
  used the allowance.

## 3. Crafting the feedback (R3, R5, R11)

One **case file** per problem, with **three renderings of one truth**:

- **For the person**: "Here's what I'll send: *You were adding the Easter photos; when you pressed
  Publish it stopped; you tried twice.* Is that right?" **Send it / Change something**, with an
  optional voice note or a **screenshot with a scribble** (both stay inside the church). Thanks
  matter: "That's really helpful."
- **For Joy** (the administrator), a 10-second card: "Ruth couldn't post the announcement. Tried:
  refresh, retry. Sent to the developer as #142. Workaround given: posted without the photo." with
  **what's already been tried** filled in automatically, and a **suggested reply** she can copy.
- **For the developer**, the **developer brief** in a fixed shape: Goal · What happened · Expected ·
  Steps · Evidence (request ids, log excerpt, replay) · Already tried · **Suspected component** ·
  **Likely cause with confidence** (likely / possible / guess, linked to log lines and code area) ·
  **Questions the agent couldn't answer** · Severity in plain terms ("Blocks: posting this week's
  announcements. Workaround given: yes").
- **Clarifying questions** are a short decision tree (at most three taps), each chosen from the
  evidence to split the remaining hypotheses; the agent asks the developer's questions for them
  ("Did it happen on another draft too?").
- **A completeness meter** for the case (visible to the person as "What the developer will get:
  steps ✓ logs ✓ replay ✓ goal ✗"), and the flow keeps gathering itself until it is enough.
- **Ideas and confusing moments are feedback too**: "An idea" is walked through ("What would that
  let you do? How often?") into a crisp request with the why; being stuck where nothing broke
  becomes a "this was hard to find" note, and gaps in the help documents are flagged.

## 4. Logs and telemetry (R9)

- **One id from tap to log line**: the web app sends a request id with every call and live message;
  the control plane, supervisor, runner and AI proxy log it (much of this already exists), so the
  issue shows a **stitched trace**: *tap Publish (browser) → POST /publish (12 ms) → runner build
  (timed out at 60 s) → runner exit 137*.
- **Evidence that survives the crash**: rolling log files on disk for the control plane,
  supervisor and runners (not only memory); a **last-gasp** write on fatal errors; runners and the
  supervisor leave **crash notes** (exit reason, last lines, in-flight request ids); the help intake
  writes each incident to an append-only file before the database.
- **Server incident snapshot** at the moment help starts: the matching lines (±2 to 5 minutes) from
  every part, supervisor and runner state, recent crash reasons, health now and ten minutes earlier
  ("what changed"), and **since last good** (when this action last worked for anyone).
- **Telemetry, allowlisted**: versions and build, browser, OS and device class, connection and
  transitions, Service Worker version, storage, memory pressure, freezes over 2 seconds, request
  timings, live-connection reconnects, runner uptime and preview readiness, AI latency and error
  codes, allowance remaining; plus light metrics beside each case ("runner restarts this hour: 4,
  normal 0").
- **The assistant's turn trace**: tools called, model latency, retries, quota and key errors, as
  codes and timings (building on the existing debug trace).
- **Size budget**: on a weak connection a small core case goes first; the full recorder and replay
  follow on Wi-Fi or when asked ("full replay arriving").
- **A machine-readable bundle** (`case-212.json`) for the developer's coding agent.

## 5. Replay (R10)

All of these are kept; the owner chooses which medium-fidelity options to build first.

- **Low fidelity: the step strip and timeline**: "Opened *Youth* → tapped *Change image* → upload
  started → failed (413) → tapped again → failed", from ids and Halley's own fixed labels, with the
  server's line beside each step, in every issue and on the report as a scrubber.
- **Low-plus: the storyboard**: a wireframe thumbnail per step with a red ring where they tapped (a
  comic strip of what happened).
- **Medium fidelity, option A: masked DOM replay** (rrweb-style): structure and changes recorded
  with every piece of text turned into same-length blocks, images grey, inputs masked, the site
  preview as a labelled box; Halley's own button labels kept (they come from code).
- **Medium fidelity, option B: rebuilt from state**: record Halley's own component state
  (screen, panel, enabled/disabled buttons, toasts, scroll) and re-render the **real components with
  placeholder text**: the developer watches the real app misbehave with no personal data.
- **The server's replay alongside**: runner started → preview ready +38 s → assistant request → AI
  529 → retry → runner exit 137, on **one scrubber with the person's replay**, joined by request id.
- **Replay → reproduction**: the replay exports as a Playwright script (`pnpm repro --case N`) the
  developer's coding agent runs against a local Halley; and the agent can **try to reproduce it in
  a throwaway draft** first, so the issue says **"Reproduced ✓"** or **"Could not reproduce:
  probably depends on X"**.
- **People watch their own replay**: "Here's what happened" for Ruth, inside the church, unmasked;
  it settles "was it me?". Joy can watch replays with words inside the church.
- **Where it lives**: the full replay stays in the church; the issue carries the masked version or
  an admin-only link (owner question).

## 6. GitHub issues, opened and tracked automatically (R2)

- **Opened without a "submit to developer" step** when the case needs the developer: "Sent to the
  developer as **#142**. You'll see here when it moves." The person never needs to know GitHub.
- **The issue is the case file for a coding agent**: the developer brief, the trace, correlated
  logs, telemetry, the replay link, versions (commit, runner image, Astro, model route), similar
  past issues, suggested code area, **Reproduced ✓ / ✗**, and a **"Paste this to your coding
  agent"** block plus the JSON bundle and `pnpm repro --case N`.
- **Folding**: a **fingerprint** (error type + normalised stack frame + route + failing step) turns
  repeats into **+1 comments** with new evidence, a counter in the title ("[x4] Preview never loads
  after renaming a page"), and "**6 people, 9 times, first 09:12, last 09:40**"; the agent also
  **groups by root cause** across different-looking reports that share one server error.
- **Labels**: moment (stuck / broken / most-broken), area, severity, `help:offline-captured`,
  `help:server-down`, `help:replay-attached`, `brief:written-after-recovery`.
- **Tracked both ways**: a poll (or webhook) mirrors labels, comments, linked pull requests and
  closing; the report shows a **parcel tracker**: **Received → Understood → Sent to the developer →
  Being worked on → Fixed → You've been told**, the same for Ruth and Joy. A developer comment
  marked `/ask` becomes **one tap-question on the reporter's phone**, and the answer goes back to
  the issue (non-personal).
- **Closing the loop**: when fixed, everyone on that fingerprint is told in plain words, with a
  button straight back to the screen that failed: "The photo problem you found on Thursday is fixed.
  Thank you for spotting it. [Try again]". After the fix, Halley watches the fingerprint: "confirmed
  fixed: nobody has hit this since Tuesday", or reopens the issue if it returns.
- **Never lost**: an **outbox** of issue intents with retries ("Waiting to reach the developer,
  tried 3 times"); a device outbox when the server is down.
- **Boards**: an **issue health board** for the developer (open help issues, people affected, last
  seen, still happening?) and a **ticket board** for Joy (stages, oldest first).

## 7. When most things are broken (R8)

Help in **layers**, each working without the ones below it:

1. a **printed office card / QR**: who to call and what to try;
2. a **static offline help page** cached by the Service Worker, working with no network: "Halley
   can't reach home right now. That isn't your fault." with "Is it just you?" (is the internet
   up?);
3. **help on the device**: the cards, the scripted brain, the flight recorder, the **waiting tray**
   ("1 message waiting to send", sent the moment Halley is back, timestamped when it happened), a
   **one-tap call or pre-written text to Joy**, **Copy report** / **QR digest** codes that email
   intake links back to the full case later;
4. **help using the server**: the lights, the incident snapshot, filing; a **separate tiny help
   receiver** (or intake route that writes files first) that keeps accepting reports when the main
   control plane is struggling;
5. **help using the AI**: understanding, wording, the brief;
6. **help using GitHub**: the issue.

Plus: the help code is a **small separate bundle** that opens from the error boundary and
`offline.html` even if the main app fails; **email covers the app, the app covers email**; an email
"Halley is broken" becomes a help incident with the server's snapshot from that time; a
**watchdog** outside the control plane files "Control plane unreachable since 21:04" when it is
down for long (owner question); queued reports after an outage fold into **one outage issue**, and
everyone gets one message ("Halley was down from 9:10 to 9:40. It's fixed. Your report helped.");
an admin-only **practice switch** ("break it on purpose": kill the preview, block the AI, fake an
email outage) to rehearse Help in each broken state.

## 8. Getting an answer (M8)

Immediately: what Halley found, whether it was them (almost never), a workaround. Then the parcel
tracker moves on its own, and updates reach people in **their own channel** (in Halley, a badge on
the lifebuoy, and email for people who emailed in or chose it); Joy gets a copy for people like
Ruth. When fixed: plain words and **Try again**. If it won't be fixed soon: honestly, with the
workaround kept handy. Never "works as intended"; for odd usage, "Here's an easier way".

## 9. What leaves the church (R11)

- **Two zones, one rule**: inside Halley everyone is trusted (admins see everything; people see
  their own case and replay with their words); leaving the church (GitHub) passes **one export gate**
  that keeps only allowlisted fields (ids, codes, enums, numbers, route templates, our own stack
  frames, versions, durations), drops free text, and is tested with seeded names, emails, page
  text and church setup values, plus a control case that must fail.
- **Pseudonyms**: "Reporter: Person #7 (volunteer, iPad)"; the issue says "Full story in Halley:
  case H-142", which the developer opens inside Halley.
- **Free text is summarised, never exported**: the agent writes a non-personal technical summary,
  and the gate checks it against known names and emails.
- **"What leaves" preview**: one line on the receipt ("Going to GitHub: steps, errors, a replay with
  the words greyed out. Staying in Halley: your words, your voice note."), tap for the exact text;
  for the developer, a preview of exactly what an issue will contain before automation is switched
  on. No consent ceremonies, logins or captchas inside.

## 10. Questions for the owner (collected from all personas)

1. **Name and voice**: what is it called ("I'm stuck", "Halley Help", "Help Desk"…)? Its own look
   and personality? Should it name the developer ("Sent to [name]") or say "the developer"?
2. **Proactivity**: when struggle is detected, offer help straight away, or only note it quietly?
   Nudge on half-finished drafts?
3. **Actions**: which repairs may Halley Help do itself (restart preview or workspace, retry save,
   resend email, retry GitHub, clear app cache), and should those also open an issue?
4. **Reproduction**: may the agent try to reproduce problems in a throwaway draft, with its own
   support allowance?
5. **Replay**: medium fidelity option A (masked DOM), B (rebuilt from state), or both? Kept inside
   Halley with a link, or a masked copy attached to the issue? May replays show Halley's own fixed
   labels? Who may watch unmasked replays inside the church (the person, Joy, admins)?
6. **Recorder scope**: always on for everyone (never leaves the device unless help is used), or only
   once Help opens?
7. **GitHub**: the same repository as Halley's code, or a separate support repository? One issue per
   fingerprint with +1 comments? May the outside watchdog open issues with nobody reporting?
8. **When fully down**: may the phone go around the server (pre-filled GitHub link or email), or wait?
   Whose phone number appears on the offline page and the office card?
9. **Notifications**: in Halley only, or email too (or phone push)? Should Joy get a copy of every
   report?
10. **Storage**: how long are cases, replays and logs kept, and how much NAS disk may they use?
11. **Extras**: a separate tiny help-receiver process on the NAS? The practice switch? A weekly
    summary for Joy? Should "stuck" moments also open (usability) issues?
12. **Who writes the "fixed" message**: the developer, or the agent from the fix with the developer
    approving?

## 11. Parked (raised, out of scope)

Update and release notices; rolling back a bad version; uptime monitoring and alerting outside a help
request; database backups; preview isolation of a throwaway reproduction draft (the reproduction
idea itself stays); publishing changes.
