# The help flow: concept (phase 2 synthesis, revised after concept review round 1)

Built from all eight personas' ideas (`ideas.md`) under `CHARTER.md`. Every requirement R1 to R11
is served; where ideas compete, both are kept as **options** for the owner. Nothing that serves a
requirement was dropped. Working name: **Halley Help** (the name is a question for the owner).

## Concept review, round 1: scores

Eight reviewers scored the synthesis against the charter (1 = poorly served, 5 = fully served). Their
improvements are folded into each section below under **From the concept review (round 1)**; the full
reviews are in `reviews/round-1/`. Nothing was cut; conflicts became owner questions (§10).

| | R1 | R2 | R3 | R4 | R5 | R6 | R7 | R8 | R9 | R10 | R11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Ruth | 4 | 4 | 5 | 4 | 4 | 5 | 4 | 4 | 5 | 4 | 5 |
| Tomás | 4 | 5 | 5 | 4 | 4 | 5 | 4 | 4 | 5 | 4 | 5 |
| Joy | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 3 | 5 | 4 | 4 |
| Developer | 4 | 4 | 4 | 5 | 5 | 4 | 5 | 3 | 4 | 4 | 4 |
| Imani | 4 | 5 | 4 | 4 | 4 | 3 | 4 | 4 | 5 | 4 | 5 |
| Ken | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 3 | 3 | 4 | 4 |
| Blackout | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 3 | 3 | 4 | 5 |
| Expander | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |

The weakest were **R8** (most things broken: four 3s), **R9** (logs and telemetry: two 3s, because
server logs live only in memory today and the browser half of the request ID doesn't exist), and **R6**
(one 3, because "Do it for me" contradicts "never edits the website"). §4, §7, and owner question 13
answer those.

## Owner decisions (round 1)

The owner answered all twenty questions on 2026-12-15. These decisions (and the later rounds below)
override anything in §1–§9 that says otherwise; sections §1–§9 keep the original round-1 synthesis
as a historical baseline, and only some superseded passages carry inline **(owner: …)** markers.

| # | Decision |
|---|---|
| 1 | The button says **Help**; the feature is "Halley Help". Whether messages name the developer by first name or say "the developer" is an **admin setting**. |
| 2 | Pulse gently, never a pop-up; always file the quiet note; **one nudge about a half-finished draft at the next visit**. |
| 3 | All the listed repairs, with the §2 rules. **Restarts get one confirm card**; other repairs are one tap. A repair that worked is **always reported, folded quietly** into the matching issue (or opens one). |
| 4 | **Not yet**: the agent does not reproduce problems itself. Issues carry the replay-derived reproduction script (`pnpm repro --case N`) for the developer to run. |
| 5 | Step strip first, then medium fidelity **B (rebuilt from state)**, then A. The full replay stays in Halley; the issue gets the masked step strip and an admin-only link; unmasked viewing by the person, Joy, and admins; Halley's own fixed labels may show. |
| 6 | The flight recorder is **always on**, kept on the device. |
| 7 | Issues go to **vrwarp/halley**, one per fingerprint with +1 comments. |
| 8 | Yes, the phone may go around a dead server. **The contacts shown (offline page, office card, "Text …") are admin-configurable**, with no built-in default. |
| 9 | Progress and fixes are told **in Halley only** (badges and the parcel tracker); no notification emails, no daily digest. |
| 10 | (**Separate settings superseded by decision 64: one disk cap.**) Retention and the disk cap are **admin settings**, with the panel's numbers as defaults (device 10 min / 5 MB, frozen cases 7 days; logs 14 days, ~200 MB; cases 90 days or 30 days after close; replays 90 days; 2 GB cap, oldest replays first). |
| 11 | The **practice switch**, with a **Playwright end-to-end test for every broken state it can produce**. No weekly summary for Joy; stuck moments do not open usability issues (they stay as in-Halley "hard to find" notes). |
| 12 | The agent drafts the "fixed" message; **the developer approves** with one tap (in Halley or `/fixed-message ok`). |
| 13 | **Point, prepare, hand over.** Help highlights the button and prepares the step; the person presses the final button. Help never edits the site. |
| 14 | Memories about a person are **used quietly**, never said aloud. |
| 15 | **No shake-to-open.** |
| 16 | **One reference code** per problem, made on the device; the GitHub number is shown only to the developer. |
| 17 | Help **may always read what was typed to the assistant**, and has broad read access inside Halley to minimize friction, since the person asked for help. (Nothing typed leaves the church; the export gate is unchanged.) |
| 18 | **No watchdog.** Outages are known from the reports people make (and the device evidence they carry). |
| 19 | **No third container.** Intake stays in the control plane and writes case files first. |
| 20 | **Live from the start**: no dry-run mode. |
| 21 | (Build follow-up.) The layer-2 help page checks whether the phone is online with **gstatic.com** (`generate_204`); it stays fixed, with no admin setting. |
| 22 | (Build follow-up.) The GitHub issue carries the **full replay link** with Halley's own address; the gate seals the issue first and the address is added only to that link. |

## Owner decisions (round 2, after the first walkthrough review)

Answered on 2026-12-16. They override anything below, like round 1.

| # | Decision |
|---|---|
| 23 | **Approve and send waits** for "failed before ✓ · passes after ✓", with a one-tap "Can't be replayed, send anyway" that is recorded on the issue. |
| 24 | Rehearsal issues **open on GitHub** (marked [practice], `help:practice`) and **close themselves when practice is switched off**. |
| 25 | The server **keeps the web app's source maps** for itself (never served to browsers, never sent to GitHub) so frames and fingerprints use real names. |
| 26 | When the export gate distrusts one field, the issue **opens without it** and says which field was held back and why. |
| 27 | A failure the person just caused still **only pulses** (decision 2 stands): nothing opens by itself. |
| 28 | A mis-tapped report gets a **short undo** (about 10 s) before it goes out; a withdrawn report stays in Halley as a quiet note. |
| 29 | The practice switch gains an admin-only **real stop**: the control plane really stops and restarts itself after a few minutes. |
| 30 | Practice faults **write server log lines** (with a practice code) so rehearsals exercise the whole evidence chain. |
| 31 | Time-window fallback evidence may carry **full lines** from other sessions to GitHub, clearly labeled "not matched by request ID". |
| 32 | Joy (editors and admins) may **send a stuck case to the developer by hand**. |
| 33 | **Everyone on the board** sees the developer and admin sections, as now. |
| 34 | Volunteers get one sentence first; the lights chain is **behind Show me** for anyone. |
| 35 | Outside office hours **"Ask Joy now" still goes to Joy**, ~~and the person is told honestly when she'll see it~~ (**hours part superseded by decision 51**: no hours are kept or shown). |
| 36 | The person's own replay is the **storyboard with the "where Halley stopped" arrow**, the full replay one tap away. |
| 37 | "Restart my draft" is offered **only after "Restart my draft's preview" was tried** and didn't help. |
| 38 | On a phone the first card after an error is the **quick card** ("Sent" + "Here's what you can do now"), full walk on request. |
| 39 | "Try it while I watch" is **offered right away**, with "Next time" as an equal choice. |
| 40 | The progress meter becomes a **status line** ("Looking at: publishing"). |
| 41 | Signature look: the **ticket stub with the reference code**, reused on the receipt, My help, the office card, and the issue. |

## Owner decisions (round 3, after the second and third walkthrough reviews)

Answered on 2026-12-16. They override anything below, like rounds 1 and 2.

| # | Decision |
|---|---|
| 42 | A **simulated "failed before"** (`pnpm repro` without `--before-base`) counts as proof **only for failures in Halley's own code** (a stack frame or a server error line), never for "no server line / in front of Halley". **"Passes after" must always run on a build that contains the fix.** |
| 43 | Failures **in front of Halley** (a proxy 502, a server that was down) get a **separate message with no replay check**: "Halley is answering again; please try once more". It is not the "fixed" message. |
| 44 | **One code per failure:** the error card's code becomes the case's code. |
| 45 | When Joy sends a stuck case by hand she **may type a short reason**; it goes to GitHub **through the export gate**, like the person's steps, and is held back if the gate distrusts it. |
| 46 | When a rehearsal ends, **practice cases disappear** from people's My help and from Joy's board. The rehearsal's GitHub issues still close with a practice comment (decision 24). |
| 47 | "Really stop Halley" **announces "practice stop in 10 s"** before it exits; phones that are open remember it and show the practice banner until Halley is back. |
| 48 | A report filed **while Halley itself was failing always goes to the developer**, whatever chip the person picked. |
| 49 | The **one extra question is asked before sending**, so the first report is complete; it is skipped when Help already knows the goal. The undo starts after the question is answered. |
| 50 | When Halley comes back while someone is on the help page, an **ending card**: "Halley is back, your report went", with a **Back to Halley** button (never an automatic return). No doubled "Sent", no "Tell someone now" once sent, and the practice banner clears. |
| 51 | **Descoped ("only have email, let's remove phone number and hours from the plan (fixed priority)"):** contacts are **email only**, shown in the **fixed order the admin lists them**, with no time-based switching. No phone numbers, Call/Text buttons, `tel:`/`sms:` links, office hours, or out-of-hours wording anywhere (settings, help page, waiting screens, the night card, Ask Joy, the office card, the call sheet, the outage kit). "Ask Joy now" still goes to Joy, with no hours shown. The old settings fields may be dropped. **Supersedes the hours part of decision 35.** |
| 51b | Joy's office/call sheet and the outage kit keep their purpose, with email addresses only. The "mark callers Joy must call" idea is dropped. |
| 52 | A `/help` report from a borrowed computer that says "Halley won't open" opens "[most-broken] Halley unreachable", as now. A single 502 with the other checks answering is never "most-broken". |
| 53 | The issue's evidence table folds Help's own lines (`/api/help/*`, `HELP_*`) into one count ("+N Help lines"); every line stays in `evidence.serverLines`. |
| 54 | The proxy's log is **not** collected for now; briefs keep saying "in front of Halley" and what would prove it. |
| 55 | **No** real disk-full rehearsal; disk-full stays simulated. |
| 56 | The rebuilt replay (layer B) and the person's storyboard show **Halley as it was underneath**, with Help folded into one small chip, not Help's own sheet and buttons. |
| 57 | **Descoped ("descope workarounds and ki's in favor of simplicity and lack of scope creep"):** the known-problem feature and workarounds are removed entirely (the "This is a known problem" cards and messages, workaround fields and text on issues, cases, and the board, any developer-entered workaround). Fingerprint deduplication stays (a new case joins an open issue as +1 and updates "Seen"), and so do Help's own repairs and "try" options; "Already tried" stays truthful. |
| 58 | **Cut:** one broken-day page at `/help`; no plain-DOM copy of the scripted cards (`help-lite/overlay.ts`), no separate bundle build, no duplicate form; the office log merges into the case form. The ending card with **Back to Halley** (50) and the request-ID chain stay. **One build only (owner); `/help` shares the app's build and can break with it.** Offline use: the Service Worker keeps `/help` and the built files it loads (named by the build's own manifest) in Help's cache, so on a device that has opened Halley before, `/help` still opens with Halley's server unreachable or the phone offline; a device that never opened Halley needs the server. |
| 59 | **Cut:** "Still happening?", the heartbeat, "confirmed fixed" after quiet days, the 👍/👎 brief examples, and the "Person #N" pseudonyms. |
| 60 | **Cut:** "Listen closer" and the helped stream; "Try it while I watch" is the only live view. |
| 61 | **Cut:** grouping is the fingerprint plus outages only; no root-cause grouping, no "same as" path, no merging duplicates. |
| 62 | **Cut:** the waiting tray sends from the page only (no Background Sync, duplicate-step check, jitter, or old-tray migration). Decision 48 still applies. |
| 63 | **Cut:** no identity claims (signed-out cases stay signed out); a goal lasts one sitting, not across devices. |
| 64 | **Cut:** one disk cap replaces the ten retention settings; the oldest data goes first. **Supersedes decision 10's separate settings.** |
| 65 | **Cut:** both recorder off-switches; the recorder is always on (decision 6). |
| 66 | **Cut:** `/ask` and the numbered email questions. |
| 67 | **Cut:** voice notes only; screenshots and Help's memory about a person stay. |
| 68 | **Office log only (completes 58):** Joy files for someone who called with the office log on `/help` **only**: the board's "Someone called or emailed you?" box and `POST /board/new-case` go; the office log's name field gains **pick a person** from Halley's list. The office log is the `/help` case form's office version, not a separate form with its own Save to the log and its own waiting list. |
| 69 | **Cut:** the paper call sheet (`callSheetHtml` and its button) and the office card's "printed" tracking ("Not printed yet", the stored hash, `POST /office-card/printed`). The office card itself stays. |
| 70 | **Cut:** the HLPD1 digest line in Copy report and the admin "Open a GitHub issue with the digest" button (`encodeHelpDigest`/`parseHelpDigest` and their tests). Copy report keeps the case code. |
| 71 | **Stuck cases skip the replay check**, as failures in front of Halley do (decision 43): no "Can't be replayed, send anyway" and no "Sent without a replay check" note for them. |
| 72 | **One neutral ending message for every case**, for example "Sam changed Halley because of what you told us. Please try it again." No separate stuck wording; stuck cases get **no Try again** button. Decision 43's "Halley is answering again" keeps its own message and never says "fixed". |
| 73 | When Joy passes a person's stuck note to Sam, **the person's case stays quiet**: no "Joy passed this to Sam" step, and nothing false (no "Nothing goes to GitHub" once it went; nothing about it at all). |
| 74 | A question about a **grayed-out button** that Help answers **keeps nothing**: no case in My help, nothing on the board. |
| 75 | **"Ask Joy now" sends no email.** Everywhere it says the truth: "It's on Joy's Help board"; never "Joy usually replies within a day" or anything implying Joy has been told. |
| 76 | During the "That didn't work" countdown, answering **"What didn't work?" does not send early**: the 10 s countdown still runs out, and the answer goes with what is sent. |
| 77 | The **practice 502 rehearses Halley's own 5xx**: the practice answer carries Halley's mark, so the phone and the log agree Halley answered; practice 502 issues never say "something in front of Halley answered". |
| 78 | The person's **storyboard boxes show Halley's own fixed labels** (button and heading text from Halley's code, never page content or anything typed), as decision 5 allows for the full replay. No gray bars. |
| 79 | The **reference code on the error card and `/help` uses the ticket stub look** (decision 41), reusing the existing style. |
| Not built | "Try again" after "answering again" going back to the failing screen: only if it needs no new state and is already what Try again does. |
| Kept | The owner said no to cutting: duplicate settings (repo, model, auto-close), the full practice switch, replay layer A, the automatic replay-check gate (23, 42), all six repairs. |

Decided by the coordinator with the owner's knowledge (fix round 3): the ~10 s **undo applies only to the "That didn't work" pill**, not to Get help (decision 28); a person's **"See the full replay" is a person's version** (the same scrubber and rebuilt screen, with no milliseconds, status codes, or internal names; decision 36).


## Owner decisions (round 4, after the fourth walkthrough review)

Answered on 2026-12-16, on the questions fix round 5 left open. They override anything below, like
rounds 1 to 3. The owner prefers the simplest choice.

| # | Decision |
|---|---|
| 80 | The **office log link on `/help` is shown to everyone** on the page: during an outage the page can't know who you are. |
| 81 | When an outage ends, people get **the outage's own wording with no "fixed"**, for example "Halley is working again. Thank you for telling us." It is the one exception to decision 72 (nobody changed Halley). |
| 82 | Practice (rehearsal) issues **close on GitHub as "completed"**, as now; nothing says otherwise. Issues in front of Halley keep "not planned" (decision 43's outcome). |
| 83 | **No automatically written technical summary** at the end of the GitHub issue (it repeated what is above it): the code that makes it, its prompt, and its tests go. |
| 84 | The **office's remark about a person is shown to that person** on their own case too (reverses fix round 5's helpers-only condition). Decision 73 still holds: the person is told nothing when Joy passes a stuck note on. The export gate's rules for GitHub are unchanged. |
| 85 | "Your report helped N people" **counts the reporter**, as now. |
| 86 | A reported build that **both fails and passes the replay (flaky) is not proof**: no "failed before" from it. Sam can still send anyway (recorded). |
| 87 | **One WebKit (Safari engine) run** of the offline `/help` journeys, outside the default E2E run, with its own CI job. |

## Owner decisions (round 5, after the fifth walkthrough review)

Answered on 2026-12-16, on the questions fix round 6 left open. They override anything below, like
rounds 1 to 4. The owner prefers the simplest choice.

| # | Decision |
|---|---|
| 88 | When a **real outage ends** and its people automatically get its ending message (decision 81), **its GitHub issue also comments and closes by itself**, with the same comment-and-close step as "answering again" (closed as not planned). Rehearsal issues keep closing as completed (decision 82); a single failure in front of Halley keeps waiting for the admin's "answering again" (decision 43). |
| 89 | **Outage times are given only when Halley itself saw the outage** (the phones' failed requests). With only someone's report and a guessed time, the ending says "Halley is working now. Thank you for telling us." with no times. Fix round 6 already guarantees it: an office-log entry or an email never starts an outage and never moves its times, so every outage starts from the phones. |
| 90 | The card's **bottom-row links stay as they are**; no "More" menu. |
| 91 | **An optional one-line "what changed"** for the person: when Sam approves the ending message for a case fixed by a change, he may add **one short plain sentence** (for example "The New edit button now works when a draft title is long."). It is shown to the person under the one ending message (decision 72) on the tracker, My help, and the case page. Empty by default; nothing is shown when it is empty. If it reaches GitHub it goes through the export gate like other text. One field on the existing approve step, no new route. |
| Declined | The failing request in Sam's replay; "Show me how" after the stuck question; a masked "typed into" recorder step and file names on fingerprint frames; folding the card footer into "More". |

## Owner decisions (round 6, after the sixth walkthrough review)

Answered on 2026-12-16, on the questions fix round 7 left open. They override anything below.

| # | Decision |
|---|---|
| 92 | **"Fixed" becomes "Changed" in the step names.** The person's tracker says **Changed** and **Changed, try again** (not "Fixed" / "Fixed, try again"), and the board's columns say **Being changed**, **Changed**, and **Change is live** (not "Being fixed / Fixed / Fix is live"). Wording only. Code comments and test names that call it the "fixed message" are cleared where cheap. The developer's `/fixed-message ok` command keeps working; no second command. |
| 93 | **A lone report (no outage), like Margaret's, keeps waiting for the admin's manual "Halley is answering again"** (decision 43). No automatic ending; decision 89's no-times sentence is not built. The help documents say so. |
| Not asked | A code on `/help` before anyone reported anything (Joy SF7) stays as it is. |

## Owner decisions (round 7, after the seventh walkthrough review)

Answered on 2026-12-16. They override anything below.

| # | Decision |
|---|---|
| 94 | **After "Try it while I watch", when the watched try went through and the person taps "That's it", Help finishes like a working repair**: "That went through while I watched. I've told Sam anyway." with **Carry on** (the repair-worked card's shape). The watched try is recorded in the existing **"Tried:"** line (for example "Tried: try it while I watch — it went through"), shown to the helper and on Sam's view (not just "Watched."). When the watched try failed, Help keeps today's path to sending. **(owner: the words change in decision 95.)** |

## Owner decisions (round 8, after the eighth walkthrough review)

Answered on 2026-12-17. They override anything below.

| # | Decision |
|---|---|
| 95 | **"I've told Sam anyway" becomes "I'll let Sam know anyway."**, after a repair that worked and after a watched try that went through. The case goes to Sam on its usual schedule (nothing is sent earlier). Wording only: everywhere it is said, and the tests that check it. |
| 96 | **Only decision 43 (in front of Halley, answering again, outages) and decision 71 (stuck) skip the replay check.** Fix round 8's extra skip for any broken case where nothing failed on the device is undone: such a case uses the normal gate, where Sam can tap "Can't be replayed, send anyway". The extra no-replay wording and check that came with it go. "Nothing failed on this device" stays as the case's and the issue's reason where it is true (no invented failure, no `pnpm repro` line), but it is not a gate skip. |

## Owner decisions (round 9, after the tenth walkthrough review)

Answered on 2026-12-17. They override anything below. Recorded only: both describe what is built.

| # | Decision |
|---|---|
| 97 | **A case where nothing failed on the device and a repair already made it work keeps its Try again button** with its one ending message (decision 72). Only stuck cases have no button (decision 72). |
| 98 | **An office-log or email report that arrives after its outage has ended stays a lone report**, waiting for the admin's manual "Halley is answering again" (decision 43), as built and as decision 93 says for lone reports. It does not join the ended outage or get its ending message. The help documents say so. |

## Owner decisions (round 10, after the eleventh walkthrough review)

Answered on 2026-12-17. They override anything below. Recorded only: both describe what is built.

| # | Decision |
|---|---|
| 99 | **After a repair finds the part was already working, Help keeps offering "Restart my draft"** next, as built ("That part was already working. I'll send what I saw." with Restart my draft, Answer a few quick questions, and Here's what I'll send). It is not removed from that card. |
| 100 | **An office-log or email report whose estimated time is within the ±30-minute window still joins the outage**, and both times stay on the person's page (the outage's own time and "The office gave the time as about … (an estimate)"), as built. The join window is not changed and the office's estimate is not hidden. |

## The idea in one paragraph

Halley Help is a calm, distinctive **tech-support desk built into Halley**. It is always one tap
away (a Help button on every screen, a long-press, and every error screen), and it is already
listening: a flight recorder on the device and correlated logs on the server mean that by the time
someone asks for help, Halley already knows what they were doing and what broke. An agent walks
alongside them through **guided cards, not a chat**: it guesses their goal, runs a visible health
check ("the lights"), says whether it was them ("You didn't break anything"), offers a workaround
or a safe repair, and writes the feedback for them. It then brings the developer the best possible
request: a GitHub issue opened and tracked automatically, carrying a hypothesis, a stitched
browser-to-server timeline, a text-free replay, and a reproduction the developer's coding agent
can run. When the issue moves, the person is told in plain words; when it is fixed, they are told
and taken back to try again. And it is built in **layers that never go dark**: it works on the
device when the server, the AI, email, or GitHub are down, and keeps the evidence across crashes.

## 1. Always one tap away, already listening (R1, R7, R8, R9)

- **The lifebuoy**: a soft, always-present button on every screen, including error screens, the
  sign-in page, and the offline page, with its own small error boundary. Label options: "I'm
  stuck" (Ruth), "Something's not right" (Expander), "Help" (owner question).
- **Other ways in** (owner: no shake-to-open): long-press the Halley logo (Tomás); **long-press anything →
  "This isn't working"**, which records that control as the report's subject (Expander); a "That
  didn't work" mini-button next to key actions that marks the moment (Tomás).
- **Every error is a doorway**: "Something went wrong" disappears from Halley. Each failure shows a
  calm card: "That didn't work. **You didn't break anything.** Your work is saved." with **Try
  again**, **Get help**, **Carry on**, and a readable **reference code** (e.g., `HLP-7K2Q`) that
  Joy can look up when someone phones her (Joy, Imani, Expander).
- **Already listening**: an always-on **flight recorder** keeps the last 10 minutes on the device
  (IndexedDB): screens as route templates, taps by element role, every request with its request
  ID, status, and timing, live-connection drops, assistant run IDs, errors, long freezes, device and
  network facts. Nothing leaves the device unless help is used (Ken, Blackout, developer).
- **A case starts at the failure**, before anyone taps: an error, a server error, or a 30-second
  hang freezes a case with its evidence; unused cases expire after a day. Silent failures (a save
  retried in the background, a preview that never loaded) are kept too, so Help can ask: "I
  noticed 2 things went wrong in the last hour. Was it one of these?" (developer, Expander).
- **Struggle detection**: repeated taps on the same thing, undo-redo loops, back and forth, a
  disabled button tapped, the same question asked three times; the lifebuoy pulses gently: "Looks
  fiddly. Want a hand?", never a pop-up. Option: offer help, or only file a quiet "people get stuck
  here" note (owner question) (Ruth, Tomás, Joy, Imani, Ken, Expander).


**From the concept review (round 1):**

- **One report system, not two** (developer): today's "Report a problem" dialog becomes the lifebuoy,
  the "Report this" button on failed screens becomes the error card, and the admin Reports page
  becomes the developer's case page (§6). Joy and the developer never juggle two systems.
- **One obvious way in** (Ruth): whatever else exists, one clearly labeled button is always in the
  same place. After a **second failed Try again**, **Get help** becomes the big button on the card.
- **The mini-button where it matters** (Tomás): "That didn't work" sits beside Publish, Save, Upload,
  and the assistant box.
- **Disabled things explain themselves** (Imani, Tomás): tapping or long-pressing a disabled control
  opens a one-line answer card drawn from Halley's help documents first ("Publish is grayed out
  because the preview hasn't finished checking. It usually takes under a minute."), before any goal
  question. Telling comes before asking.
- **One reference code, said out loud** (Joy, Blackout): every problem has one short code, the only
  number Ruth, Joy, and the developer use for it. It is **made on the device**, works offline, avoids
  0/O and 1/I, and encodes the date and a short device ID, so Joy can match a code read to her on the
  phone with the case that arrives later. The GitHub number is shown only to the developer.
- **Joy files for someone** (Joy, Expander, Imani): on her board, **New case for…**: she picks the
  person, sees their recent cases and the failures their recorder caught ("Ruth, iPad, 10:04, preview
  didn't answer"), and taps the one meant, or types the code Ruth reads her. She can **forward a text
  or email** into intake and it attaches to that person's case. The agent asks Joy the guided
  questions ("What was she trying to do?"), and Ruth's recorder trail is attached the next time her
  device is online. One-tap **"Same as before"** pre-fills from a person's last case.
- **The recorder records meaning, not just taps** (Ken): Halley's own action names at the point of
  intent (`publish.start`, `image.replace.open`, `draft.save.retry`), so the agent can infer the goal.
- **The recorder is never the incident** (Ken, Blackout, Tomás): an overhead budget (under 2% CPU,
  about 5 MB, a phone budget), a self-disable under memory pressure or stalled frames that records
  that it did, its own line on the lights, and an admin kill switch. Background retries are **sampled**
  (a count plus the first and last instance), so silent failures can't flood it. It asks the browser
  to keep its storage (`navigator.storage.persist()`); where storage is unavailable (private
  browsing, full quota) it falls back to memory and says so ("I can't keep notes on this device"),
  and it tells the developer when iPad Safari evicted the trail.
- **Struggle detection** (Expander): the gentle pulse is the default, and the quiet "people get stuck
  here" note is filed as well, not instead.

## 2. The agent walks alongside (R4, R5, R6, R7)

**Guided cards, not chat.** Big cards, one question each, two to four big answers (with small
pictures where pointing is easier than describing), optional voice or typing, never a blank box,
never "How can I help you today?". A calm rhythm that people learn: **What were you hoping to do →
What happened → Let me check → Here's what I found → Let's try this → Here's what I'll send**, with
a progress line (Gathering → Understanding → Helping → Sending).

- **Goal first**: "It looks like you're trying to **change the photo on the Youth page**. Right?"
  inferred from the trail, the screen, the draft, and the draft's chat; two alternatives before any
  typing. The confirmed goal is pinned as a **goal card** ("Goal: post Sunday's announcement · Step
  2 of 4") and ticked when achieved: finishing means the goal is done, not only the report sent.
- **It knows the person** (inside the church): "On Thursdays you usually update the announcements";
  "Last month photos gave you trouble; that was fixed, so this is new"; it remembers half-finished
  goals across a break and across devices.
- **What I know so far**: a visible panel listing what Halley already saw, in plain words
  ("draft *Youth page*, iPad, tapped *Add image* twice, preview didn't answer for 40 seconds"),
  which the person can correct.
- **The lights** (signature moment): a ~5-second live check, shown as a chain: **Your phone ✓ →
  Church server ✓ → Your draft ✗ → Preview – → Assistant ✓ → Email ✓ → GitHub ✓**, with real
  timings. It answers "is it me?" at a glance and gathers instrumentation at the same time.
  Behind it, read-only **support lenses**: health, supervisor and runner state, runner logs,
  control-plane logs, the AI allowance, email intake, GitHub reachability, the person's recent
  assistant runs, recent errors across everyone ("Two others had preview trouble in the last
  hour").
- **Evidence-based reassurance**: "This wasn't anything you did. Halley's preview stopped on its own
  at 10:04." Only said when true; and it gently corrects misreadings ("Your words are still here.
  I can see them.").
- **Helps them along**:
  - **workaround first, report anyway**: "While the developer looks at this, you can post the
    announcement now and add the photo later"; "Ask the assistant to change the time [Do it for
    me]" (hands the exact request to the draft's assistant);
  - **safe, reversible repairs**, each recorded in "Already tried": restart my draft's preview or
    workspace, retry a failed save, resend a failed email, retry a failed GitHub send, clear this
    phone's app cache; then **checks itself** whether it worked ("Publish went through. I'll still
    tell the developer.");
  - **ghost hand**: a soft glowing outline on the real button to press next, with **Do it for
    me**; **do it together** mode, a slim strip that ticks steps off as it watches;
  - **rescue**: unsaved text kept safe on the device;
  - **plain account answers**: "The assistant has done its work for today; it comes back at 7 PM."
- **Try it while I watch**: the agent asks the person to repeat the action once while
  high-detail capture is on; the agent narrates ("you tapped Publish… it's waiting on the preview
  check… that's the stuck step"). The developer's favorite moment.
- **A hard boundary**: Halley Help never edits the website. "I'm the help desk, not the editor.
  Here's where to do it." Its only actions are support actions.
- **When the AI is down**: the same cards run on a **scripted brain**: hand-written decision trees
  for the twenty commonest situations, known-fix rules, and fingerprints. ~~The agent's write-up is
  added when the AI returns ("brief written after recovery").~~ **(owner: decision 83: no write-up
  is added; the brief is complete without the AI.)** The guide gets less fluent; it never
  disappears. It has its own small daily allowance, so it never fails because the day's editing
  used the allowance.


**From the concept review (round 1):**

- **The short path** (Imani, Tomás): when the evidence is already clear (a known fingerprint), the
  flow is two cards: "That didn't work. You didn't break anything. I've told the developer." then
  "Here's what you can do now." The full rhythm runs only when Help is genuinely unsure. The default
  first card offers **Send it / Walk me through it**.
- **File first, enrich after** (Imani): the case is filed with its evidence the moment Help opens
  from an error (or after the first answer when someone is stuck); later cards add to it. Every card
  has **Send now** next to **Tell me more**, and **Skip, just send it**. Rule: **no more than 3 taps
  before something useful has happened** (an answer, a workaround, or a sent report).
- **Gentle by default** (Ruth): reassurance comes first every time it's true; cards are one line,
  with **More** for detail; **"No, something else"** gets equal weight to the guess; the lights show
  as **one sentence first** ("Your phone and the server are fine; your draft's preview stopped"), with
  the chain behind **Show me**.
- **Wrong-guess recovery** (Imani): two alternatives as screen thumbnails, then **Something else**
  opens a picture grid of Halley's main areas, not a text box. **"I'm not sure"** is a real answer on
  every card, and Help works around it.
- **Typing is a side door** (Imani, Expander, Tomás): typed or spoken input only ever fills one answer
  slot ("So: the photo didn't upload. Right?"); Help always replies with a card, never prose, so it
  can't drift into a chat.
- **Pause, resume, leave, finish** (Imani, Tomás): **Not now** keeps the goal card as a small badge on
  the lifebuoy, resumable on any device on another day; **I'll do it myself** on every card closes
  Help but keeps the next step visible; an **ending card** when the goal is ticked ("Done: Sunday's
  announcement is up. Thanks for sticking with it.").
- **Show me how** (Expander): an entry from the lifebuoy before anything goes wrong; the person names
  a goal and Help walks them through it with the ghost hand. No report unless something goes wrong,
  but it feeds the "hard to find" notes.
- **A person, at every layer** (Imani, Ruth, Joy): **Ask Joy now** is a normal answer on any card,
  not only when things are down. Joy gets the 10-second card with the case; the person hears "Joy has
  it. She usually replies within a day." Joy can open the **same goal card** on her computer and see
  what Ruth saw.
- **Helping someone mode** (Joy): with Ruth on the phone, Joy opens her case and the agent gives her
  what to say one line at a time ("Ask her to tap *Post without photo*"), ticking off as Ruth does it.
- **Help looks like itself** (Imani, Expander): it opens as a **sheet sliding up** over the current
  screen (the person keeps their place), with its own calm color, slow motion, and a **written voice
  guide** (short sentences, never blame, always say what happens next and roughly when). Signature
  pieces: the lights, a **case folder** that visibly fills as evidence arrives, and a ticket stub with
  the code.
- **The lights, made dependable** (Ken, developer, Blackout, Joy): each lens is a named, read-only
  server endpoint with a real source behind it (health → `routes/health.ts`; control-plane lines →
  the log store; runner and supervisor → the supervisor; GitHub → the client's last error; AI → the
  allowance), each with a **2-second timeout**, and "no answer in 2 s" is its own state, separate from
  "down". When the server is gone the **device lenses** still speak: last heard from Halley 09:12,
  recent failures and status codes, when the live connection dropped, storage and memory pressure.
  Joy has a **Check now** on her board that runs the same chain and says in one sentence whether
  Halley is the problem, plus who else had trouble in the last hour.
- **The agent knows more** (Expander, developer): a **known-problems shelf** checked first ("This is
  a known problem. Here's the workaround. I've added you; you're the 5th."); it reads Halley's help
  documents (and says when the app behaved as documented), past closed help issues and their fixes
  ("this looks like the one fixed in March"), and Joy's notes on a case. All read-only.
- **Repairs that prove themselves** (Ken, Blackout, Ruth, Tomás): each repair records a probe before
  and after ("Restart preview: fixed it, preview ready in 1.2 s, was failing at 40 s"); runs at most
  once per case; is skipped when the lights show the cause is upstream ("the part that runs previews
  is down; restarting won't help"); is reassured in words ("This won't lose your words"). **Clear this
  phone's app cache** always keeps Help's own store (waiting tray, recorder, rescued text) and runs
  only after the case's device evidence is saved. A repair that worked still tells the developer,
  quietly ("It worked the second time. I've told the developer anyway").
- **The boundary is enforced in code** (developer): the help agent's tool list contains only support
  actions, so "never edits the website" is a fact, not a promise. (How "Do it for me" and the ghost
  hand fit this is owner question 13.)
- **Try it while I watch, gently and fully** (Ruth, Tomás, Imani, Ken, Expander): always optional
  ("Only if you're happy to. This can't make anything worse."), with a real **Skip**, never blocking
  sending, and it can be **saved for later**. While it runs, the server turns on debug logging for that
  case's request IDs for 2 minutes, and the developer, if online, can watch them arrive live.
- **The developer can listen closer** (developer): a per-person or per-draft high-detail switch for
  a day, without asking the person to do anything.
- **Small screens** (Imani): the ghost-hand strip moves out of the way of what it highlights.

## 3. Crafting the feedback (R3, R5, R11)

One **case file** per problem, with **three renderings of one truth**:

- **For the person**: "Here's what I'll send: *You were adding the Easter photos; when you pressed
  Publish it stopped; you tried twice.* Is that right?" **Send it / Change something**, with an
  optional voice note or a **screenshot with a scribble** (both stay inside the church). Thanks
  matter: "That's really helpful."
- **For Joy** (the administrator), a 10-second card: "Ruth couldn't post the announcement. Tried:
  refresh, retry. Sent to the developer as #142. Workaround given: posted without the photo." with
  **what's already been tried** filled in automatically, and a **suggested reply** she can copy.
- **For the developer**, the **developer brief** in a fixed shape: Goal · What happened · Expected ·
  Steps · Evidence (request IDs, log excerpt, replay) · Already tried · **Suspected component** ·
  **Likely cause with confidence** (likely / possible / guess, linked to log lines and code area) ·
  **Questions the agent couldn't answer** · Severity in plain terms ("Blocks: posting this week's
  announcements. Workaround given: yes").
- **Clarifying questions** are a short decision tree (at most three taps), each chosen from the
  evidence to split the remaining hypotheses; the agent asks the developer's questions for them
  ("Did it happen on another draft too?").
- **A completeness meter** for the case (visible to the person as "What the developer will get:
  steps ✓ logs ✓ replay ✓ goal ✗"), and the flow keeps gathering itself until it is enough.
- **Ideas and confusing moments are feedback too**: "An idea" is walked through ("What would that
  let you do? How often?") into a crisp request with the why; being stuck where nothing broke
  becomes a "this was hard to find" note, and gaps in the help documents are flagged.


**From the concept review (round 1):**

- **"Enough" is defined per case type and checked by code** (developer, Expander, Blackout):
  - Broken: route template, request IDs, server lines, build version, the step where it failed.
  - Stuck: the confirmed goal, the step strip, the screen state.
  - Most things broken: device facts, when it went dark, the last good request.

  The completeness meter shows this list and is **the gate**: the agent grades its brief against it
  and fills any gap (asking at most one more question) before the issue opens. It knows what can be
  gathered *right now* ("Server logs: will be added when Halley is back"); anything that can't be
  filled says why.
- **More lines in the brief** (developer, Imani, Expander, Blackout, Ken):
  - a **top triage line** readable on a phone ("Likely cause (possible): runner killed for memory
    during build · Evidence: exit 137 at 10:04:12 · Reproduced: no");
  - **Since last good** (when this action last worked for anyone);
  - **What the person thinks happened** (summarized) beside what the evidence shows;
  - **Goal confidence** (confirmed by the person, or guessed) and **confirmed by the reporter** or
    **agent-written, not confirmed**;
  - each fact marked **seen live** or **filled in afterward**;
  - **What would prove it**: the one log line or test that would confirm or rule out the hypothesis;
  - evidence links resolve to fields in the bundle, not prose.
- **Briefs get better** (developer): a "Was this brief useful?" 👍/👎 label the developer sets on
  GitHub; Halley keeps those as examples of good and bad briefs.
- **Joy's renderings** (Joy): steps as plain sentences ("Opened the Youth page. Tapped Change image.
  The upload failed."); suggested replies in **two lengths** (text message and email); **one reply for
  everyone** hit by the same problem, names listed; cases solved without the developer still on her
  board as **Sorted, not sent**; **Send to the developer** for cases the agent kept back; **This is the
  same as…** to attach a phone call to an open case.
- **Clarifying by email** (Joy): someone who emails "Halley is broken" gets the same questions as
  numbered choices ("Reply 1, 2, or 3"); never a form.
- **In their own words** (Expander): a voice note turned into the structured brief, the original kept
  inside the church.
- **Where stuck cases go** (developer, Imani): an answer plus a quiet "hard to find" note and a gap
  note against the help document; a usability issue only when the same fingerprint recurs or someone
  confirms an idea.
- **The thank-you is a designed moment** (Expander): "Your report helped fix this for 6 people."

## 4. Logs and telemetry (R9)

- **One ID from tap to log line**: the web app sends a request ID with every call and live message;
  the control plane, supervisor, runner, and AI proxy log it (much of this already exists), so the
  issue shows a **stitched trace**: *tap Publish (browser) → POST /publish (12 ms) → runner build
  (timed out at 60 s) → runner exit 137*.
- **Evidence that survives the crash**: rolling log files on disk for the control plane,
  supervisor, and runners (not only memory); a **last-gasp** write on fatal errors; runners and the
  supervisor leave **crash notes** (exit reason, last lines, in-flight request IDs); the help intake
  writes each incident to an append-only file before the database.
- **Server incident snapshot** at the moment help starts: the matching lines (±2 to 5 minutes) from
  every part, supervisor and runner state, recent crash reasons, health now and ten minutes earlier
  ("what changed"), and **since last good** (when this action last worked for anyone).
- **Telemetry, allowlisted**: versions and build, browser, OS, and device class, connection and
  transitions, Service Worker version, storage, memory pressure, freezes over 2 seconds, request
  timings, live-connection reconnects, runner uptime and preview readiness, AI latency and error
  codes, allowance remaining; plus light metrics beside each case ("runner restarts this hour: 4,
  normal 0").
- **The assistant's turn trace**: tools called, model latency, retries, quota and key errors, as
  codes and timings (building on the existing debug trace).
- **Size budget**: on a weak connection a small core case goes first; the full recorder and replay
  follow on Wi-Fi or when asked ("full replay arriving").
- **A machine-readable bundle** (`case-212.json`) for the developer's coding agent.


**From the concept review (round 1):** grounded in the code as it is today (the server half of the
request ID exists; the browser half doesn't; server logs are a 1,500-line memory ring lost on every
restart; free-text log fields are not safe to export).

- **The browser end of the ID** (Ken, developer): the web app creates `X-Request-Id` for every call
  (`b-<session>-<counter>`) and writes `{requestId, route template, method, status, ms, echoed id}`
  into the recorder; every live-connection message gets a `msgId` the server logs; each assistant
  run ID is recorded when the run starts. The email intake path joins the same trace (Expander).
- **Two clocks, lined up** (Ken, Blackout, Expander): every response's server time is recorded against
  the device clock, and timelines join by request ID first, so the browser and server scrubbers agree
  to tens of milliseconds, even after an outage.
- **Durable server evidence, concretely** (Ken, Blackout, developer): rolling JSONL files per process
  (for example 5 × 10 MB) beside the memory ring; a synchronous last-gasp write in fatal handlers; the
  supervisor writes a crash note on every runner exit (code or signal, last 50 lines, in-flight
  request IDs); a tiny restart counter ("control plane restarted 6 times since 09:10"). If the disk is
  full, logging falls back to the ring and the case says "server disk full: logs partial". Logging
  never crashes the process.
- **Log lines that can leave** (Ken): a structured `code` field (`PREVIEW_READY_TIMEOUT`) and typed ID
  and number fields on the lines that matter; a check fails when a new error log has no `code`. Issues
  get only `{ts, component, level, code, requestId, runId, durations, status}` and normalized stack
  frames from Halley's own files; `msg` and `err.message` stay inside the church.
- **The snapshot keys off the case** (Ken): it pulls lines by the case's request IDs first and falls
  back to the time window only when there are none; it reads the files, so it works after a restart.
- **More telemetry** (Expander): browser console errors and Service Worker events, allowlisted.
- **Help reports its own failure** (Blackout): a crash inside Help is logged into the case as "help
  failed at step X".
- **One schema** (developer, Ken): one allowlisted event format in `packages/shared`, read by the
  recorder, the gate, and every replay; the bundle carries `schemaVersion`, so `pnpm repro --case N`
  keeps working as Halley changes. A **core case of 50 KB or less** goes first.

## 5. Replay (R10)

All of these are kept; the owner chooses which medium-fidelity options to build first.

- **Low fidelity: the step strip and timeline**: "Opened *Youth* → tapped *Change image* → upload
  started → failed (413) → tapped again → failed", from IDs and Halley's own fixed labels, with the
  server's line beside each step, in every issue and on the report as a scrubber.
- **Low-plus: the storyboard**: a wireframe thumbnail per step with a red ring where they tapped (a
  comic strip of what happened).
- **Medium fidelity, option A: masked DOM replay** (rrweb-style): structure and changes recorded
  with every piece of text turned into same-length blocks, images gray, inputs masked, the site
  preview as a labeled box; Halley's own button labels kept (they come from code).
- **Medium fidelity, option B: rebuilt from state**: record Halley's own component state
  (screen, panel, enabled/disabled buttons, toasts, scroll) and re-render the **real components with
  placeholder text**: the developer watches the real app misbehave with no personal data.
- **The server's replay alongside**: runner started → preview ready +38 s → assistant request → AI
  529 → retry → runner exit 137, on **one scrubber with the person's replay**, joined by request ID.
- **Replay → reproduction**: the replay exports as a Playwright script (`pnpm repro --case N`) the
  developer's coding agent runs against a local Halley; and the agent can **try to reproduce it in
  a throwaway draft** first (owner: not yet; decision 4), so the issue says **"Reproduced ✓"** or **"Could not reproduce:
  probably depends on X"**.
- **People watch their own replay**: "Here's what happened" for Ruth, inside the church, unmasked;
  it settles "was it me?". Joy can watch replays with words inside the church.
- **Where it lives**: the full replay stays in the church; the issue carries the masked version or
  an admin-only link (owner question).


**From the concept review (round 1):**

- **One event log feeds every fidelity** (Ken), so the step strip always exists even when a medium
  replay fails, and the medium layer is the first to shed load (Blackout).
- **The order is committed, nothing is cut** (Expander, developer): low fidelity ships in the first
  replay slice, one medium option in the next, the other after it. Which medium option first is owner
  question 5: most reviewers say **B first** (safe by construction; nothing to mask), the Expander
  says **A first** (covers any screen). Note: the site preview is an iframe that A can't record either.
- **The replay confirms the fix** (Expander, developer): replay and reproduction are the same record;
  after a fix the reproduction is rerun, and the issue gets "Replay now passes ✓" before anyone is told
  it's fixed.
- **The person's own replay has a place** (Imani, Ruth, Tomás): an optional "Want to see what
  happened?" card after "Here's what I found"; a short storyboard with a big arrow at the failure on
  a phone, the full replay a tap away.

## 6. GitHub issues, opened and tracked automatically (R2)

- **Opened without a "submit to developer" step** when the case needs the developer: "Sent to the
  developer as **#142**. You'll see here when it moves." The person never needs to know GitHub.
- **The issue is the case file for a coding agent**: the developer brief, the trace, correlated
  logs, telemetry, the replay link, versions (commit, runner image, Astro, model route), similar
  past issues, suggested code area, **Reproduced ✓ / ✗**, and a **"Paste this to your coding
  agent"** block plus the JSON bundle and `pnpm repro --case N`.
- **Folding**: a **fingerprint** (error type + normalized stack frame + route + failing step) turns
  repeats into **+1 comments** with new evidence, a counter in the title ("[x4] Preview never loads
  after renaming a page"), and "**6 people, 9 times, first 09:12, last 09:40**"; the agent also
  **groups by root cause** across different-looking reports that share one server error.
- **Labels**: moment (stuck / broken / most-broken), area, severity, `help:offline-captured`,
  `help:server-down`, `help:replay-attached`, `brief:written-after-recovery`.
- **Tracked both ways**: a poll (or webhook) mirrors labels, comments, linked pull requests, and
  closing; the report shows a **parcel tracker**: **Received → Understood → Sent to the developer →
  Being worked on → Fixed → You've been told**, the same for Ruth and Joy. A developer comment
  marked `/ask` becomes **one tap-question on the reporter's phone**, and the answer goes back to
  the issue (non-personal).
- **Closing the loop**: when fixed, everyone on that fingerprint is told in plain words, with a
  button straight back to the screen that failed: "The photo problem you found on Thursday is fixed.
  Thank you for spotting it. [Try again]". After the fix, Halley watches the fingerprint: "confirmed
  fixed: nobody has hit this since Tuesday", or reopens the issue if it returns.
- **Never lost**: an **outbox** of issue intents with retries ("Waiting to reach the developer,
  tried 3 times"); a device outbox when the server is down.
- **Boards**: an **issue health board** for the developer (open help issues, people affected, last
  seen, still happening?) and a **ticket board** for Joy (stages, oldest first).


**From the concept review (round 1):**

- **The fingerprint, precisely** (Ken): `code` (or error name) + the top 3 Halley stack frames
  (normalized: no line numbers, hashed paths) + route template + failing step; **versioned**, so a
  change doesn't silently split a group; the hash is shown on every issue. A searchable title pattern
  (developer): `[help][broken][preview] Preview never loads after renaming a page (x4)`.
- **Every tracker step has a trigger** (Expander, developer):
  - Understood: the agent has a "likely" hypothesis, or the developer adds `help:triaged`;
  - Being worked on: a linked pull request (`Fixes #142`);
  - Fixed (waiting for the update): the pull request merges;
  - **Fixed, try again**: the running build contains the fix commit. Only then does the "fixed"
    message go out, so "Try again" never fails again (developer). Reading the running build's commit is
    part of this; the update process itself stays parked;
  - Confirmed fixed records the fingerprint version and fix commit, so a fingerprint change isn't
    mistaken for a return (Ken).
- **Every outcome has plain words** (Expander, Imani): won't fix → "Here's an easier way", with the
  workaround pinned to the goal card; a duplicate merged by hand moves both cases to the surviving
  issue; **Still happening?** one tap a week later if still open; a **heartbeat** if nothing has moved
  for 5 days ("Still on the developer's list. Your workaround still works.").
- **The agent stays on the issue** (Expander): new +1 evidence rewrites the hypothesis ("Confidence
  raised: likely → near certain, 3 new traces share runner exit 137").
- **`/ask` is gentle** (Imani): at most one open question per person, with the option to route it
  through Joy.
- **Joy hears first** (Joy): Joy sees "fixed" at or before the moment it goes out, so she isn't caught
  out when Ruth calls. "Fixed" takes the person back to the exact draft and step (Tomás).
- **Dry run before live** (owner: not built; decision 20) (developer): issues are composed and shown inside Halley but not sent, until
  the developer switches to live.
- **The reconnect storm** (Blackout): after an outage, phones send their waiting trays with random
  jitter (0 to 60 s); the server writes files first, folds by fingerprint and outage window **before
  any AI work**, and writes **one brief per fold**, so the AI allowance and GitHub's rate limits
  survive. The outbox tells the developer why it's waiting ("GitHub said 401: token expired").
- **The developer's case page** (developer): one admin page (growing out of today's Reports page):
  unmasked replay, full words, trace, the conversation with the person, `/ask`, and **Copy everything
  for my coding agent**. The fixed message can be approved there or by a `/fixed-message ok` comment.

## 7. When most things are broken (R8)

Help in **layers**, each working without the ones below it:

1. a **printed office card / QR**: who to call and what to try;
2. a **static offline help page** cached by the Service Worker, working with no network: "Halley
   can't reach home right now. That isn't your fault." with "Is it just you?" (is the internet
   up?);
3. **help on the device**: the cards, the scripted brain, the flight recorder, the **waiting tray**
   ("1 message waiting to send", sent the moment Halley is back, timestamped when it happened), a
   **one-tap call or pre-written text to Joy**, **Copy report** / **QR digest** codes that email
   intake links back to the full case later;
4. **help using the server**: the lights, the incident snapshot, filing; a **separate tiny help
   receiver** (owner: an intake route inside the control plane that writes files first; decision 19) that keeps accepting reports when the main
   control plane is struggling;
5. **help using the AI**: understanding, wording, the brief;
6. **help using GitHub**: the issue.

Plus: the help code is a **small separate bundle** (owner: no; one build, decision 58) that opens from the error boundary and
`offline.html` even if the main app fails; **email covers the app, the app covers email**; an email
"Halley is broken" becomes a help incident with the server's snapshot from that time; a
**watchdog** (owner: no watchdog; decision 18) outside the control plane files "Control plane unreachable since 21:04" when it is
down for long (owner question); queued reports after an outage fold into **one outage issue**, and
everyone gets one message ("Halley was down from 9:10 to 9:40. ~~It's fixed. Your report helped.~~" **(owner: decision 81: "Halley is working again. Thank you for telling us.", never "fixed")**);
an admin-only **practice switch** ("break it on purpose": kill the preview, block the AI, fake an
email outage) to rehearse Help in each broken state.


**From the concept review (round 1):** grounded in today's code (two containers; the Service Worker
shows `offline.html` only when a fetch *throws*, so a NAS 502 page passes straight through;
`offline.html` blames the person's internet; a dead preview tab is blank; `ErrorBoundary` shows the
raw error message).

- **Layer 3 exists on the day it's needed** (Blackout, Imani; owner: one build, decision 58: the page at
  `/help` is kept with its built files and can break with the app): the help bundle is precached as its own
  versioned entry, shares no chunks with the main app, is refreshed after every update, and a test
  opens it with the main bundle deleted from the cache.
- **"Answered, but wrong" counts as down** (Blackout): a 5xx navigation or HTML that isn't Halley's
  serves the help page; every Halley response carries `X-Halley: 1`, so a router or NAS error page is
  recognized.
- **The offline page becomes the layer-2 help page** (Blackout, Ruth, Tomás): it checks one link at a
  time (phone online? Halley's address reachable? Halley answering?) and gives a plain verdict ("Your
  internet is fine. Halley's server isn't answering. That isn't your fault."), then **Leave it with
  Halley** (the biggest button: saved and sent later), **Text Joy** (pre-filled with the code, what they
  were doing, and the time), **Copy report**, and Joy's name and number. The preview tab gets the same
  page.
- **Help falls to the layer below when it fails itself** (Blackout): the lifebuoy's own error boundary
  drops to Copy report / Text Joy.
- **One look in every layer** (Imani): the same sheet, cards, and voice from the offline page to the
  full AI; each layer adds ability, not a different look, with an honest status line ("Simple mode:
  the assistant is resting. I can still help and send this.") and who knows and when to try again
  ("Joy and the developer know. Try again after lunch.").
- **Honest about sending** (Blackout): iPhone has no background sync, so the tray says "I'll send this
  next time you open Halley" and offers Text Joy now; if sign-in expired while the server was down,
  the phone files under the last known identity and confirms it later.
- **A never-seen device can still report** (Expander; owner: served by the control plane, decision 19): the help receiver serves a tiny help page at a
  plain, memorable address.
- **The help receiver as a third container** (owner: not built; decision 19) (Blackout): it only writes case files
  to its own volume, keeps accepting reports while the control plane crash-loops or the main disk is
  full, and the control plane imports them.
- **Joy's broken-day kit** (Joy): an **office log** on her computer that works offline (same fields as a
  case, sent when Halley is back); a **printable call sheet** with the same fields; a plain note on what
  to do with a Copy report / QR digest someone sends her; the **one outage message drafted for her**
  when it's over.
- **The office card comes from Halley** (Expander): an admin prints it in one tap (Joy's number, the
  QR), and Halley offers a reprint when the details change.
- **Broken-state tests, part of every layer** (Blackout, developer): with the practice switch, an
  automated test per state (server 502, server hangs 60 s, AI 529, email refused, GitHub 401, disk
  full, phone offline, main bundle fails to load, runner killed), each asserting the person still gets
  a verdict, a way to tell someone, and a saved case that comes out the other side.
- **The outage window** (Blackout): taken from the earliest queued case's device time (corrected by
  clock offset) and the restart counter; the outage issue carries the snapshot taken after recovery,
  labeled as such, with restart counts and the outbox's history.

## 8. Getting an answer (M8)

Immediately: what Halley found, whether it was them (almost never), a workaround. Then the parcel
tracker moves on its own, and updates reach people in **their own channel** (in Halley, a badge on
the lifebuoy; owner: in Halley only, decision 9); Joy gets a copy for people like
Ruth. When fixed: plain words and **Try again**. If it won't be fixed soon: honestly, with the
workaround kept handy. Never "works as intended"; for odd usage, "Here's an easier way".


**From the concept review (round 1):** updates suit the channel (a short text-style line or an email);
a heartbeat after 5 quiet days; **Still happening?** a week later; the known-problems shelf means the
answer can arrive before a report is even needed; Joy hears before Ruth does; and the thank-you trail
("Your report helped fix this for 6 people").

## 9. What leaves the church (R11)

- **Two zones, one rule**: inside Halley everyone is trusted (admins see everything; people see
  their own case and replay with their words); leaving the church (GitHub) passes **one export gate**
  that keeps only allowlisted fields (IDs, codes, enums, numbers, route templates, our own stack
  frames, versions, durations), drops free text, and is tested with seeded names, emails, page
  text, and church setup values, plus a control case that must fail.
- **Pseudonyms**: "Reporter: Person #7 (volunteer, iPad)"; the issue says "Full story in Halley:
  case H-142", which the developer opens inside Halley.
- **Free text is ~~summarized,~~ never exported**: ~~the agent writes a non-personal technical summary,
  and the gate checks it against known names and emails~~ **(owner: decision 83: no technical summary;
  the gate checks Help's short sentences and the office's reason against known names and emails)**.
- **"What leaves" preview**: one line on the receipt ("Going to GitHub: steps, errors, a replay with
  the words grayed out. Staying in Halley: your words, your voice note."), tap for the exact text;
  for the developer, a preview of exactly what an issue will contain before automation is switched
  on. No consent ceremonies, logins, or captchas inside.


**From the concept review (round 1):**

- **Everything outward passes the one gate** (developer, Expander, Joy): issue title and body, labels,
  +1 comments, the agent's summary, `/ask` answers, "fixed" messages, the JSON bundle, the
  reproduction script (typed text replaced by placeholders), the masked replay, and the step strip.
  Joy's notes, email-in text, and anything forwarded go through it exactly like typed text. Log lines
  go field by field, never as raw lines (Ken).
- **Seeded tests on real-shaped fixtures** (Ken, developer, Expander): a page titled with a seeded name,
  an upload named after a seeded person, an error message containing a seeded email, a church
  member's name typed into a form; none may appear in the issue, the bundle, the replay, or the
  reproduction script.
- **Dry-run mode** (owner: not built; decision 20) (developer): watch exactly what would be sent before switching to live (§6).

## 10. Questions for the owner, with the panel's recommendations (answered: see Owner decisions)

Every reviewer answered these. Where the panel agrees, its recommendation is the default unless the
owner says otherwise; where it splits, both sides are given. Nothing is cut by any answer here.

| # | Question | Panel recommendation |
|---|---|---|
| 1 | **Name and voice.** What's on the button, and is the developer named? | Split. Button: **"Help"** (Imani, developer, Joy), **"Something's not right"** (Expander), **"I'm stuck"** (Ruth). "Halley Help" as the name. Developer: **by first name** inside the church (Joy, Imani, Expander, Ruth) or **"the developer"** (developer persona). |
| 2 | **Proactivity.** | Agreed: **pulse gently, never a pop-up**, and always file the quiet note. Half-finished drafts: **one nudge at the next visit** (Joy, Imani, Expander) vs. **not at first** (developer). |
| 3 | **Repairs.** Which, and do they open issues? | Agreed: **all of them**, with the rules in §2 (probe before and after, once per case, skip when upstream, cache clear keeps Help's store). Split: **one tap, no confirm** (Tomás) vs. **one confirm card for restarts** (Imani). A repair that worked **still folds into the issue** (developer, Expander, Blackout) vs. **only when a fingerprint matched** (Imani). |
| 4 | **Reproduction** in a throwaway draft with its own small allowance? | Agreed: **yes**, the draft deleted afterward; the result recorded as evidence. |
| 5 | **Replay.** | Agreed: low fidelity first, both medium options built in sequence; the full replay stays in Halley, the issue gets the masked step strip plus an admin-only link; Halley's fixed labels may show; unmasked viewing by **the person, Joy, and admins**. Split on order: **B first** (Ken, developer, Imani, Tomás) vs. **A first** (Expander). |
| 6 | **Recorder scope.** | Unanimous: **always on, kept on the device**, nothing sent unless Help is used or a case freezes at a failure. |
| 7 | **GitHub.** | Unanimous: **the same repository as the code**, one issue per fingerprint with +1 comments. |
| 8 | **When fully down**, may the phone go around the server? Whose number? | Unanimous: **yes**: a pre-filled text or email to Joy (words fine, it stays in the church); for admins and the developer also a pre-filled GitHub link carrying only the non-personal digest. **Joy's office number with office hours**, an out-of-hours fallback the owner picks, the developer as second contact. |
| 9 | **Notifications.** | Agreed: **in Halley plus email** for people who emailed in or chose it. Joy: every report on her board, a **daily digest** by email, copies for the people she looks after, and "fixed" before or with the reporter. |
| 10 | **Storage.** | Device: 10 minutes or 5 MB rolling, frozen cases 7 days. Server logs: **7 to 14 days**, capped (about 200 MB). Cases **90 days**, or until 30 days after the issue closes; replays 30 to 90 days. A **2 GB** cap for Help on the NAS, oldest replays evicted first, usage on the developer's board. |
| 11 | **Extras.** | Unanimous **yes** to the practice switch (with the automated broken-state tests), the weekly summary for Joy, and stuck moments becoming usability issues **only when repeated**, folded by fingerprint. |
| 12 | **Who writes "fixed"?** | Unanimous: **the agent drafts it from the fix; the developer approves with one tap**; Joy sees it at the same moment. |
| 13 | **"Do it for me" and the ghost hand vs. "never edits the website"** (new, Imani, Expander). May Help press a button that changes the site, or hand a finished request to the editor's assistant itself? | Imani recommends: Help may **point, prepare, and hand over** ("Open the editor with this ready"); the **person presses the last button**. |
| 14 | **"It knows the person"** (new, Imani). Say memories out loud ("Last month photos gave you trouble"), or only use them quietly to guess better? | Imani leans quiet; no one argued for loud. |
| 15 | **Shake to open** (new, Joy, Imani). On by default, or each person turns it on? | Both lean **opt-in**: a surprise screen frightens the people Help is meant to calm. |
| 16 | **One code said out loud** (new, Joy). One short code everywhere, the GitHub number for the developer only? | Joy and Blackout: **yes** (§1). |
| 17 | **Struggle from chat** (new, developer). May "the same question asked three times" read what people type to the assistant, inside the church only, never in an issue? | Developer: **yes**, inside only. |
| 18 | **The outside watchdog** (new, developer, Expander, Blackout). Is a watchdog that files with nobody reporting part of Help, or the parked uptime monitoring? | All three: keep it **only as "attach the outage to a report that exists"**; filing with nobody reporting is parked. |
| 19 | **The help receiver as a third container** (new, Blackout). | Blackout, Ken, Expander: **yes**; it's the one layer that survives the control plane being down. |
| 20 | **Dry run first** (new, developer). Start with issues composed but not sent? | Developer: **yes**, switch to live once trusted. |

## 11. Parked (raised, out of scope)

Update and release notices; rolling back a bad version; uptime monitoring and alerting outside a help
request; database backups; preview isolation of a throwaway reproduction draft (the reproduction
idea itself stays); publishing changes; any watchdog (decision 18); a separate help-receiver container (decision 19); notification emails and digests (decision 9); the agent reproducing problems itself (decision 4, not yet).
