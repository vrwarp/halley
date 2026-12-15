# Halley support: critical user journeys

Companion to `docs/support-plan.md` (revision 11). Each journey names the person, the situation,
what Halley does, and what counts as failure. The six marked **[browser test]** are tests on the
real stack with the failure injected; the rest are checked by unit tests or by hand.

People:

- **Dana**: volunteer contributor; uses a phone, in ten-minute gaps.
- **Marcus**: part-time office administrator and editor; publishes on Fridays.
- **Pastor Helen**: never signs in; emails the office.
- **Sam**: volunteer tech admin; runs Docker on a Synology NAS.
- **The author**: builds Halley.
- **Jordan**: maintains the GitHub repository.
- **Priya**: office manager at another church, and its only admin.

## A. In the moment

**J1. Dana: the upload fails. [browser test]** At 9:40pm, on her phone, she adds a photo to the
retreat page. The upload fails with a server error.
- The error says in one sentence what failed, with **Try again**, **Get help with this** and
  **Copy details**.
- It also carries the two lines: "This is not something you did." / "Your changes to *Retreat* are
  saved (9:38pm). You can close this."

Failure: a generic message; a guess about her work; no way forward.

**J2. Dana: "how do I copy last year's retreat page?"** Not a fault. She goes **Get help** →
"something else"; nothing wrong is found. Halley offers **Ask the draft's assistant** (pre-filled)
and the help topic on copying, which points to **Make a copy…**. Nothing is reported.

Failure: a report for something that exists.

**J3. Marcus: Friday publish, a broken link. [browser test]** 11:50am. The publish stops at
**Built page links**. The screen lists each broken link with its page and offers **Open the page
with the broken link**. Because this is the only failing check, it also offers **Publish anyway**,
saying "3 links will lead nowhere until fixed". He publishes, and the activity log records it.

Failure: the cause only in a log; the whole publish blocked by one link; a build failure that can
be overridden.

**J3b. Marcus: Friday publish, a change that breaks the build.** The **Production build** fails
on the *Retreat sign-up* page (`sign-up.astro`), changed in this draft by *Add the retreat sign-up
form* (Thursday 8:12pm). The screen names the change, then the page and file, and offers **Publish
without this page**: "The *Retreat sign-up* page will not be published. Its changes move to a new
draft, *Continued: Retreat*, for next time." It names the page that links to it. He confirms; the
checks run again and the rest goes live; *Continued: Retreat* exists, owned by Dana, starting from
the site as just published plus the sign-up form, with a line at the top saying what it is and that
it can be deleted if not needed.
Dana gets a notice naming the page and the new draft: "You don't need to do anything now; Marcus
will sort it out, or text him if it's urgent."

Failure: later changes thrown away; the left-out change gone; Dana finding out from a parent; a
screen that says who "broke" the site; an existing page left at last week's version without a
loud warning.

**J3c. Helen: a photo that must never go out.** A photo of children without permission is in
Dana's draft (uploaded from her phone, stored by Halley as WebP with a thumbnail, and given to the
assistant), and also in a copy Grace made of it. Marcus uses **Delete for good** on it and confirms
twice. Halley follows where the photo came from and removes it, one draft at a time, from both
drafts' history (autosave refs and reflogs included), the backup mirror, the staged upload, the
thumbnail, screenshots and build output, and the assistant's stored conversation. Its check finds
no copy. Dana and Grace are told kindly. The screen says Dana gave it to the assistant on
Thursday, so it was sent to the AI service and cannot be taken back, and that backups made before
now still hold the chat records, with their lifetimes.

Grace had her copy open and makes an inline edit straight after; the photo does not come back.

Failure: the photo in any commit, ref, reflog, mirror, upload, screenshot, stored conversation or
other draft; a claim that a copy was removed when it was not; a "for good" deletion that someone
could tap by accident.

**J3d. The photo is already on the website.** The parent saw it on Sunday. Marcus presses **Delete
for good**; the first line says "This photo is on your live website now." **Remove it from the
website** prepares a removal draft from the live site (nothing else of anyone's goes with it),
lists the two pages that show the photo, and the assistant removes it from them before the
publish. Until it merges, **Unfinished: photo still on your live website** is on his and the
admins' dashboards. The church's website history on GitHub is public, so the screen says anyone
can still find it in earlier versions, that taking it out of history needs whoever can sign in as
*stmarks-web*, and points to the runbook page; **Unfinished: photo still in your website's
history** stays on the admins' dashboards until an admin clears it after checking, and shows only
weekly once marked "Asked the person who holds the account". The result screen starts with what is
still left, never "Done", and names Sam, who is not away.

Failure: "done" while the photo is on the site or findable in its history; other people's
unfinished changes published with the removal; steps that need an account nobody is told about.

**J4. A draft will not start. [browser test]** Dana's draft's workspace fails to start.
- After 60 s the waiting state says it is taking longer than it should.
- **Get help** checks and says the workspace did not start, with its code. It says "Saved up to
  9:38pm" from the branch backup, and that anything after that may be lost if the workspace cannot
  come back. It offers **Try again**.
- Marcus, as an editor, sees the same check on her draft and its code, never her chat.

Failure: an endless spinner; content shown to Marcus.

**J5. Dana: "why can't I edit this?"** A teammate's draft opened from a link is read-only. The
banner says so and offers **Make a copy…**.

Failure: a report.

**J6. A request about the website.** "The youth page shows last year's dates." The check finds
nothing wrong and offers **Ask the draft's assistant**, pre-filled.

Failure: a report against Halley.

**J7. Dana tells the editors.** **Try again** fails, so she taps **Tell the editors**.
- She adds a note and a needed-by date ("flyer goes out Friday", Friday) and sends.
- Halley says "Sent to Marcus and Grace."
- **Also send a text** opens her phone's share sheet with a fixed message and the report's link
  (on a computer: **Copy a message**). The link shows nothing to anyone not signed in to Halley.
- For 10 minutes she can **Take back** a report sent by mistake, whether or not anyone looked.

Failure: she has to write anything; she cannot tell who got it; the text and the report end up in
different places.

**J8. Marcus answers.** He opens Dana's report, by email if email is set up, otherwise from his
dashboard count. It shows what she was doing, her note and date at the top, the checks and the
storyboard. He taps **Reply → Tomorrow**. Dana sees "Marcus: Tomorrow" in **My reports** and as a
notice. Before he replied, **My reports** showed "No reply yet".

Failure: Dana sees whether he opened it (including by **Take back** disappearing); reports pile up
unseen.

**J9. Reminders.** Marcus has set **Away until** Tuesday, so Dana's report goes to Grace meanwhile.
On Thursday, the working day before its needed-by date, it is still unanswered: the recipients see
it again and get one reminder email. Dana gets nothing from the reminder system.

Failure: reminders counted in calendar days while the office is closed; messages to the reporter
about a colleague.

## B. Admin and server

**J10. Sam: "something is wrong."** He opens **Admin → Status**:
- each part ✓ or ✗, with "since" and a failure count (the services report their own start time,
  start count, version and memory);
- settings set, missing or rejected, with where to fix them;
- the last successes;
- recent errors with request ids;
- **Download logs**.

Failure: it needs the model or Docker's socket; the values of keys shown.

**J11. Sam is told.** GitHub fails for 15 minutes. Admins get a red banner, and the chosen
recipients get one email; a "recovered" email follows when it clears. An overnight 5-minute NAS
restart sends nothing.

Failure: he hears it from Marcus; a mailbox full of blips.

**J12. Halley itself is down.** The control plane's container is dead, so Halley cannot email.
- The external uptime check Sam set up as the runbook's first step tells his phone. It would also
  have told him if the whole NAS were off. DSM's notification that a container stopped is a second
  signal.
- `docker ps` and Container Manager show "unhealthy".
- The runbook's printed page tells him what to check.

Failure: the plan promising an email from a dead process.

**J13. Sam (or Priya) updates.** Status shows a newer release, and from its `release.json`:
- one new required setting she does not have ("Before you update: this needs `X`"), and two
  lines to add to her compose file, shown exactly;
- that the database changes;
- how to go back: `scripts/update.sh --rollback`, or the Container Manager clicks with the previous
  tag filled in; and that putting the pre-update database backup back loses what was recorded in
  Halley since (reports, replies, activity, people added), never pages or settings.

Priya, who never opens Status, got one email to admins saying the new release needs a setting.
After updating, Status shows the new version and all ✓.

Failure: a required setting discovered by a crash; going back that loses pages or settings; a
promise that nothing at all is lost.

**J14. Phase 0: removing the old feature.** Sam follows the removal note: back up, pull, remove the
old containers, delete the profile and keys, prune images, remove the old volumes (or folders, if
he changed them into folders by hand) and the `/next/` rule in DSM, and check. There is nothing to revoke: the old feature used the install's own
model key and GitHub credential.

The note names the volumes (`halley-developer`, `halley-canary-workspaces`, `halley-builds`) and
gives the SSH command to remove them, since Container Manager may have no screen for it.

Failure: old containers left running and spending; a step he cannot find in Container Manager.

## C. Broken states

**J15. The server does not answer.** The reverse proxy returns 502. Dana's browser has Halley's
Service Worker, so it shows the offline page: "Halley's server is not answering. It is not you.
Halley can't check your work right now." Because the server had last told her browser that her
draft was backed up at 9:38pm, it adds "Last backup confirmed: 9:38pm". It offers **Copy a message for your admin** (a fixed text) and
reloads by itself when Halley answers again. A site preview that returns 502 is never replaced by
this page, nor is any error Halley itself sent.

Failure: a blank page; a claim that her work is kept; Halley's own error hidden.

**J16. Signed out, cannot sign in.** The sign-in page tells the person who just tried either that
they are not on the list (ask your admin) or that Halley's sign-in is not answering.

Failure: a loop.

**J17. The AI is down. [browser test]** The model key is rejected. The draft's assistant cannot
answer, and Status names the setting. The guided check and reports work fully.

Failure: support itself depending on the model.

**J18. The app crashes. [browser test]** An error in Halley's code crashes the editor. The crash
screen shows **Get help with this** and **Copy details**. The report carries the error type, the
top built frame and the steps before it, which survived in `sessionStorage`.

Failure: a white screen; evidence lost.

**J19. "Can't check right now."** Neither the workspace nor the server can be reached. The line
says "Halley can't check right now. Your draft was last backed up at 9:38pm; if this page closes,
it reopens from there. Try again in a few minutes. If it still says this, tell your editors or text
them."

Failure: "don't close this page" with no way out; a guess; a "try again" with no next step.

## D. To the developer

**J20. Sending it on.** Priya, the only admin, opens a report and decides to send it on.
- She chooses **Email the developer**, which needs no GitHub account. The page shows the support
  address and the fixed text (code, signature, versions, failing checks, device, bundle id), each
  with **Copy**, so she pastes them into Gmail in her browser. (**Open in my email program** would
  open a desktop email program instead.) She sends it herself.
- Sam would choose **Open a GitHub issue**. The page first says the issue will be public under his
  account, searches for the signature, then opens the issue form, filled in.
- On a modified build of Halley, neither button is shown.

Failure: a GitHub account required; anything personal in the text; a fork's reports going to the
project.

**J21. The developer reads it.** The author reads the issue on their phone: code, signature, versions
and checks. When they need more, they ask for the bundle by id; the admin downloads it and sends it.
They read `storyboard.txt` and runs `jq` on `bundle.json`.

Failure: they still have to ask "what did you do?".

**J22. The replay.** For a bug on one of the five tested journeys' screens, the author opens the
bundle in `/__replay` on their development build. The screens, re-rendered with example content,
step through the storyboard. A bundle from another version shows a warning.

Failure: anything from the church in it; `/__replay` present in a production build.

**J23. Jordan triages.** The issue arrives labelled `from-support` and `needs-triage`. The Action
adds `old-version` (with a canned comment) when the version is old, and `fork` for modified builds.
There is one open issue per signature; the rest are duplicates.

Failure: bundles attached to issues; issues from installs without a code; triage on every
notification.

**J24. Same bug again.** Another report has the same signature (the code and the source function,
not the version). **Open a GitHub issue** first searches for that signature, so the existing issue
is found. The admin adds a 👍, and a comment only when the version differs.

Failure: three issues for one bug; a new signature every release.

## E. Trust

**J25. What leaves.** A canary test seeds names, emails, titles, slugs, file names, content and a
note, then runs one journey. Nothing that can leave contains any canary in any form: not the
bundle, the issue text, Copy details or the copy-for-admin text.

Failure: any hit.

**J26. Helen and the board.** Marcus shows Helen `docs/support-privacy.md`:
- what is collected and what stays;
- what can go, with a real example;
- who decides (any admin, one report at a time) and who receives (all editors and admins, or those chosen);
- who receives it, and for how long;
- that support can be switched off.

Failure: she cannot tell what leaves.

**J27. Switched off.** An admin turns **Support reports** off: no **Tell…** buttons, while honest
errors, the guided check and Status remain, and the website is unaffected. With **Alerts** off, the
banner is all that remains.

Failure: anything else changes.

**J28. The preview cannot act as you. [browser test, Chromium and WebKit]** A site's script tries
to call Halley's API from the preview frame, and from the preview opened in its own tab, including
after navigating to `/__halley_p/<draft>/` (which no longer exists) or a keyless `/p/<draft>/`. Both are refused: the frame is
sandboxed, every preview response carries a sandbox policy, the API refuses `Origin: null`, and
everything under `/p/` accepts only the draft's read-only preview key in the address. A script in
the preview in its own tab that runs `location = '/x'` gets a sandboxed preview or a fresh app
page, never draft content at the app's own address. On an ordinary assistant-written site, the
same test checks that `/images/x.png` renders (rewritten by the server), a CSS background loads,
live reload works, and an inline edit saves (through the app).

Failure: a site's code acting as the admin viewing it; the test still passing with the sandbox
removed.

**J29. Back up before an update.** Priya updates through Container Manager, where `update.sh` does
not run. Status → **Back up now** makes a consistent copy of the database. Her data is in a NAS
folder, so Status names it as File Station shows it; on an install using a Docker volume, it
would say that File Station cannot show it and point to the runbook's SSH steps. After the update,
Halley's own automatic pre-update copy is kept, however often she presses **Back up now**.
The runbook gives the clicks to go back, and says what is lost if the backup is put back.

Failure: an update with no backup; a promise that nothing is lost.

**J30. Nobody to tell.** Every recipient is away. Dana's **Tell…** button is replaced by "Nobody
can receive reports right now." with **Also send a text**, the message filled in. On Priya's
install, the only admin, she is the alert recipient by default. On an install with several admins
and no alert recipients chosen, every admin's dashboard asks who should be told.

Failure: a report sent into nothing; alerts going to whoever installed Halley; a question only on a
page nobody opens.
