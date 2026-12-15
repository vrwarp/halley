# Halley support: critical user journeys

Companion to `docs/support-plan.md`. Each journey names the person, the situation, what they do,
what Halley support should do, and what would count as failure. These replace the 18 journeys of
the self-improvement plan for the pivot described there.

Revision 2: support is a guided check, not a chatbot (see the plan). J1 to J20 were reviewed in
that form's first draft; their wording below is updated to the guided check, and J21 to J25 were
added for broken states, telemetry and replay. Every journey is also a browser test with the
failure injected.

People (the same personas as the self-improvement review):

- **Dana**, volunteer contributor, phone only, ten-minute gaps, cannot publish, texts Marcus.
- **Marcus**, part-time office administrator, editor, publishes on Fridays, the de facto helpdesk.
- **Pastor Helen**, never signs in, emails the church mailbox.
- **Sam**, volunteer tech admin, runs the server (Docker on a Synology NAS), two hours a week.
- **The maintainer**, sole developer of Halley, evenings and weekends, AI-assisted.
- **Priya**, office manager at another church running its own Halley.

## A. Getting help in the moment

**J1. Dana: the photo upload that never finishes.** Thursday 9:40pm, phone, upload spinner on the
retreat page, tried twice. The upload error itself carries **Get help with this**; she taps it
(or doesn't, and texts Marcus). The check runs without asking her anything: the upload request
failed with a server error. First two lines: "This is not something you did." / "Your changes to
*Retreat* are saved." It offers **Try again**, says she can still send the page for review without
the photo, and if it fails again, **Tell my editor** sends Marcus the report with the evidence.
Failure: questions before answers; "try again later" with no reason; she still has to text
Marcus.

**J2. Dana: "how do I copy last year's retreat page?"** Not a bug. Today the draft's assistant
answers how-to questions from the help documents; the check's "something else" path points her
there, or to **Make a copy…** on the draft's card. Nothing is filed. Failure: a report for
something that exists; an invented button.

**J3. Marcus: Friday publish stopped at the site checks.** 11:50am, the bulletin must be live by
noon. The publish screen itself says which page links where, with **Open the page with the broken
link** and, after his fix, **Try publishing again**. He never opens support. Failure: the cause
only appears in support; any step he did not press.

**J4. Marcus: "Dana says she can't open her draft."** Dana's report (or Marcus running the check on
her draft) shows what an editor may see: the draft's state, that its workspace failed to start
twice, the workspace error code. Not her chat, not checkpoint messages. Failure: it refuses
because it is "not his draft", or it shows content.

**J5. Dana: "why can't I edit this?"** A teammate's draft opened from a link (read-only).
Support explains and offers **Make a copy…**. Failure: a bug report.

**J6. Dana: the request is about the website, not Halley.** "The youth page shows last year's
dates." Support hands it to the draft's assistant (or tells her to ask it), and does not try to
edit the site itself. Failure: it edits content, or files an issue against Halley.

## B. When support cannot fix it

**J7. Dana: the report sends itself.** After **Tell my editor**, she sees a short plain list of
what goes with it ("what you were doing, the check results, a replay of the last few minutes of
Halley's screens with all text hidden") and one optional one-tap question (other photos too?
Yes / No / Didn't try). Sending never waits for the answer. She sees it in **My reports**.
Failure: she has to write anything; technical text; no idea what happens next.

**J8. The admin decides whether it leaves the church.** Marcus gets Dana's report by email and
handles it (**Reply to them**, **Mark solved**). Only an admin can **Prepare a GitHub issue**: the
exact text with names, slugs and the church's name flagged, plus the support bundle's contents in
the viewer, with parts removable. Failure: anything leaves without an admin reading the exact
text; review takes longer than handling it; editors can publish to a public repository.

**J9. The same bug from three people.** The reports share a signature (method, route template,
status, error code) and version; the admin is shown "matches issue #12 (2 reports)" and may add
this one, reviewed like a new issue. Reporters see only their own report and the issue's state.
Failure: three issues; a wrong match by wording; reporters seeing each other's evidence.

**J10. The maintainer receives the issue.** On his phone: the template with signature, version,
observed facts captured by code, steps from the evidence, and an optional AI summary labelled as
such. At his desk: the support bundle (J24). Failure: vague, long, invented details, speculation
presented as fact, personal names, an AI "done when".

**J11. The issue is closed.** Dana's report shows the issue's state and the maintainer's reason in
plain words. "Fixed on your church's Halley" only once Halley can check the deployed version (a
later phase). Failure: "fixed" while the bug is still there for her; silence.

**J12. The maintainer has a question.** He asks on the issue; GitHub comments are not relayed to
members. The admin who opened it gets GitHub's notification and asks Dana through **Reply to
them** if needed. Failure: strangers' comments reaching volunteers; Dana getting GitHub email.

## C. Admin and server

**J13. Sam: "something is wrong but I don't know what."** He opens **Admin → Status** (no AI): each
part with ✓/✗, the configuration problems Halley knows of with where to fix them ("the AI service
rejected the key in `ANTHROPIC_API_KEY`; change it in `.env` and restart"), and the last error log
lines with time and component. Failure: it needs the model to work; no evidence; keys shown.

**J14. Sam updates Halley.** Support knows the running version and whether a newer one fixes an
open report, and says so. Failure: none of this is visible; he updates blindly.

**J15. Priya: another church, small team.** Reports reach her by email inside her Halley; GitHub is
off unless she sets it up, then a private repository she owns by default, with forwarding to the
maintainer's repository per issue. Failure: issues land in the maintainer's repository by
default; her church's names in a public issue; the feature assumes she has a "Marcus".

## D. Trust, privacy and cost

**J16. What Dana's report carries.** Before sending she reads, in one line, that a replay of the
last few minutes of Halley's screens is included with all text hidden, and can switch it off.
The site preview is never in it. Failure: text she typed, names or page content appear anywhere
in the replay, the storyboard or the issue.

**J17. Pastor Helen's emailed request.** She never signs in. Marcus files a report for her (on
behalf of); support's questions go to Marcus, not to Helen, unless Marcus forwards them. Failure:
Helen gets emails from a robot; the request is lost because nobody asked her.

**J18. The check finds nothing.** "Nothing wrong found" is said honestly, with **Tell my editor**
right there. Failure: a false "fixed"; an action the person did not press.

**J19. Cost.** A busy week: twenty checks and five reports cost nothing to run (no model). Failure:
any running cost the board was not told about.

**J20. The maintainer's week.** Ten issues arrive. He can tell at a glance which are real bugs,
which are "confusing" (works as designed, but people get lost), which are feature ideas, and how
many people each affects. Failure: noise that costs him more evenings than it saves; he turns it
off.

## E. When things are broken, and the developer's side

**J21. The server is down.** Dana opens Halley; the app will not load. `/support` opens from the
browser's cache: "Halley's server is not answering. It is not you. Your saved work is on the
server and will be there when it is back." **Copy a message for your admin** puts a plain text with
the check results and versions on her clipboard. Failure: a blank page; a spinner; "contact
support" with no way to.

**J22. Signed out and cannot sign in.** `/support` without a session tells apart "Google answered,
Halley refused: your address is not on the list" from "Halley's sign-in is not answering", and
says who can add her. Failure: a loop back to the sign-in page.

**J23. The AI is down.** The chat model's key is rejected. The draft's assistant cannot answer, but
the check works fully, says "the AI service is not answering Halley; your editing still works for
text you change yourself", and Admin → Status names the setting. Failure: support itself broken.

**J24. The developer opens the bundle.** The maintainer downloads the encrypted support bundle
linked from the issue and runs `halley support open`. He sees the storyboard, the telemetry
(request timings, WebSocket drops, workspace start time), the scrubbed log lines by request id,
and the masked replay, and can see that the upload spinner ran for 40 s before a 500 from the
assets route. Failure: he still has to ask "what did you do?"; anything in the bundle identifies
a person.

**J25. A crash in the app.** The editor screen crashes with an error in Halley's code. The crash
screen offers **Get help with this**; the report carries the error's code, file and function and
the last steps leading to it. Failure: a white screen; the evidence lost with the crash.

