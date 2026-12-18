---
topic: help-feedback
title: After you send: the developer and the Help board
summary: What Help sends and what stays in Halley, where your report is in My help, ideas, and the Help board for editors and admins.
reviewed: 27a6282
sources:
  - packages/web/src/help/replay/ReplayView.tsx
  - packages/control-plane/src/help/replay.ts
  - packages/shared/src/help-replay.ts
  - repro/repro.mjs
  - packages/web/src/help/sheet/Receipt.tsx
  - packages/web/src/help/sheet/HelpSheet.tsx
  - packages/web/src/help/sheet/GoalOffer.tsx
  - packages/web/src/help/brain/cards.ts
  - packages/web/src/help/pages/FeedbackPanels.tsx
  - packages/web/src/help/pages/HelpBoard.tsx
  - packages/control-plane/src/help/github-help.ts
  - packages/web/src/help/pages/HelpPages.tsx
  - packages/web/src/help/HelpProvider.tsx
  - packages/web/src/components/AdminModelsPanel.tsx
  - packages/shared/src/help-feedback.ts
  - packages/shared/src/help-api.ts
  - packages/control-plane/src/help/issues.ts
  - packages/control-plane/src/help/brief.ts
  - packages/control-plane/src/help/gate.ts
  - packages/control-plane/src/help/sourcemaps.ts
  - packages/web/vite.config.ts
  - packages/control-plane/src/help/service.ts
  - packages/control-plane/src/routes/help-feedback.ts
---

# After you send: the developer and the Help board

When Help sends a problem on, it goes to the developer who looks after Halley, and you can see it in
**My help**. This page explains what is sent, what stays in your church's Halley, where your report
is, and the Help board that editors and admins use.

## "Here's what I'll send"

Before anything goes, Help shows it to you in plain words, for example *You were trying to publish
your changes. When you pressed Publish, it stopped. You tried twice.* **Is that right?** Tap
**Send it**, or **Change something** to go back and put it right.

Under it, a short list shows what the developer will get, in your words, each with a tick or a
circle for "not yet" (for example *which screen it was ✓ what Halley's computer saw ○*). When
something is missing that you can help with, Help asks *one* more question, with buttons (for
example *One more thing: when did it stop working?*). **I'm not sure** is always fine. Help never
asks here what you were hoping to do: it asks that before anything is sent, and only when it can't
tell. When the step that failed says what you were doing, that counts as known; when nothing
stopped, the list doesn't mention a step that stopped. On your case the box is headed *What will be
sent* until it has gone, then *What was sent*. It says what Help tried, including **Try it while I
watch** and what it saw, in the order it happened, and quotes only what you typed yourself as *In
your words*. A case made from an email asks
nothing about a device and shows no such list. When something can't be added now, Help says why, for example
*Server logs: will be added when Halley is back*.

You can also tap **Add a screenshot**: pick a picture, draw on it to show where, then **Keep it**
(or **Cancel**). It stays in Halley.

After sending, Help says **Thank you. That's really helpful.** and shows your code: *Sent to the
developer. You'll see it move in My help.* (with the name an admin chose).

When Help already knows the problem, it says *That didn't work. I've told the developer.* and sends
it straight away, without asking you to check it first.

## What leaves Halley, and what stays

The developer works on GitHub, outside your church's Halley. Only a careful, nameless version goes
there: the steps as Halley's own names for screens and buttons, codes, timings and versions, and
who reported it only as a role and a device (for example *volunteer, iPad*), never your name. Your words, your screenshot, the replay of what was on your screen, names, email addresses and what is on your
pages stay in Halley. GitHub only gets the list of steps with every word left out, and a link to the
replay. The link carries your Halley's web address, but it only opens for people signed in to Halley
who are allowed to watch it. Apart from that one link, Halley checks everything that would leave
against the names and addresses of everyone it knows. If one part might carry something from inside
the church, that part is left out and the rest still goes: the issue says which part was left out
and why (never the words themselves). The receipt says so before you send: *Kept in Halley: … The
developer gets the rest.*

The last line of **Here's what I'll send** says this in one sentence. Tap it
(**See exactly what goes**) to read exactly what will go; on your case in **My help** the same line
shows exactly what went.

Each report opens its own issue on GitHub. The developer sees your problem by its code and its
number there. You only ever need your code.

## Watching what happened: the replay

Each case keeps a replay of what was on the screen, so nobody has to guess "was it me?". Open the
case in **My help** and find **What happened (replay)**.

On your own case you see up to five small pictures in one column, each with your step in words
(*You opened the editor.*, *You pressed Publish.*) and a big red arrow at the step that failed:
*This is where Halley stopped. Not you.* (once, at that step, on the full replay too). Each picture
is labelled with Halley's own name for what that step touched (for example *New edit*), and the one
where it went wrong says *That didn't work* with what you pressed for it (for example *New edit*), or
the screen it was on. A step with no picture is a small box with the screen's name. *Help was open* is shown
only on a step that was Help's, and a picture's label is drawn only where it fits. A button you pressed is told
once: what it started is not told again, and never as done when it failed. The pictures show Halley's own
button and heading names, never your page's words or anything you typed. There are no times or
codes, Help's own steps are left out, and it fits a phone's width. This picture story is always what your case shows first; the full
replay is one tap away with **See the full replay** (**Back to summary** returns).

The office and admins see a strip of pictures with a red ring where a button was tapped and
**It went wrong here** at the step that failed (Help's own steps are left out of the strip). For
them **Watch it** opens the whole replay (**Hide** closes it):

- a slider with **‹** and **›** to go step by step, and the list of steps with their times (Help's
  own steps shown in grey, as *In Help: …*);
- *What they saw (rebuilt from Halley's state)*: the screen as Halley knew it at that step, drawn
  with Halley's own labels (the toolbar and its buttons, the list of drafts with its box and
  **New edit**, the chat with its box and Send, the preview and what it was doing), which buttons
  were greyed out, the Help card shown and the last messages with the assistant;
- *The Halley page (masked recording)*: the page's layout with every word shown as a grey block.
  **Show words** shows the words (**Hide words** hides them again). The site's preview inside the
  editor can't be recorded; it shows as a grey box marked *Site preview (can't be recorded)*;
- *Halley's server at this moment*: the server's own notes for that step, lined up on the same clock.

Only the person the case is about, editors (the office) and admins can watch a replay. Other
volunteers can't.

A replay can be partly missing. It then says why, for example *Halley's server was out of room, so
only the steps and the logs were kept.*, *The detailed recording was trimmed to fit the size kept for
one case.* or *Removed to stay within Help's storage limit.* The list of steps and the server's
notes are always kept.

## Where your report is, in My help

Each case in **My help** says where it is in one line:

- *Received. Help has it.*: Help has it, and it hasn't been sent yet.
- *Sent to the developer.* (or the name an admin chose): it is on GitHub for the developer.
- *Waiting to reach the developer. Halley keeps trying; nothing is lost.*: Halley couldn't reach
  GitHub yet, and keeps trying.
- *This is sorted now. Thank you for telling us.*: the developer closed the issue on GitHub as
  completed. It never says it was fixed.
- *This won't change soon. Thank you for telling us.*: the developer closed the issue as not planned.

Closing the issue on GitHub closes the case in Halley: there is no button for it in Halley. If the
developer opens the issue again, the case says *Sent to the developer.* again.

When one of your cases closes, a small dot appears on the corner of the **Help** tab (screen readers
hear "Help (something new in My help)"); the first Help card then says *Something new in My help.*
with **Open My help**, and the case shows **Something new** until you open it.

A stuck moment (nothing broke, you couldn't find how to do something) goes to the developer like
any other report when you send it.

## Ideas

**I have an idea** on the first card walks you through it: **Let's write it up**, then
**What would it let you do?** and **How often would you use it?**
(**Every week**, **Every month**, **Now and then**), then **Here's what I'll send**. **Just send
it** sends it as it is. Ideas go to the developer like problems; your words stay in Halley.

## Picking up a paused goal

If you paused a goal with **Not now** and press **Help** again, Help first asks
**What would you like to do?** with **Carry on with: …** (your goal) and
**Something new** side by side. Tapping the goal badge itself carries on straight away.

## By email

When someone emails Halley that something is broken, the email becomes a help case. Halley asks
them nothing by email and sends nothing back about it.

## For editors and admins: the Help board

**Help cases** in the account menu opens the **Help board** (admins: **Open the Help board** on the
**Admin** screen). It shows:

- One line about Halley, checked by itself when the board opens (*Checking Halley…* while it runs):
  whether Halley's server, the assistant, email and the link to the developer all answered, for
  example *Halley is fine right now: the server, the assistant, email and the link to the developer
  all answered.*
- Only when something hasn't reached GitHub yet, one line saying so and why, for example *1 report
  is waiting to reach GitHub: Waiting to reach the developer, tried 3 times — GitHub said 401: token
  expired or not accepted*. Admins see **Try now** beside it. When GitHub refuses, the reason quotes
  GitHub's own words, for example *GitHub said 403: not allowed (“Resource not accessible by
  integration”)*, which means Halley's GitHub access can't write issues in the help repository: an
  admin installs Halley's GitHub App there, or sets `HALLEY_HELP_GITHUB_TOKEN` to a token that may
  write its issues, then presses **Try now**.
- Every report, newest first: what happened, who, when, and its GitHub issue (for example *#119 ·
  Open* or *#119 · Closed*, linked to the issue), *Waiting to reach GitHub*, or *Not sent*. Tap a
  report to open its case.
- Admins also have **Check GitHub now**, which reads every open issue back at once.

Opening someone else's case shows what happened, what Help noted, the replay, the GitHub issue, and
**What they saw in Help** (the goal card and the last card, its buttons listed as words after
*Choices:*). Admins also read *Close the issue on GitHub to close this case.* beside an open issue.
**Help them now** (with the person on the phone) is explained in the help topic on Help step by
step.

## For admins: the developer's view

At the bottom of every case, admins can open *For the developer: the brief and the stitched trace*
(with the name an admin set). It has **The brief** (the problem written for the developer, with a
first line that sums it up, the steps, the evidence, what was tried, the likely cause, open
questions, and how serious it is), **The stitched trace** (the device's steps and Halley's own
notes on one timeline, with the request that failed marked in red, a line saying so when Halley's
server never saw it, a request the server finished after the browser gave up, routine status checks
counted on one line, and Help's own taps folded into one *In Help* line, except a Help request that
failed or that Halley's server noted a problem for), everything the person did and said, and
**Copy everything for my coding agent**. The brief also says how to replay the problem on the
developer's own copy of Halley (the typed words are left out), except when there is nothing to
replay: a failure from in front of Halley, a case from a device where nothing failed (*no replay
check (nothing failed on this device)*), a case an email made (*no replay check (no device came
with it)*), or a stuck case, whose brief says why instead (*Reproduced: no replay check (in front
of Halley)*).

On the **Admin** screen, **Halley Help** has Help's own small daily AI allowance (separate from the
editing allowance), the name messages use for the developer, where help issues go on GitHub, names
the model Help uses now with **Change Help's model** (it takes you to the AI models section's
**Halley Help Model**), and *Help's disk cap (MB; the oldest goes first)*, saved with the other
settings. The AI models section has **Halley Help Model**: the AI Help's own agent uses, from any
provider Halley is set up with (or follow the install). Help always uses its own small daily
allowance.

The device always keeps 10 minutes or 5 MB and problems frozen on the device for 7 days, and one
replay keeps at most 4 MB. Nothing in Help goes by age: under the cap (2 GB unless an admin changes
it) everything stays. Over it, the oldest goes first: the masked recordings, then the rebuilt
screens, then the attachments of closed problems, then whole cases whose issue isn't open. Logs
count toward the cap but keep their own limits. When Help is nearly out of room, or many reports
arrive at once, new replays keep less for a while.

## Common questions

**Will my name be on GitHub?** No. The developer sees your role and your kind of device,
never your name, your email address or your words.

**How will I know it's sorted?** Your case in **My help** says so once the developer closes the
issue: *This is sorted now. Thank you for telling us.*

**Can I see what was sent?** Yes. Open the case in **My help** and tap the line about GitHub.

**Who can watch my replay?** You, the office (editors) and admins, inside Halley. GitHub never gets
the replay, only the list of steps with no words.

**Does the replay show what I typed?** The masked recording shows every word as a grey block until
someone allowed to watch taps **Show words**. What you type into a box is never recorded, only that
something was there.

**Why does the replay show a grey box where my page was?** The site's preview inside the editor
can't be recorded, so it shows as a grey box.

## Technical notes (only for users who ask)

- Replays are built from the same event log as the steps: replay B (Halley's own state, rebuilt)
  and replay A (a masked recording of the Halley page). Under pressure A is dropped first, then B.
  Issues with a replay that shows steps get the label `help:replay-attached`.
- `pnpm repro --case <code>` (in Halley's code) writes a Playwright script from the issue's JSON
  bundle (the person's steps; Help's own are left out) and runs it twice: before (on the reported
  build given with `--before-base`, or replaying the recorded failure) and after (on a local Halley).
  It names each Halley's own build. A run that never saw it fail says *Couldn't reproduce*; a failure
  from in front of Halley that answers now is *Not proof* (exit 6); a `--commit` that isn't what ran
  exits 7; a pass on the reported build itself (the bundle names it) is *Not proof: this is the
  reported build* (exit 8).
- The issue's evidence table folds Halley Help's own lines into one *+N Help lines* count; every line
  is still in the bundle.

- Each issue starts with Help's ticket stub, as text, carrying the case's reference code.
- Issues open in Halley's own code repository (by default `vrwarp/halley`), one per report. Each
  carries a "fingerprint" (the error code, Halley's own code locations, the screen and the step).
- When none of Halley's notes carry the report's own request ids, the issue says *not matched by
  request id* and carries all of Halley's notes from a few minutes around it, in full (codes, routes,
  statuses, timings and request ids; never names or words), including other people's activity; each
  of those lines is marked as not matched.
- Halley's server keeps the web app's source maps for itself. They are made when Halley is built,
  kept beside the app, never sent to a browser (the app's files don't point at them, and asking for
  one gets "not found") and never sent to GitHub. Help uses them to turn the app's shortened code
  locations into Halley's real file and function names in the developer's brief and the
  fingerprint, so the same problem keeps the same fingerprint after Halley is rebuilt.
- Halley reads open issues back from GitHub every few minutes; closing one closes its case.
