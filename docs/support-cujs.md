# Halley support: critical user journeys

Companion to `docs/support-plan.md`. Each journey names the person, the situation, what they do,
what Halley support should do, and what would count as failure. These replace the 18 journeys of
the self-improvement plan for the pivot described there.

People (the same personas as the self-improvement review):

- **Dana**, volunteer contributor, phone only, ten-minute gaps, cannot publish, texts Marcus.
- **Marcus**, part-time office administrator, editor, publishes on Fridays, the de facto helpdesk.
- **Pastor Helen**, never signs in, emails the church mailbox.
- **Sam**, volunteer tech admin, runs the server (Docker on a Synology NAS), two hours a week.
- **The maintainer**, sole developer of Halley, evenings and weekends, AI-assisted.
- **Priya**, office manager at another church running its own Halley.

## A. Getting help in the moment

**J1. Dana: the photo upload that never finishes.** Thursday 9:40pm, phone, upload spinner on the
retreat page, tried twice. She opens **Help me with Halley** (or doesn't, and texts Marcus).
Support should look at her draft before asking anything: the upload request failed with a
server error. It tells her it is not her fault, offers to try again, and if that fails it writes
it up for her and tells her what to do meanwhile (send the photo to Marcus). Failure: it asks her
five questions, or it says "try again later" with no reason.

**J2. Dana: "how do I copy last year's retreat page?"** Not a bug. Support explains the way that
exists (**Make a copy…** on the draft's card) step by step on a phone. Nothing is filed. If no way
exists, it says so honestly and offers to pass the idea on. Failure: it files a feature request
for something that already exists, or invents a button.

**J3. Marcus: Friday publish stopped at the site checks.** 11:50am, the bulletin must be live by
noon. He asks support. It reads the publish run, names the broken link and the page, offers to
open the draft there, and after his fix offers **Try publishing again**. Failure: a long chat
while the clock runs; any action without his yes.

**J4. Marcus: "Dana says she can't open her draft."** Marcus asks about someone else's draft.
Support shows him what an editor may see (the draft is asleep and failed to start twice), offers
**Try again** for him as an editor, and does not show Dana's chat. Failure: it refuses because
it is "not his draft", or it shows him more than the app would.

**J5. Dana: "why can't I edit this?"** A teammate's draft opened from a link (read-only).
Support explains and offers **Make a copy…**. Failure: a bug report.

**J6. Dana: the request is about the website, not Halley.** "The youth page shows last year's
dates." Support hands it to the draft's assistant (or tells her to ask it), and does not try to
edit the site itself. Failure: it edits content, or files an issue against Halley.

## B. When support cannot fix it

**J7. Dana: a real bug, written up.** The upload fails again with the same server error. Support
shows her a short plain summary of what it will send ("Photo uploads on the retreat page fail
with a server error on your phone"), asks one question it needs (does it happen with other
photos?), and asks before sending. Dana sees it in **My reports**. Failure: she has to write a
bug report; she is shown technical text she does not understand; nothing tells her what happens
next.

**J8. Marcus reviews the write-up before it becomes a GitHub issue.** Under Improvements →
Reports, he sees the proposed issue: goal, steps, expected vs actual, evidence, labels. He edits
a sentence and presses **Open issue**, or declines with a note to Dana. Failure: he cannot tell
whether it contains private details; reviewing takes longer than handling it himself; issues pile
up unreviewed.

**J9. The same bug from three people.** Support finds the open issue and adds the new reports to
it ("3 people hit this") instead of opening new ones. Each reporter is linked to the issue.
Failure: three issues; or a wrong match that buries a different bug.

**J10. The maintainer receives the issue.** He reads it on his phone in the evening: is it
actionable without asking anyone? Steps, the failed request with its status and error, the
version, the device, a screenshot, "done when". Failure: vague, long, invented details,
speculation presented as fact, personal names.

**J11. The fix ships, Dana hears about it.** The maintainer closes the issue as completed; Sam
updates the server the following week. Dana is told, in plain words, when the fix is actually on
her church's Halley, not merely when the issue was closed. If closed as not planned, she gets
the reason. Failure: "fixed" while the bug is still there for her; silence.

**J12. The maintainer asks a question on the issue.** "Does it happen with JPEG or only HEIC?"
The question reaches Dana in the report conversation (and by email) in plain words, and her
answer goes back to the issue. Failure: the question dies on GitHub; Dana gets a GitHub email
she does not understand.

## C. Admin and server

**J13. Sam: "something is wrong but I don't know what."** Reports stopped being handled, or
drafts start slowly. Sam asks support as an admin. It reads the health check, the configuration
problems Halley knows of and the recent logs, and says what is wrong and where to fix it (for
example: "the chat model's key was rejected; change `ANTHROPIC_API_KEY` in `.env` and restart"),
without showing keys. Failure: it guesses; it tells him to run commands he does not understand;
it claims it can change `.env`.

**J14. Sam updates Halley.** Support knows the running version and whether a newer one fixes an
open report, and says so. Failure: none of this is visible; he updates blindly.

**J15. Priya: another church, another repository.** Her install sends issues to her own repository
(or to the maintainer's, if she chooses). Her people's details never reach the maintainer's
repository unless she reviewed and agreed. Failure: issues land in the maintainer's repository
by default; her church's names appear in a public issue.

## D. Trust, privacy and cost

**J16. Dana agrees to "follow my steps".** The bar says Halley is following; she reproduces the
problem; before sending she sees in plain words what was recorded. She presses **Stop** halfway
and nothing more is kept. Failure: she does not understand what is recorded; text she typed
appears in the issue.

**J17. Pastor Helen's emailed request.** She never signs in. Marcus files a report for her (on
behalf of); support's questions go to Marcus, not to Helen, unless Marcus forwards them. Failure:
Helen gets emails from a robot; the request is lost because nobody asked her.

**J18. Support is wrong.** It says "fixed" or "that is how it works" when it is not, or offers an
action that makes things worse. The person can say "that didn't help" and reach a human (Marcus,
then a report). Failure: a loop with the bot; a destructive action taken on a wrong diagnosis.

**J19. Cost.** A busy week: twenty conversations. The support budget is separate from people's
editing budgets and has a daily cap; when it is reached, support says so and offers to file the
problem without the conversation. Failure: Dana's editing is blocked because support used the
budget; surprise bills.

**J20. The maintainer's week.** Ten issues arrive. He can tell at a glance which are real bugs,
which are "confusing" (works as designed, but people get lost), which are feature ideas, and how
many people each affects. Failure: noise that costs him more evenings than it saves; he turns it
off.
