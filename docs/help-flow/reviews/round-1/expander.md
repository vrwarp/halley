# Concept review: The Expander, ideation lead

My lens: what would make this ten times better, what people would tell their friends about, and where an idea was turned into an option and then left there.

## 1. Scores

| # | Score | One line |
|---|---|---|
| R1 | 4 | The capture is excellent. Giving feedback is still only easy inside the app; for people who text or phone Joy it is weak. |
| R2 | 4 | Opening, folding and the parcel tracker are strong. Who moves a case to "Understood", and what happens on "won't fix" or a duplicate, is not defined. |
| R3 | 4 | The brief has the right shape. Nothing checks the brief before it goes out, and the agent drops out after sending. |
| R4 | 4 | Goal first, the goal card and memory are good. Walking alongside only starts once someone asks for help or struggles. |
| R5 | 4 | Workarounds, repairs and the ghost hand are good. Crafting feedback for someone else (Joy filing for Ruth) is missing. |
| R6 | 4 | The lenses go well beyond the website. Past fixes, help documents and known problems are not yet things the agent can use. |
| R7 | 4 | Guided cards and "the lights" are distinctive. The voice, the name and the look are all still open, and a free-text box could slide back into a chatbot. |
| R8 | 4 | The layers are well thought out. There are gaps: a new device that never cached the help bundle, private browsing with no device storage, and a printed card nobody printed. |
| R9 | 4 | Very strong, with a few gaps: browser console and Service Worker logs, the email intake path missing from the trace, device and server clocks that disagree, and no live view while "try it while I watch" runs. |
| R10 | 4 | Every option is kept, but medium fidelity is "the owner chooses" with no slice committed. The replay is never used to confirm a fix. |
| R11 | 4 | The export gate is right. The reproduction script, the JSON bundle and the suggested-reply text are not explicitly routed through it. |

## 2. What would raise each score to 5

**R1**
- **Joy files on someone's behalf.** On her board: "New case for… Ruth, iPad, this morning." The agent asks her the guided questions ("What was she trying to do?") and attaches Ruth's recorder trail the next time Ruth's device is online.
- **Text to Halley.** Today, an email to a help address becomes a case. Extend that to a text message to a help number if the church has one (owner question). Either way, the reply carries the case code.
- **One-tap "Same as before"** for repeat reporters. It pre-fills from their last case.

**R2**
- **Define every tracker step and its trigger:**
  - Understood: the agent has a hypothesis at "likely" confidence, or the developer adds a `help:triaged` label.
  - Being worked on: a linked branch or pull request.
  - Fixed: the issue closes and the fingerprint stays quiet.
- **Map each developer outcome to a plain message.** Won't fix becomes "Here's an easier way" with the workaround pinned. A duplicate merged by hand moves both cases to the surviving issue.
- **"Still happening?" tap.** One question to the reporter a week later if the issue is still open: their answer is added to the issue and the issue is bumped.

**R3**
- **Brief self-check before sending.** The agent grades its own brief against a fixed checklist: goal, expected result, steps, at least one request id, a hypothesis with evidence, what was already tried. It fills any gap (asking at most one more question) before the issue opens. The completeness meter becomes the gate, not only a display.
- **The agent stays on the issue.** When new +1 evidence arrives, it rewrites the hypothesis and comments "Confidence raised: likely → near certain, 3 new traces share runner exit 137".
- **"What would prove it"**: the brief names the one log line or test that would confirm or rule out the hypothesis.

**R4**
- **Walking alongside before trouble.** A "Show me how" entry from the lifebuoy for M1: the person states a goal ("add an event") and the agent walks them through it with the ghost hand, with no report unless something goes wrong. This also feeds "this was hard to find" notes.
- **Hand-off across people.** Ruth gets stuck, taps "Ask Joy". Joy opens the same goal card on her desktop and sees what Ruth saw, including Ruth's replay with her words, which is fine inside the church.

**R5**
- **Crafting for a proxy reporter** (as in R1).
- **"Say it in your own words" voice note.** Turned into the structured brief, with Ruth's original kept inside the church.
- **A "thank-you trail".** "Your report helped fix this for 6 people." This is the moment people tell friends about, and it makes them report again.

**R6**
- **A known-problems shelf, checked first.** "This is a known problem (#142). Here's the workaround. I've added you, you're the 5th." That beats a fresh report every time.
- **The agent can read:**
  - the help documents, and flags gaps it hits;
  - past closed help issues and their fixes, for "this looks like #98, fixed in March; this is new";
  - Joy's notes on a case.
- All of it is read-only, and all of it is support, never building.

**R7**
- **Commit to a signature.** The lights chain becomes the visual identity of Help. Add a physical-feeling **case folder** that visibly fills as evidence arrives (trail, lights, replay, brief), plus a small paper-style ticket stub with the reference code.
- **Typing is a side door, not the main door.** Any typed answer is turned straight back into a card ("So: the photo didn't upload. Right?"), so the flow never becomes a conversation thread.

**R8**
- **A help page served by the tiny help receiver at a plain, memorable address,** so a device that never cached anything can still report.
- **Memory-only recorder fallback** when device storage is unavailable, and a visible "I can't keep notes on this device" line instead of silent loss.
- **The office card is generated from Halley** (admin prints it in one tap, with Joy's number and the QR) and re-offered when the details change.

**R9**
- Add browser console errors and Service Worker events to the allowlisted telemetry.
- Add the email intake path to the stitched trace.
- Align device and server clocks by request id, not timestamps.
- **Live tail during "try it while I watch".** The developer, if online, can watch the case's request id appear across logs in real time ("they're doing it now").

**R10**
- **Commit the sequence.** Low fidelity (step strip and storyboard) ships in the first replay slice, one medium-fidelity option ships in the next, and the other follows. That is sequencing, not cutting.
- **The replay confirms the fix.** After a fix, the reproduction script is rerun and the issue gets "Replay now passes ✓" before people are told it's fixed.

**R11**
- **State that every outbound artefact passes the one gate:** issue body, comments, labels, the JSON bundle, the Playwright reproduction (typed text replaced by placeholders), the masked replay and +1 comments.
- **Add a seeded test** that types a church member's name into a form and checks it does not appear in the reproduction script.

## 3. Ideas the synthesis weakened

- **Struggle detection.** "Only file a quiet note" is offered as an equal option. That would weaken R4 (walking alongside), so I'd keep the gentle pulse as the default and the quiet note as an addition.
- **"Something's not right" as the label.** It is now one of three options. I still think it beats "Help" because it invites reports without people blaming themselves.
- **Reproduction in a throwaway draft.** It is reduced to an owner question, and its safety part is parked. The idea is central to "the best request" and should stay prominent.
- **Medium-fidelity replay.** "The owner chooses" risks it never being built (see R10).
- **The thank-you and credit moment.** It is only a line in the closing message. It deserves to be a designed moment.

## 4. Walking M1 to M8

- **M1 Stuck:** fails me when nothing has broken and I haven't struggled visibly yet. There is no "show me how" entry (R4 above).
- **M2 Broken:** strong. The gap is the moment after "Try again" works: does the case still go to the developer? It should, quietly ("It worked the second time. I've told the developer anyway").
- **M3 Most things broken:** fails on a device that never loaded Halley before, or one in private browsing (R8 above). The outage-folding message is great.
- **M4 Walking alongside:** no hand-off to Joy mid-goal, and no walking through goals before anything goes wrong.
- **M5 Giving feedback:** Joy can't craft a report for someone else.
- **M6 Gathering instrumentation:** console and Service Worker logs and clock alignment are missing; the gate's coverage of the bundle and the reproduction script is not stated.
- **M7 The developer:** the tracker triggers, won't-fix and duplicate paths are undefined, and fixes are not confirmed by replay.
- **M8 Getting an answer:** good. Add the known-problems shelf so the answer can arrive before a report is even needed, plus the "still happening?" check.

## 5. Recommendations on the owner questions

1. **Name and voice:** "Halley Help", with "Something's not right" on the lifebuoy. Give it its own calm look built around the lights and the case folder. Inside the church, name the developer by first name; it's trusted and human.
2. **Proactivity:** offer gently by default (the pulse, never a pop-up). Nudge about a half-finished draft once, at the next visit.
3. **Repairs:** allow all the listed repairs. Each is recorded under "Already tried". Each one that was needed folds into an issue by fingerprint, because a needed repair means a fault.
4. **Reproduction:** yes, with its own small allowance.
5. **Replay:**
   - Build both medium-fidelity options: A (masked page recording) first, because it captures any screen; B (rebuilt from state) for the key screens.
   - Keep the full replay in Halley. The issue carries the step strip plus the masked replay, through the gate.
   - Fixed labels from code: yes.
   - Unmasked viewing: the person, Joy and admins.
6. **Recorder scope:** always on, kept on the device only.
7. **GitHub:** use the same repository as the code, so the coding agent has context. One issue per fingerprint, with +1 comments.
8. **When fully down:** yes, the phone may go around the server, but only with a pre-filled message built from the same allowlist on the device. Joy's number goes on the card.
9. **Notifications:** in Halley, plus email for people who emailed in or chose it. Joy gets a daily digest plus copies for people she has said she looks after.
10. **Storage:** suggested starting point: cases 90 days, replays 30, logs 14, with a disk cap the owner sets. Shown on the developer's board.
11. **Extras:** yes to all four: the tiny help receiver, the practice switch, the weekly summary for Joy, and usability issues for stuck moments (folded by fingerprint).
12. **"Fixed" message:** the agent drafts it from the fix; the developer approves with one tap.

## 6. Possible cuts, as questions for the owner (nothing removed)

- **"Do it for me" and the ghost hand vs. "never edits the website".** Should Help be allowed to press buttons that change site content on the person's behalf, or only point at them? I'm asking because R6 says it doesn't build the website, and the concept currently does both.
- **The outside watchdog.** Is a watchdog that opens issues with nobody reporting part of the help flow, or the parked uptime-monitoring topic? I'd keep it only as "help attaches the outage to reports"; the owner decides.

## Parked

- Rerunning a reproduction in an isolated draft (preview isolation).
- Uptime alerting outside a help request.
