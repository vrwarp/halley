---
topic: help-feedback
title: After you send: the developer, fixes and the Help board
summary: What Help sends and what stays in Halley, the progress steps up to Changed, try again, ideas, and the Help board for editors and admins.
reviewed: 0e91582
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

# After you send: the developer, fixes and the Help board

![The Help board: For days when Halley is down at the top (Open the office log, what to do with a report someone sends), then Check now with its one-sentence answer, and the cases in columns from Received to Person told, oldest first](images/help-board.jpg)

When Help sends a problem on, it goes to the developer who looks after Halley, and you can follow
it in **My help** until you are told what happened. This page explains what is sent, what stays in your church's
Halley, the steps a problem goes through, and the Help board that editors and admins use.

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
your words*. A case the office logged for you, or an email, asks
nothing about a device and shows no such list. For a "hard to find" note the list says *What stays in Halley for the office:*. When something can't be added now, Help says why, for example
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
and why (never the words themselves), and once it has gone your case says *Kept in Halley … The rest
went.* The receipt says the same before you send: *Kept in Halley: … The developer gets the rest.*

The last line of **Here's what I'll send** says this in one sentence. Tap it
(**See exactly what goes**) to read exactly what will go; on your case in **My help** the same line
shows exactly what went.

The developer sees your problem by its code and its number on GitHub. You only ever need your code.

## Watching what happened: the replay

Each case keeps a replay of what was on the screen, so nobody has to guess "was it me?". Open the
case in **My help** and find **What happened (replay)**.

On your own case you see up to five small pictures in one column, each with your step in words
(*You opened the editor.*, *You pressed Publish.*) and a big red arrow at the step that failed:
*This is where Halley stopped. Not you.* (once, at that step, on the full replay too). Each picture
is labelled with Halley's own name for what that step touched (for example *New edit*), and the one
where it went wrong says *That didn't work* with what you pressed for it (for example *New edit*), or
the screen it was on. A step with no picture is a small box with the screen's name. A picture of the help page
(when Halley was away) is drawn as a small *Help* box saying *the help page*, not as a screen of
Halley, with what went wrong under it (for example *Halley didn't answer*). *Help was open* is shown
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

## The steps, in My help

Each case in **My help** shows where it is in one line of words (for example *Sent to the developer.
You'll see here when it moves.*), with seven dots underneath. On a wider screen each dot also has its
name:

- **Received**: Help has it.
- **Understood**: Help, or the developer, knows what went wrong.
- **Sent to the developer** (or the name an admin chose): it is on the developer's list.
- **Being worked on**: the developer is making the change.
- **Changed**: the change is made; it reaches Halley with the next update.
- **Changed, try again**: the change is now in your church's Halley.
- **You've been told**: the message about it went out to you.

When something new happens on one of your cases, a small dot appears on the corner of the **Help**
tab (screen readers hear "Help (something new in My help)"); the first Help card then says
*Something new in My help.* with **Open My help**, and the case shows **Something new**.

When the change has reached Halley and the developer has checked the message, your case's line says
the same short message for everyone, for example *Sam changed Halley because of what you told us.
Please try it again.*, and under it a line says how many people your report helped, you
included (*Your report helped 6 people.*, or *1 person* when it was only you), with **Try again**, which takes you back to the draft and shows the step where it went
wrong, with the outline on its button (for a publish that failed: *Tap Publish at the top right.*).
The developer may also have written one short sentence about what changed (for example *The New
edit button now works when a draft title is long.*); it shows under the message on your case (headed
**What changed**) and in My help. When they wrote none, nothing is shown, not even the heading.
A case where you were stuck (nothing broke) gets the same message, without **Try again**, and the
developer approves it without a replay check: there is nothing to replay.

Other things you may see on your case:

- **Not planned**: when the developer decides not to change Halley: *This won't change soon. Thank
  you for telling us.*
- *This is sorted now. Thank you for telling us.*: when the developer closes the issue on GitHub as
  completed without a fix in Halley's code (a rebuild or a restart sorted it, or the problem was
  outside Halley). Closing on GitHub closes the case: there is no button for it in Halley. The case
  and My help then say it in place of the progress steps; they never say it was fixed. The
  developer's panel on an open issue with no fix says so: *Close the issue on GitHub as completed.*
- *This was a practice run. Nothing was really down. Thank you, your report reached the developer.*:
  a report from a rehearsal that is over ends on this, on its own page too.
- My help and your case always show the same one line about where it is. The ending is said once,
  at the top of your case: it isn't repeated as a message in the conversation below.
- *Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us.*: when your
  report was one of several left while Halley was down, everyone who reported it gets this one
  message, and your case and My help end on it (never "fixed": nobody changed Halley). The
  developer's issue is closed at the same time, by Halley itself.
- When the same problem happened to other people, your case joins theirs, and the developer sees it
  once, with how many people and how often.

If Halley can't reach GitHub for a while, it keeps trying and says so (*Waiting to reach the
developer. Halley keeps trying; nothing is lost.*).

## Stuck, but nothing broke

When nothing was broken and you were stuck finding something, Help does not send it to the
developer's list. It stays in Halley as a quiet "hard to find" note (and a note against the help
page for that task), which helps make the screens clearer. The case says so.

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

When someone emails Halley that something is broken and an editor files it as a help case, Halley
asks them nothing by email. When Halley has changed, they get the same message on the same email thread,
and anything they write back goes into the case in their own words.

## For editors and admins: the Help board

**Help cases** in the account menu opens the **Help board** (admins: **Open the Help board** on the
**Admin** screen).

- **Check now** (under **Is Halley the problem?**): checks Halley's server, the assistant, email
  and the link to the developer, and says in one sentence whether Halley is the problem, and how
  many people had trouble in the last hour.
- **Open the office log** (under **For days when Halley is down**): the one way to file for someone
  who rang or emailed in, explained in the help topic on broken days.
- **Asked for a person**: anyone who asked for a person comes first, in their own row, with the time
  they asked.
- The cases in columns by step, oldest first, with short names for the helper: Received,
  Understood, Sent, Being changed, Changed, Change is live, Person told. A case solved without the
  developer shows **Sorted, not sent**. A moment where someone was only stuck, and didn't ask for
  anyone, is counted under **Where people get stuck** instead.
- A case or outage from a rehearsal (the practice switch was on) is marked **Practice** while the
  rehearsal runs; when it ends, its cases leave the board and My help.

Opening someone else's case shows **For the helper** (never on your own case): a one-line summary you
can read in ten seconds (who, what they couldn't do, what was tried and what came of it, for example
*Tried: restart my draft's preview (it worked)*, or *try it while I watch — it went through* when
they tried once more while Help watched, and where it went, for example *Goes to Sam by
itself* for a problem that goes to the developer after a quiet spell, until the person has been told
how it ended; skipping a card never counts as something tried), the steps in plain sentences,
**Suggested reply** (an email to copy, with **Copy**; once the person has been told how it ended, it
repeats the words they were sent, for example the outage's message, with their code; for someone who
isn't in Halley, such as a report from the help page without signing in or a name typed in the office
log, it gives only their code, to quote if they ring or email), and:

- One message box: **Reply to …** (in Halley), or **One reply for everyone (…)** with everyone who
  had the same problem; or keep what they sent you on the case with **Add as an email they sent** or
  **Add as call notes** (these stay in Halley; nothing added this way goes to GitHub). A report from
  someone who wasn't signed in has nobody to reply to in Halley; it says what code to ask for if they
  get in touch. The conversation on someone else's case has no second box: you write in this one.
  When it has no messages to show, there is no Conversation card on their case at all.
  *What was sent* on their case speaks about them by name (for example *Bea rang the office.*), and
  the line at the top says only where it is (*Sent to the developer.*, with the name an admin chose).
- **Send to the developer** for a case Help kept back, or **Sorted, no need to send**. This works for
  a moment where someone was only stuck too: Help never sends those by itself, but you can, when you
  think it is really a problem in Halley. **Why are you sending this to the developer?** takes a
  short reason of your own (optional); it goes to GitHub without names, and is left out if it names
  someone: then the rest still goes, and the case says *Sent to … . Your reason wasn't sent: it had a
  name from the people list in it.* If the export gate holds the whole report instead, it says *Not
  sent yet: the export gate is holding it until an admin looks at it.* Your reason shows as *The
  office added: …* under **What Help noted**, on the person's own case as well as on yours. Their
  case says nothing else about it: it keeps showing **What the office sees** and *Received. Help has it.*, says
  nothing about GitHub once it went, and gets the same ending message as everyone when the change
  reaches Halley.

**Help them now** (with the person on the phone) is explained in the help topic on Help step by
step.

## For admins: the developer's view

Admins see a line at the top of every case: *For the developer* (or the name an admin set), the
issue's number, the first line of the brief, and **Copy everything for my coding agent**. The rest of
the developer's view is folded at the bottom of the case under *For the developer: the brief,
GitHub and the stitched trace*. There, admins see **The brief** (the problem written for the developer, with a
first line that sums it up, the steps, the evidence, what was tried, the likely cause and how sure
Help is, open questions, and how serious it is), the issue's number on GitHub, **The stitched
trace** (the device's steps and Halley's own notes on one timeline, with the request that failed
marked in red, a line saying so when Halley's server never saw it, a request the server finished
after the browser gave up, routine status checks counted on one line, and Help's own taps folded
into one *In Help* line, except a Help request that failed or that Halley's server noted a problem
for), everything the person did and
said (an office-log case's words headed *The office wrote:*, line by line), the replay, and **Copy everything for my coding agent**. The brief also says how to replay the
problem on the developer's own copy of Halley (the typed words are left out), except when there is
nothing to replay: a rehearsal, a failure from in front of Halley, an outage (*no replay check (an
outage: Halley wasn't answering)*), a case from a device where nothing failed (no request failed and
nothing stopped: *no replay check (nothing failed on this device)*), a case the office logged or an
email made (*no replay check (no device came with it)*), or a stuck case, whose brief says why instead
(*Reproduced: no replay check (in front of Halley)*). When a fix has reached
Halley, the drafted message waits there under **The message to send:**, with a line above **Approve and send** saying
whether the replay was run again on the fix: *failed before ✓ · passes after ✓* with where each half
ran (*simulated: the recorded failure was replayed* when the reported build wasn't run), *Failed on
the reported build* (the first half of a proving run: the person hears nothing until the result),
*Replay still fails* (only on a build with the fix; the person is told then), *Couldn't reproduce: the replay never failed, so passing proves nothing yet.*, or
*Replay not rerun since the fix.* A pass only counts when it ran on a build with the fix, when the
failure was Halley's own (not from in front of Halley), and, for a replayed recording, only when the
failure was in Halley's own code (Halley's server logged an error for the very request the replay
checks, or, with no failing request, the error has a stack frame); otherwise the line ends *Not
proof: …* with the reason, in red. A replay that passes on the reported build doesn't catch the
failure: the line says *Couldn't reproduce on the reported build*, and a replayed recording never
counts after that, until a run fails on a real build. When the reported build has both failed and
passed the replay (flaky), its failure is never the "before": the line ends *Not proof: the replay
both failed and passed on the reported build (flaky), so it doesn't show a fix.*, the issue's first
line says *Reproduced: flaky on the reported build*, and
**Can't be replayed, send anyway** is still there.
**Approve and send** waits until the check proves the fix; until then it is greyed out, with the line *Approve and send waits for the replay
check* above it. A case where someone was stuck (nothing broke) has nothing to replay, so its
message sends without the check (no **Can't be replayed, send anyway** and no *Sent without a replay check*
for it). A failure in front of Halley has no fix to replay either: close its issue on GitHub.
A case where nothing failed on the device (or with no device) waits like any other, and its line gives
that reason instead of a replay to run, with no waiting line under it:
**Can't be replayed, send anyway** sends it. When the problem can't be replayed, **Can't be replayed, send anyway** sends it with
one tap; Halley keeps who chose it and why, and says so on the issue (*Sent without a replay check*,
or *Sent without proof from the replay check* when a check ran but didn't prove the fix).
Above the buttons, **What changed, in one plain sentence (optional)** lets the developer add one
short sentence for the people (one line, up to 160 characters; the empty box shows an example). It is said under the message on their case and in My help, and goes with the message in
the email; it stays in Halley and is not put on the issue. Left empty, nothing more is shown.
**Approve and send** sends the message to everyone with that problem (in Halley; by email to people
who emailed in). It can also be approved from GitHub, by the same rule: a reply of `/fixed-message ok`
waits for the replay check, and `/fixed-message ok anyway` sends it without one.

Below the board, under *For the developer and admins: GitHub, the outbox and Help's disk*,
everyone who uses the Help board (editors and admins) sees **Help issues on GitHub** (every problem with its step, how many
people, when it was last seen and whether it was seen in the last hour), **Check GitHub now**,
**The outbox** (anything waiting to reach GitHub and why, with **Try now**; when GitHub refuses, the
reason quotes GitHub's own words, for example *GitHub said 403: not allowed (“Resource not accessible by
integration”)*, which means Halley's GitHub access can't write issues in the help repository: an admin
installs Halley's GitHub App there, or sets `HALLEY_HELP_GITHUB_TOKEN` to a token that may write its
issues, then presses **Try now**; anything the export gate
left out, by name and reason, with **Send without it** or **Clear**), and
**Help's disk**: how much space Help uses and its cap (*The cap is 2048 MB; the oldest goes first.*;
admins also see *Change it in Admin, Halley Help.*). Only admins can check GitHub or use the outbox's buttons;
editors see the same, with the line *Only admins can change these.* Small amounts show in KB, so you can see the logs being written, and *Log files:* says how many
log files each part of Halley has (for example *control-plane 3 files (30 MB)*). The device always keeps 10 minutes or 5 MB and problems frozen on the device for 7 days,
and one replay keeps at most 4 MB. Nothing in Help goes by age: under the cap (2 GB unless an admin
changes it) everything stays. Over it, the oldest goes first: the masked recordings, then the rebuilt
screens, then the attachments of closed problems, then whole cases whose problem isn't open. Logs
count toward the cap but keep their own limits. When Help is nearly
out of room, or many reports arrive at once, new replays keep less for a while, and the board says
so: *New replays keep the steps and rebuilt screens, not the masked recording, until there is room
again.*

On the **Admin** screen, **Halley Help** also has where help issues go on GitHub, names the model
Help uses now with **Change Help's model** (it takes you to the AI models section's **Halley Help
Model**), and *Help's disk cap (MB; the oldest goes first)*, saved with the other settings. The AI models section has
**Halley Help Model**: the AI Help's own agent uses, from any provider Halley is
set up with (or follow the install). Help always uses its own small daily allowance.

## Common questions

**Will my name be on GitHub?** No. The developer sees your role and your kind of device,
never your name, your email address or your words.

**Why does my case say "Changed" but not "Changed, try again"?** The change is made but hasn't reached your
church's Halley yet. It changes by itself when it has, and you get a message.

**Why didn't my "stuck" case go to the developer?** Nothing was broken, so it stays in Halley as a
note about what is hard to find.

**Can I see what was sent?** Yes. Open the case in **My help** and tap the line about GitHub.

**I emailed instead. Will I hear back?** Yes, on the same email thread, once Halley has changed.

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
  It names each Halley's own build. `--report` comments `/replay fails …` and `/replay passes …` on
  the issue, which Halley shows as *failed before ✓ · passes after ✓*. A run that never saw it fail
  says *Couldn't reproduce*; a failure from in front of Halley that answers now is *Not proof* (exit
  6, reported with `in-front`); a `--commit` that isn't what ran exits 7; a pass on the reported build
  itself (the bundle names it) is *Not proof: this is the reported build* (exit 8); with `--report`,
  a fail on the reported build after an earlier pass there on the issue is *Not proof: … (flaky)*
  (exit 9), with no ticks.
- The issue's evidence table folds Halley Help's own lines into one *+N Help lines* count; every line
  is still in the bundle. An issue remembers the build it opened on, so a pass on that build is not
  proof.

- Each issue starts with Help's ticket stub, as text, carrying the case's reference code.
- Issues open in Halley's own code repository (by default `vrwarp/halley`), one per problem
  "fingerprint" (the error code, Halley's own code locations, the screen and the step), with
  later reports added as comments.
- When none of Halley's notes carry the report's own request ids, the issue says *not matched by
  request id* and carries all of Halley's notes from a few minutes around it, in full (codes, routes,
  statuses, timings and request ids; never names or words), including other people's activity; each
  of those lines is marked as not matched.
- Halley's server keeps the web app's source maps for itself. They are made when Halley is built,
  kept beside the app, never sent to a browser (the app's files don't point at them, and asking for
  one gets "not found") and never sent to GitHub. Help uses them to turn the app's shortened code
  locations into Halley's real file and function names in the developer's brief and the
  fingerprint, so the same problem keeps the same fingerprint after Halley is rebuilt.
- Halley checks GitHub every few minutes; the step changes when the developer links a fix, merges
  it, and when the running Halley contains it.
