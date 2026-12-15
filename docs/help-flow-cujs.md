# The help flow: critical user journeys

Companion to `docs/help-flow-plan.md` (final). Each journey: who, the situation, what Halley does,
and what counts as failure. **[browser test]** marks journeys tested on the real stack with the
failure injected.

People: **Dana** (volunteer, phone, ten-minute gaps), **Marcus** (part-time office administrator,
editor), **Grace** (the other editor), **Pastor Helen** (never signs in; emails the office), **Sam**
(volunteer tech admin), **the owner** (the developer, also an admin).

## When something breaks

**J1. Dana's upload fails. [browser test]** At 9:40pm on her phone: "The photo couldn't be uploaded
because Halley's server had a problem." **Try again**. "This is not something you did." "Your
changes to *Retreat* are saved (9:38pm). You can close this." One button, **Get help**; the code
and **Copy details** are under **Details**. Her steps and the failure go to the server now.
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

**J6. The server doesn't answer. [browser test]** The NAS's reverse proxy returns 502 on a page
load. "Halley's server is not answering. It's not you, and the church website is not affected."
**Copy a message for Sam**; a folded **For Sam** part with how to restart Halley here. It reloads by
itself when Halley is back. A single slow request instead gets that action's own message.
Failure: the proxy's error page; a blank page; Halley's own error mistaken for "not answering".

**J7. Can't sign in.** "Your email isn't on Halley's list yet. Ask the person who looks after Halley
for your church to add you." or "Halley's sign-in isn't answering right now."
Failure: a loop; "you're not on the list".

**J8. The assistant's limit or key.** "You've reached today's limit for the assistant; it resets at
midnight." Or, when the key is refused: "Sam needs to fix this; it isn't you." with **Send Sam a
text** (not "Sam has been told"). **Get help** does not send her back to the assistant.
Failure: being sent to an assistant that can't answer.

## Telling someone and getting an answer

**J9. Dana tells Marcus and Grace; Marcus answers. [browser test]** **Try again** fails. **Get help**
opens straight on **Tell Marcus and Grace**, the check running behind. She adds "flyer goes out
Friday", taps **Send**: "Sent to Marcus and Grace. They'll get an email." **Send Marcus a text**
opens her share sheet. Marcus gets an email and an unread marker, taps **Seen, on it**; Grace sees
that too. Dana gets an email "Marcus replied: Seen, on it", and **My reports** shows it unread.
Failure: describing it from scratch; waiting for the check; not knowing who got it; finding out
only by opening Halley.

**J10. Email isn't set up, or fails.** Without outbound email: "Saved for Marcus and Grace. They won't
know until they open Halley." When the send fails: "…but the email couldn't be sent." Either way
**Send Marcus a text** is the main button, and Check Halley shows email ✗ for a failed send.
Failure: "Sent to Marcus" when Marcus was not told.

**J11. Saturday night.** It's Saturday: "If it's for Sunday, text Marcus too." with **Send Marcus a
text**, without her filling in anything.
Failure: she thinks Marcus knows; Sunday goes wrong.

**J12. She gave up and told him later. [browser test]** Dana swiped Halley away at 9:41pm. Next
morning she opens **Get help**: "Recently: the photo upload on *Retreat* failed (9:40pm)", **Tell
Marcus and Grace about this**, with her steps attached (they reached the server at 9:40pm).
Failure: having to remember what happened; the steps lost.

**J13. Nobody answers.** No reply or activity after one working day: Marcus and Grace get one
reminder (email and unread marker); Dana gets one email "Nobody has answered yet. You could text
Marcus." Nothing more, even if Halley restarts.
Failure: a report sitting unseen; repeated nagging.

**J14. Marcus looks into it and passes it on. [browser test]** The report shows what Dana was
doing, the steps as a visual timeline ("Opened *Retreat* → Editor → pressed **Add photo** → upload
failed after 2 seconds"), and the findings. **Run the check again**: GitHub ✗, "Sam needs to fix
this". He taps **Pass to Sam**: "Sent to Sam. He'll get an email." Dana sees "Marcus passed this to Sam."
It stays on Marcus's list as "Waiting for Sam".
Failure: Marcus has to ask Dana what she did; the report dead-ends with Marcus.

**J15. Already reported.** Grace hits the same publishing failure (GitHub refused, an install-wide
problem) ten minutes after Dana told Marcus and Grace. The check says "Dana told Marcus and Grace
about this at 8:10pm." (and "They may not know yet; text Marcus." if that report was only saved).
**This happened to me too** adds her failure to Dana's report; Marcus sees "Grace had this too
(8:20pm)".
Failure: "Marcus already knows" when he doesn't; two different upload problems merged into one.

**J16. Helen emails the office. [browser test]** Helen, a known sender, emails about the memorial
page. She gets one email back: "Your request reached the church office. Marcus has it." Marcus
files it, discusses it with Sam in notes Helen never sees, passes nothing to her, then replies "The
memorial page is updated and live." with **Also email this to Helen** on. Helen gets it at her own
address. A spam message to the same mailbox, and an out-of-office reply, get nothing back.
Failure: Helen never hears back; staff notes, "passed to Sam" or a nudge emailed to her; a one-word
"Done"; Halley replying to strangers or to automatic mail.

## When most things are broken

**J17. Sam checks Halley.** **Admin → Check Halley**: GitHub ✗ "Publishing isn't working because
Halley's GitHub access was refused. Replace the GitHub token in the `.env` file and restart Halley."
with **Copy a message** for whoever set Halley up. The version, the last successful publish
(yesterday), recent failures.
Failure: a red ✗ with no next step; "never" after a restart.

**J18. The admin is the one stuck.** Priya, the only admin, hits a publishing failure. **Get help**:
"This one is yours to fix." with **Check Halley**, the developer line and **Save this for later**.
Failure: being offered to tell herself.

## To the developer

**J19. Sending it on.** The owner opens a report it can't fix from the church side. **Copy for the
developer** gives a short text; **Download the details** a readable file. At another church, the
developer line (filled in by Halley) says who makes Halley and what to do without a GitHub account.
Failure: anything personal or about the church's setup in it.

**J20. The replay.** The steps timeline on the report and in `steps.txt` lets the developer follow
what happened screen by screen, including after the tab was closed (J12). No draft titles in
`steps.txt`.
Failure: having to ask "what did you do?".

## Trust

**J21. What leaves.** A test seeds names, emails, titles, page text, a note, an emailed request with
private details, and the church's setup (domain, website repository, email server, AI address,
key-shaped text built at runtime) so they reach the logs too, then runs J1, J9, J12 and J16. None
appears in **Copy details**, **Copy a message for Sam**, the failure records' server details, the
steps, **Copy for the developer** or the downloaded file. A control case routes one value into one
output on purpose and must be caught.
Failure: any hit; a test that cannot fail.
