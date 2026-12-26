---
topic: help-feedback
title: After you send: the developer and the Help board
summary: What Help sends and what stays in Halley, the replay, where your report is in My help, and the Help board and developer's view for editors and admins.
reviewed: 0d6a47f
sources:
  - packages/web/src/pages/AdminPage.tsx
  - packages/web/src/help/replay/ReplayView.tsx
  - packages/control-plane/src/help/replay.ts
  - packages/shared/src/help-replay.ts
  - repro/repro.mjs
  - packages/web/src/help/sheet/HelpSheet.tsx
  - packages/web/src/help/pages/FeedbackPanels.tsx
  - packages/web/src/help/pages/HelpBoard.tsx
  - packages/control-plane/src/help/github-help.ts
  - packages/web/src/help/pages/HelpPages.tsx
  - packages/web/src/help/HelpProvider.tsx
  - packages/web/src/components/AccountMenu.tsx
  - packages/web/src/components/AdminModelsPanel.tsx
  - packages/shared/src/help-feedback.ts
  - packages/shared/src/help-api.ts
  - packages/control-plane/src/help/issues.ts
  - packages/control-plane/src/help/brief.ts
  - packages/control-plane/src/help/scrub.ts
  - packages/control-plane/src/help/sourcemaps.ts
  - packages/web/vite.config.ts
  - packages/control-plane/src/help/service.ts
  - packages/control-plane/src/routes/help-feedback.ts
---

# After you send: the developer and the Help board

When Help sends a problem on, it goes to the developer who looks after Halley, and you can track it
in **My help**. Your personal details and page text stay inside your church's Halley, while editors
and admins can follow every report from the **Help board**.

## Sending

**Send** in Help (on a card that offers to tell the developer, or on the plain **What happened?**
form) sends your report right away: there is no extra step to check it first. Help then says
**Sent. You'll see it in My help.**

## What leaves Halley, and what stays

The developer works on GitHub, outside your church's Halley. Only a nameless version goes there:
the steps as Halley's own names for screens and buttons, codes, timings, and versions, and who
reported it only as a role and a device (for example *volunteer, iPad*), never your name. What you
typed or said in Help, the replay of what was on your screen, and what is on your pages stay in
Halley; the issue names your case's code so the developer can find it there.

GitHub only gets the list of steps with every word left out, and a link to the replay. The link
carries your Halley's web address, but it only opens for people signed in to Halley who are allowed
to watch it. Before anything goes, Halley also replaces every email address, the names of everyone
it knows, and the words you typed with *[left out]*; the rest of the report still goes.

Each report opens its own issue on GitHub. The developer sees your problem by its code and its
number there. You only ever need your code.

## Watching what happened: the replay

Each case keeps a replay of what was on the screen, so nobody has to guess "was it me?". Open the
case in **My help** and find **What happened (replay)**.

On your own case you see up to five small pictures in one column, each with your step in words
(*You opened the editor.*, *You pressed Publish.*) and a big red arrow at the step that failed:
*This is where Halley stopped. Not you.* (once, at that step, on the full replay too). Each picture
is labeled with Halley's own name for what that step touched (for example *New edit*), and the one
where it stopped says *That didn't work* with what you pressed for it (for example *New edit*), or
the screen it was on. A step with no picture appears as a small box with the screen's name.

*Help was open* is shown only on a step that belonged to Help, and a picture's label is drawn only
where it fits. Each button press is listed once—what it triggered is not repeated separately, and a
failed action is never shown as completed. The pictures show Halley's own button and heading names,
never your page's words or anything you typed. There are no times or codes, Help's own steps are
left out, and it fits a phone's width. This picture story is always what your case shows first; the
full replay is one tap away with **See the full replay** (**Back to summary** returns).

Editors and admins see a strip of pictures with a red ring where a button was tapped and
**It stopped here** at the step that failed (Help's own steps are left out of the strip). For them,
**Watch it** opens the whole replay (**Hide** closes it):

- a slider with **‹** and **›** to go step by step, and the list of steps with their times (Help's
  own steps shown in gray, as *In Help: …*). When the site's preview loaded again, the list says
  why, for example *The preview reloaded: a site file changed.*; *Halley does not know why* means
  nothing in Halley asked for it. The developer's list gets the reason only, never a file's name;
- *What they saw (rebuilt from Halley's state)*: the screen as Halley knew it at that step, drawn
  with Halley's own labels (the toolbar and its buttons, the list of drafts with its box and
  **New edit**, the chat with its box and **Send**, the preview and what it was doing), which
  buttons were grayed out, the Help card shown, and the last messages with the assistant;
- *The Halley page (masked recording)*: the page's layout with every word shown as a gray block.
  **Show words** shows the words (**Hide words** hides them again). The site's preview inside the
  editor can't be recorded; it shows as a gray box marked *Site preview (can't be recorded)*;
- *Halley's server at this moment*: the server's own notes for that step, lined up on the same clock.

Only the person the report is about, editors, and admins can watch a replay. Other volunteers can't.

A replay can be partly missing. It then says why, for example *Halley's server was out of room, so
only the steps and the logs were kept.*, *The detailed recording was trimmed to stay within the
per-case size limit.*, or *Removed to stay within Help's storage limit.* The list of steps and the
server's notes are always kept.

## Where your report is, in My help

Each case in **My help** says where it is in one line:

- *Received. Help has it.*: Help has it, and it hasn't been sent yet.
- *Sent to the developer.* (or the name an admin chose): it is on GitHub for the developer.
- *Waiting to reach the developer. Halley will keep trying; nothing is lost.*: Halley couldn't reach
  GitHub yet, and will keep trying.
- *This is fixed now. Thank you for telling us.*: the developer closed the issue on GitHub as
  completed.
- *This won't change soon. Thank you for telling us.*: the developer closed the issue as not planned.

Closing the issue on GitHub closes the case in Halley: there is no button for it in Halley. If the
developer opens the issue again, the case says *Sent to the developer.* again.

When one of your cases closes, it shows **Something new** in **My help** until you open it. Until
then an amber dot also shows on your initials at the top right of the dashboard, and beside
**My help** in the account menu.

A stuck moment (nothing broke, you couldn't find how to do something) goes to the developer like
any other report when you send it.

## Ideas

An idea for Halley goes the same way: tell Help about it (**Type a reply instead**, or the
**What happened?** box) and send it. It goes to the developer like a problem; your words stay in
Halley.

## By email

When someone emails Halley that something is broken, the email becomes a help case. Halley asks
them nothing by email and sends nothing back about it.

## For editors and admins: the Help board

Open **My help** from the account menu and click **Help board** at the top (admins also have it on
the **Admin** screen, under the **Help** tab). It shows:

- One line about Halley, checked by itself when the board opens (*Checking Halley…* while it runs):
  whether Halley's server, the assistant, email, and the link to the developer all answered, for
  example *Halley is fine right now: the server, the assistant, email, and the link to the developer
  all answered.*
- Only when something hasn't reached GitHub yet, one line saying so and why, for example *1 report
  is waiting to reach GitHub: Waiting to reach the developer (tried 3 times): GitHub said 401: token
  expired or not accepted*. Admins see **Try now** beside it. When GitHub refuses, the reason quotes
  GitHub's own words, for example *GitHub said 403: not allowed ("Resource not accessible by
  integration")*, which means Halley's GitHub access can't write issues in the help repository: an
  admin needs to install Halley's GitHub App there or update its GitHub token, then press
  **Try now**.
- Every report, newest first: what happened, who, when, and its GitHub issue (for example *#119 ·
  Open* or *#119 · Closed*, linked to the issue), *Waiting to reach GitHub*, or *Not sent*. Tap a
  report to open its case.
- Admins also have **Check GitHub now**, which reads every open issue back at once.

![The Help board: the line about Halley at the top, then Reports with one row per report showing what happened, who, when, and its GitHub issue (#1 · Open), and Check GitHub now on the right](images/help-board.jpg)

Opening someone else's case shows what happened, what Help noted, the replay, and the GitHub issue.
Admins also read *Close the issue on GitHub to close this report.* beside an open issue.

![A case as an admin sees it: the code and title, Sent to the developer with its GitHub issue, What Help noted, the replay pictures with Watch it, and the closed fold For the developer: the brief and the stitched trace](images/help-case.jpg)

## For admins: the developer's view

At the bottom of every case, admins can open *For the developer: the brief and the stitched trace*
(using the developer name an admin set). It contains:

- **The brief**: the problem written for the developer, with a first line that sums it up, the
  steps, the evidence, what was tried, the likely cause, and how serious it is.
- **The stitched trace**: the device's steps and Halley's own notes on one timeline. The request
  that failed is marked in red, along with notes when Halley's server never saw a request or
  finished one after the browser gave up. Routine status checks are counted on one line, and Help's
  own taps are folded into one *In Help* line (except a Help request that failed or that Halley's
  server noted a problem for).
- Everything the person did and said, plus **Copy everything for my coding agent**.

The brief also explains how to replay the problem on the developer's own copy of Halley (with typed
words left out), except when there is nothing to replay. In those cases, the brief says why instead:

- a failure that happened before reaching Halley: *no replay check (in front of Halley)*;
- an assistant that couldn't answer because the AI service refused Halley's key: *no replay check
  (the AI service refused Halley's key)* (an admin has to put in a working key on Halley's server;
  there is nothing to fix in Halley's code);
- a report from a device where nothing failed: *no replay check (nothing failed on this device)*;
- a report created from an email: *no replay check (no device came with it)*;
- a stuck moment: *no replay check (nothing broke)*.

### Help settings

On the **Admin** screen, the **Help** tab has **Help settings** below the board:

- Help's own small daily AI allowance (separate from the editing allowance), the name messages use
  for the developer, and where help reports go on GitHub.
- **Help's AI model**: the AI model Help's own agent uses, from any provider Halley is set up with;
  **Use default (currently: …)** leaves the choice to the server's own setting.
- **Help thinking**: how much that AI thinks before it answers (*Off*, *Low*, *Medium*, or *High*;
  *Medium* unless an admin changes it). More thinking uses more of Help's allowance, and answers
  take longer.
- **Help's disk cap (MB; the oldest goes first)**: how much disk space Help keeps on the server.

**Save Help settings** saves all of them together. Help's model and thinking level are chosen only
here; the **AI & budget** tab has the models used for editing. Help always uses its own small daily
allowance.

Each device keeps up to 10 minutes or 5 MB of recent activity, plus frozen problem snapshots for 7
days, and a single replay keeps at most 4 MB. Nothing in Help expires by age: under the cap (2 GB
unless an admin changes it) everything stays. Over the cap, the oldest data goes first—masked
recordings, then rebuilt screens, then whole cases whose issue isn't open. Logs count toward the cap
but keep their own limits. When Help is nearly out of space, or many reports arrive at once, new
replays keep less for a while.

## Common questions

**Will my name be on GitHub?** No. The developer sees your role and your kind of device,
never your name, your email address, or your words.

**How will I know it's fixed?** Your case in **My help** says so once the developer closes the
issue: *This is fixed now. Thank you for telling us.* An amber dot on your initials on the
dashboard, and beside **My help** in the account menu, tells you there is something new to read.

**Can I see what was sent?** Your case in **My help** shows what Help noted and where it is. The
developer's copy on GitHub is the same report with names, email addresses, and your words left out.

**Who can watch my replay?** You, editors, and admins, inside Halley. GitHub never gets
the replay, only the list of steps with no words.

**Does the replay show what I typed?** The masked recording shows every word as a gray block until
someone allowed to watch taps **Show words**. What you type into a box is never recorded, only that
something was there.

**Why does the replay show a gray box where my page was?** The site's preview inside the editor
can't be recorded, so it shows as a gray box.

## Technical notes (only for users who ask)

- Replays are built from the same event log as the steps: replay B (Halley's own state, rebuilt)
  and replay A (a masked recording of the Halley page). Under pressure A is dropped first, then B.
  Issues with a replay that shows steps get the label `help:replay-attached`.
- `pnpm repro --case <code>` (in Halley's code) writes a Playwright script from the issue's JSON
  bundle (the person's steps; Help's own are left out) and runs it twice: before (on the reported
  build given with `--before-base`, or replaying the recorded failure) and after (on a local Halley).
  It names each Halley's own build. A run that never saw it fail says *Couldn't reproduce*; a failure
  that happened before reaching Halley but succeeds now is *Not proof* (exit 6); a `--commit` that
  isn't what ran exits 7; a pass on the reported build itself (the bundle names it) is *Not proof:
  this is the reported build* (exit 8).
- Issues open in Halley's own code repository (by default `vrwarp/halley`), one per report. Each
  carries a "fingerprint" (the error code, Halley's own code locations, the screen, and the step).
- When using a personal token instead of Halley's GitHub App, set `HALLEY_HELP_GITHUB_TOKEN` to a
  token with permission to write issues in the help repository, then press **Try now** on the Help
  board.
- When none of Halley's notes carry the report's own request IDs, the issue says *not matched by
  request id* and carries all of Halley's notes from a few minutes around it, in full (codes, routes,
  statuses, timings, and request IDs; never names or words), including other people's activity; each
  of those lines is marked as not matched.
- Halley's server keeps the web app's source maps for itself. They are made when Halley is built,
  kept beside the app, never sent to a browser (the app's files don't point at them, and asking for
  one gets "not found") and never sent to GitHub. Help uses them to turn the app's shortened code
  locations into Halley's real file and function names in the developer's brief and the
  fingerprint, so the same problem keeps the same fingerprint after Halley is rebuilt.
- Halley reads open issues back from GitHub every few minutes; closing one closes its case.
