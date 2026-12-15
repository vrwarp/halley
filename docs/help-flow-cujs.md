# The help flow: critical user journeys

Companion to `docs/help-flow-plan.md`. Each journey: who, the situation, what Halley does, and what
counts as failure. **[browser test]** marks journeys tested on the real stack with the failure
injected.

People: **Dana** (volunteer, phone, ten-minute gaps), **Marcus** (part-time office administrator,
editor, publishes on Fridays), **Pastor Helen** (never signs in; emails the office), **Sam**
(volunteer tech admin), **the owner** (the developer, also an admin).

## When something breaks

**J1. Dana's upload fails. [browser test]** At 9:40pm on her phone the photo upload fails. She sees
one sentence ("The photo could not be uploaded because Halley's server had a problem."), **Try
again**, "This is not something you did.", "Your changes to *Retreat* are saved (9:38pm). You can
close this.", **Get help with this** and **Copy details**.
Failure: "Something went wrong"; a guess about her work; no next step.

**J2. Too big.** The photo is over the limit. The sentence says so and offers **Make the photo
smaller** (or says how). "This is not something you did" is *not* shown.
Failure: blaming the server for a size limit.

**J3. A draft will not start. [browser test]** After 60 seconds: "This is taking longer than it
should." with **Get help**. The check says the draft's workspace did not start, says what is
saved, and offers **Try again**.
Failure: an endless spinner.

**J4. Stuck, nothing broken.** Dana cannot find how to copy last year's retreat page. **Get help →
Something else**: nothing wrong is found; it offers **Ask the draft's assistant** (filled in) and
the help topic on **Make a copy…**.
Failure: a report about something that exists.

**J5. The app crashes. [browser test]** The crash screen shows **Get help with this** and **Copy
details**; the steps from before the crash are kept.
Failure: a white screen; lost evidence.

**J6. The server does not answer. [browser test]** The page says Halley's server is not answering
and it is not her, offers **Copy a message for your admin**, and reloads by itself when Halley is
back.
Failure: a blank page or a browser error.

**J7. Cannot sign in.** The sign-in page says either "you're not on the list, ask Marcus" or
"Halley's sign-in is not answering right now".
Failure: a loop.

## Telling someone and getting an answer

**J8. Dana tells Marcus; Marcus answers. [browser test]** **Try again** fails, so she taps **Tell
Marcus**, adds "flyer goes out Friday" and Friday as **needed by**, and sends. "Sent to Marcus and
Grace." **Also send a text** opens her share sheet. Marcus opens the report, taps **Reply → On
it**. Dana sees "Marcus: On it" in **My reports** and as a notice.
Failure: she has to describe it from scratch; she cannot tell who got it; she sees whether he
opened it.

**J9. Nobody answers.** A day later with no reply, Dana gets one notice "Nobody has answered yet."
with **Also send a text**. Marcus and Grace get one reminder on Thursday. Marcus is away until
Tuesday, so Grace was the one reminded.
Failure: a report sitting unseen; repeated nagging.

**J10. Marcus looks into it. [browser test]** The report shows what Dana was doing, the code, the
checks, the steps ("opened draft A → Editor → pressed Add photo → upload failed (413) after
2.1 s") and the server's log lines for her requests. **Run the check again** shows it works now; he
replies "Done, try again".
Failure: he has to ask her what she did.

**J11. Helen emails the office.** Her request comes in by email; Marcus files it for her. When he
replies, Helen gets the answer by email.
Failure: Helen never hears back.

**J12. Reports switched off, or everyone away.** **Tell…** is replaced by "Nobody can receive this
right now." with **Also send a text**.
Failure: a report sent into nothing.

## When most things are broken

**J13. Sam checks Halley.** Several people say nothing works. **Admin → Check Halley** shows GitHub
✗ (token rejected), the last successful publish yesterday, and the recent errors with that code.
Failure: having to read server logs to find out.

## To the developer

**J14. Sending it on.** The owner, as admin, opens a report it cannot fix in the church: **Download
the details** gives a small readable file; **Open a GitHub issue** finds no existing issue with
that code and opens the form filled in.
Failure: anything personal in the file or the issue; having to ask "what did you do?".

**J15. Replay.** On the owner's development machine, the downloaded file replays on Halley's own
screens with made-up content.
Failure: anything from the church in it; the replay page in a production build.

## Trust

**J16. What leaves.** A test seeds names, emails, titles, page text and a note, runs J1 and J8, and
checks none of them appears in **Copy details**, the evidence, the downloaded file or the issue
text.
Failure: any hit.
