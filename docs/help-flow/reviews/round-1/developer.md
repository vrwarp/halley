# Concept review by the developer (owner persona)

I checked the concept against the code as it is today (worktree `agent-acbba15b59b4137c7`). Several pieces already exist and should be built on, not rebuilt:
- **Request ids.** `packages/control-plane/src/request-context.ts` already adds an X-Request-Id and a run id to every log line and passes them on to the supervisor and runner.
- **A small log buffer.** `log.ts` keeps the most recent log lines in memory (`recentLogLines()`) and already strips secrets (`redactSecrets`).
- **A GitHub App client.** `github/client.ts` has retry and back-off.
- **A report flow.** `packages/web/src/improvements/` has ReportDialog, a "Report this" button on failed screens, screen capture, My reports and an admin Reports page. It is documented in `docs/help/improving-halley.md`.

So "one id from tap to log line" is mostly a matter of adding the browser end. Halley Help should grow out of the existing report flow, not sit beside it as a second one.

## 1. Scores (from where I sit, debugging in the evening)

| Req | Score | One line |
|---|---|---|
| R1 Enough information gathered | 4 | The flight recorder, the case starting at the failure, and the incident snapshot cover it. Nothing yet defines what "enough" means for me. |
| R2 Issue opened and tracked | 4 | Folding, the outbox, two-way tracking and closing the loop are all there. It doesn't say which repository, or how my own commits and pull requests move the tracker. |
| R3 Best request to the developer | 4 | The brief layout is the right one. It lacks a quality bar and a way for me to say "this brief was bad". |
| R4 Walks alongside | 5 | Goal first, the goal card, "What I know so far", and "try it while I watch". |
| R5 Crafts feedback, helps along | 5 | Three versions of one case file, workarounds first, safe repairs, the ghost hand. |
| R6 Tech support on top of everything, not building | 4 | The support lenses are right. Each lens isn't yet tied to a real source on the server, and "never edits the website" needs to be enforced in code, not only stated. |
| R7 Distinctive, guided, gathers everything | 5 | Cards in a fixed rhythm, the lights, the completeness meter. |
| R8 Built for most things broken | 3 | The layers are well thought out. The evidence still mostly lives in memory and in the main process, and nothing proves the layers actually work. |
| R9 Logs and telemetry | 4 | The stitched trace is right. It needs log files on disk, a fixed allowlisted record format, and the browser end of the request id. |
| R10 Replay | 4 | Low fidelity is clear. Medium fidelity lists two options but doesn't pick one, and doesn't connect the replay to reproduction tightly enough. |
| R11 Proportionate security | 4 | The single export gate is right. The gate also needs to cover the agent's own summary and the folded +1 comments, and it needs a dry-run mode I can watch. |

## 2. What would raise each score to 5

**R1**
- Define "enough" as a fixed minimum for each type of case, checked by code:
  - **Broken:** route template, request ids, server lines, build version, the step where it failed.
  - **Stuck:** the confirmed goal, the step strip, the screen state.
  - **Most things broken:** device facts, the time it went dark, the last good request.
- The completeness meter should show exactly this list. If an item can't be filled, the issue should say why (for example "server was down, no server lines").

**R2**
- Choose a repository (see Q7).
- The tracker should follow GitHub events I already cause:
  - a pull request that says `Fixes #142` moves the case to "Being worked on";
  - merging it moves the case to "Fixed (waiting for the update)";
  - the running build's commit containing the fix moves it to "Fixed, try again".

  Then "fixed" is true on *this* install, not just on main. That needs only a check of the build's commit; it doesn't touch the release process.
- The issue title should follow a fixed pattern I can search: `[help][broken][preview] Preview never loads after renaming a page (x4)`.
- On the existing Reports admin page, show the case's issue number, and offer "open issue now" for cases that held back.

**R3**
- Give every issue a top line I can triage from my phone: "**Likely cause (possible):** runner killed for memory during build; **Evidence:** exit 137 at 10:04:12, request abc123; **Reproduced:** no".
- Add a 👍/👎 "Was this brief useful?" label that I set on GitHub. The agent should keep those as examples of good and bad briefs inside Halley, so briefs improve over time.
- The agent should read the matching `docs/help/` topic and say in the brief when the app behaved as documented ("Behaves as documented; the person expected X"). That splits "bug" from "confusing" automatically.

**R6**
- Make each support lens a named, read-only server endpoint with a real source behind it:
  - health → `routes/health.ts`;
  - control-plane lines → the log buffer;
  - runner and supervisor state and logs → the existing supervisor calls;
  - GitHub reachability → the client's own last-error state;
  - AI allowance → the existing allowance.
- The help agent should get a tool list that contains *only* support actions. Leaving out the editing tools makes "not the editor" a fact of the code, not a promise.

**R8**
- Add a crash-safe local evidence store: rolling log files for the control plane, supervisor and runner, plus crash notes and a "last-gasp" handler. The memory buffer dies with the process, and that is exactly the case I care about most.
- The help intake should write each case to a file before the database.
- Run the practice switch in an automated end-to-end test for each broken state, checking that a report survives and comes out the other side. Kill the runner, block the AI, make GitHub unreachable, take the server down with the phone offline, then bring it back and check the waiting tray empties.
- These tests are how I'll believe the layers work.

**R9**
- Have the web app create the request id and send it on every fetch and live message. The control plane already honours a well-formed incoming id, so the browser half is small.
- Write down one allowlisted event format shared by browser and server, kept in `packages/shared`, so the gate and the replay read the same records.
- Attach the existing assistant debug trace by run id.

**R10**
- Pick a medium-fidelity option now (see Q5) so it gets built rather than debated.
- Make the replay and the reproduction the same file: the replay record converts directly into a Playwright script. There is already a `repro/` folder and a `tests/` setup, so `pnpm repro --case N` should live there.

**R11**
- Every text that goes outward goes through the gate: issue body, title, +1 comments, the agent's summary, `/ask` answers, "fixed" messages.
- Add a test that plants known names and emails from the real people list and fails if any appear.
- Before automation goes on, give me a **dry-run mode**: issues are composed and shown to me inside Halley but not sent. I'll switch to live once I trust them.

## 3. Ideas the synthesis lost or weakened

- **"Since last good"** (when this action last worked for anyone) is listed under the snapshot but isn't in the brief layout. It's one of the most useful lines for me; put it in the brief.
- **The developer's view inside Halley.** "Full story in Halley: case H-142" is mentioned but the page isn't described. I want one admin case page: unmasked replay, full words, the trace, the chat with the person, `/ask`, and a "copy everything for my coding agent" button. The existing ReportPage and admin Reports page should become this page, not a second admin area.
- **A per-case debug switch.** "Try it while I watch" covers the person's side. I'd also like to turn on high-detail capture for one person or one draft from my end, for a day, without asking them to do anything.
- **Merging with the existing report flow** isn't mentioned at all. Today's "Report a problem" dialog and "Report this" button should *become* the lifebuoy and the error card. Two report systems would confuse Joy and me.

## 4. Walking the moments

- **M1 Stuck.** This works for Ruth. My worry is a flood of "stuck" issues. Stuck cases with nothing broken should only become an issue when the same fingerprint recurs or someone confirms an idea (see Q11). Otherwise they go to a "hard to find" list for me and a gap note against the `docs/help/` topic.
- **M2 Broken.** It works if the browser sends the request id. Today it fails me when the runner dies, because its last lines are gone. Crash notes and rolling files fix that.
- **M3 Most things broken.** This is where I'm most exposed. If the control plane is down, the server snapshot and server lines are lost unless they're on disk. If the NAS is down, I only learn about it from Joy. The phone's waiting tray plus a pre-filled email or GitHub link (Q8) is the minimum that still reaches me.
- **M4 Walking alongside.** This is good. The "known goals" list (post announcement, change photo, add event…) should come from `docs/help/` topics, so goals and documentation don't drift apart.
- **M5 Giving feedback.** This is good. I want to see the person's confirmation ("Is that right? Send it") recorded in the brief as "confirmed by reporter" or "agent-written, not confirmed".
- **M6 Gathering instrumentation.** The record format and the size budget need to be defined (above). There must also be a firm limit on disk use for the recorder and case files (Q10).
- **M7 The developer.** It's missing the dry run, the "useful brief" feedback, the commit-aware "fixed on this install" step, and the single admin case page.
- **M8 Getting an answer.** This is good. The "fixed" message should only go out once the running build contains the fix. Otherwise Ruth taps "Try again" and it fails again, which is the worst outcome.

## 5. My answers to the owner questions

1. **Name:** "Help" on the button, "Halley Help" as the name. Say "the developer" in messages, not my name.
2. **Proactivity:** gently pulse the lifebuoy, never a pop-up. Always note struggle quietly. No nudges on half-finished drafts at first.
3. **Actions:** allow all the listed repairs (restart preview or workspace, retry save, resend email, retry GitHub, clear app cache). Each one is recorded under "Already tried". A repair that works still opens an issue if it was a real failure, and only adds a +1 comment if the fingerprint already exists.
4. **Reproduction:** yes, in a throwaway draft with its own small support allowance, and the draft is deleted when finished.
5. **Replay:**
   - **Option B (rebuild from state)** first. It uses our own component state and is safe by design, because there is no text to mask.
   - **Option A (masked DOM)** second, for the screens B can't cover.
   - The full replay stays in Halley, and the issue gets a masked low-fidelity step strip plus an admin-only link.
   - Halley's own fixed labels may appear.
   - Unmasked replays: the person, Joy and admins.
6. **Recorder:** always on for everyone, kept on the device, nothing sent unless Help is used or a case is frozen at a failure.
7. **GitHub:**
   - The same repository as the code. Coding agents and `Fixes #N` work best there.
   - One issue per fingerprint, with +1 comments.
   - The outside watchdog may open one issue per outage, labelled as such.
8. **Fully down:** yes, the phone may go around the server with a pre-filled email to me or Joy, carrying a QR digest or a short code (non-personal). The offline page and office card show Joy's number.
9. **Notifications:** in Halley plus email for people who emailed in or chose email. Joy gets a copy for people she flags, and a daily summary, not every report.
10. **Storage:** cases and replays kept 90 days, server logs 14 days, a 2 GB limit on the NAS, oldest removed first. Cases with an open issue are kept until it closes.
11. **Extras:** yes to the separate tiny help receiver, the practice switch (and its tests), and the weekly summary for Joy. Stuck moments become issues only when repeated, as above.
12. **"Fixed" message:** the agent drafts it from the fix, and I approve it with one tap on the issue (a `/fixed-message ok` comment) or in Halley.

## 6. Questions for the owner (instead of cuts)

I'm not asking for anything to be cut. Three timing questions:
- **Watchdog outside the control plane.** Does it belong to the help flow, or is it uptime monitoring, which is parked? My view: keep it only as "file a help case when the control plane is unreachable for N minutes", never as alerting.
- **Struggle detection, "same question asked three times".** Should it look at what people type in chat, inside the church only? I think yes, but it must never be part of an issue.
- **Option A masked DOM replay.** Should it wait until B is in use, given that the site preview area is an iframe that A can't record anyway?

## Parked
- Making sure the "fixed" message only goes out once the running build contains the fix touches the update process. Only the read of the running build's commit belongs to this work.
