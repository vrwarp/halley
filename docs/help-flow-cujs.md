# The help flow: critical user journeys

Companion to `docs/help-flow-plan.md` (draft 2). Each journey: who, the situation, what Halley does,
and what counts as failure. **[browser test]** marks journeys tested on the real stack with the
failure injected.

People: **Dana** (volunteer, phone, ten-minute gaps), **Marcus** (part-time office administrator,
editor), **Grace** (the other editor), **Pastor Helen** (never signs in; emails the office), **Sam**
(volunteer tech admin), **the owner** (the developer, also an admin).

## When something breaks

**J1. Dana's upload fails. [browser test]** At 9:40pm on her phone: "The photo couldn't be uploaded
because Halley's server had a problem." **Try again**. "This is not something you did." "Your
changes to *Retreat* are saved (9:38pm). You can close this." One button, **Get help**; the code
and **Copy details** are under **Details**.
Failure: "Something went wrong"; a guess about her work; a code in the main sentence.

**J2. Too big.** "This photo is too big to upload." **Make the photo smaller**. No "not something
you did".
Failure: blaming the server for a size limit.

**J3. A draft won't open. [browser test]** After 45 seconds: "This is taking longer than it
should." with **Get help**, and "You can close this and come back; your draft will be here." The
check says "Halley couldn't open your draft", what is saved, and **Try again**. For Sam, the
report's server details say why (for example, out of memory).
Failure: an endless spinner; "workspace" in the sentence; no cause for Sam.

**J4. How do I…?** On the dashboard, Dana can't find how to copy last year's retreat page. **Get
help → How do I…?**, types "copy last year's page": the help topic on **Make a copy…** opens in
the app. No checks run. (Inside a draft, **Ask the assistant** is also offered.)
Failure: ten seconds of checks; a draft started just to ask.

**J5. The app crashes. [browser test]** A crash screen (no raw error text) with **Get help** and
**Details**; the steps from before the crash are kept.
Failure: a white screen; error text shown; lost steps.

**J6. The server doesn't answer. [browser test]** The NAS's reverse proxy returns 502. "Halley's
server is not answering. It's not you, and the church website is not affected." **Copy a message
for Sam**. It reloads by itself when Halley is back.
Failure: the proxy's error page; a blank page.

**J7. Can't sign in.** "Your email isn't on Halley's list yet. Ask the person who looks after Halley
for your church to add you." or "Halley's sign-in isn't answering right now."
Failure: a loop; "you're not on the list".

**J8. The assistant's limit.** "You've reached today's limit for the assistant; it resets at
midnight." **Get help** does not send her back to the assistant.
Failure: being sent to an assistant that can't answer.

## Telling someone and getting an answer

**J9. Dana tells Marcus; Marcus answers. [browser test]** **Try again** fails. **Get help** shows the
findings as they arrive and **Tell Marcus** from the start. She adds "flyer goes out Friday", sends:
"Sent to Marcus and Grace. They'll get an email." **Also text Marcus** opens her share sheet. Marcus
gets an email, opens the report, taps **Seen, on it**. Dana gets an email "Marcus replied: Seen,
on it", and **My reports** shows it unread.
Failure: describing it from scratch; waiting for the check; not knowing who got it; finding out
only by opening Halley.

**J10. Email isn't set up.** Same as J9 on an install without outbound email: "Saved for Marcus and
Grace. They won't know until they open Halley." **Text Marcus** is the main button.
Failure: "Sent to Marcus" when Marcus was not told.

**J11. Saturday night.** Dana sets **needed by** Sunday: "If it's for Sunday, text Marcus too."
Failure: she thinks Marcus knows; Sunday goes wrong.

**J12. She gave up and told him later.** Dana closed Halley at 9:41pm. At 10:30pm she opens **Get
help**: "Earlier today: the photo upload on *Retreat* failed (9:40pm)", **Tell Marcus about this**,
with everything attached.
Failure: having to remember what happened.

**J13. Nobody answers.** No reply after one working day: Marcus and Grace get one reminder email;
Dana gets one email "Nobody has answered yet. You could text Marcus." Nothing more.
Failure: a report sitting unseen; repeated nagging.

**J14. Marcus looks into it and passes it on. [browser test]** The report shows what Dana was
doing, the steps as a visual timeline ("Opened *Retreat* → Editor → pressed **Add photo** → upload
failed after 2 seconds"), and the findings. **Run the check again**: GitHub ✗, "Sam needs to fix
this". He taps **Pass to Sam**; Sam gets an email; Dana sees "Marcus passed this to Sam."
Failure: Marcus has to ask Dana what she did; the report dead-ends with Marcus.

**J15. Already reported.** Grace hits the same publishing failure ten minutes later. The check says
"Marcus already knows about this (reported 8:10pm)." **Add me to it**.
Failure: five reports of one problem.

**J16. Helen emails the office. [browser test]** She emails about the memorial page. She gets one
email back: "Your request reached the church office. Marcus has it." Marcus files it, discusses it
with Sam in notes Helen never sees, then replies "The memorial page is updated and live." with
**Also email this to Helen** on. Helen gets it at her own address.
Failure: Helen never hears back; staff notes emailed to her; a one-word "Done".

## When most things are broken

**J17. Sam checks Halley.** **Admin → Check Halley**: GitHub ✗ "Halley's GitHub access was refused,
so publishing doesn't work. Replace the GitHub token in the `.env` file and restart Halley." The
version, the last successful publish (yesterday), recent failures.
Failure: a red ✗ with no next step; "never" after a restart.

**J18. Halley isn't answering at all.** Sam opens Halley; the server is down. The Service Worker's
**Halley isn't answering at all** page: is the NAS on, how to restart Halley, where the logs are.
Failure: nothing to go on.

## To the developer

**J19. Sending it on.** The owner opens a report it can't fix from the church side. **Copy for the
developer** gives a short text; **Download the details** a readable file; **Open a GitHub issue**
(last) says it will be public, searches for the code, and opens the form filled in, for the owner
to submit.
Failure: anything personal or about the church's setup in it; an issue created without a person.

**J20. The replay.** The steps timeline on the report and in `steps.txt` lets the developer follow
what happened screen by screen.
Failure: having to ask "what did you do?".

## Trust

**J21. What leaves.** A test seeds names, emails, titles, page text, a note, an emailed request with
private details, and the church's setup (domain, website repository, email server, AI address,
key-shaped text) so they reach the logs too, then runs J1, J9 and J16. None of them appears in
**Copy details**, the text message, **Copy a message for Sam**, the failure records' server details,
**Copy for the developer**, the downloaded file or the issue text.
Failure: any hit.
