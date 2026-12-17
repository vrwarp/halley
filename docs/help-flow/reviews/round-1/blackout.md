**Blackout, resilience engineer: concept review (phase 3)**

I checked my view against the current code: `docker-compose.prod.yml`, `packages/web/public/offline.html`, the service worker inside `packages/control-plane/src/proxy/preview-proxy.ts`, `packages/control-plane/src/log.ts`, `request-context.ts`, `ErrorBoundary.tsx` and `improvements/`. Facts that matter for "most things broken":
- There are only two containers. The control plane serves the app, the API and the static files. If it is down, nothing on Halley's address answers.
- The service worker only shows `offline.html` when the fetch *throws*. A 502 or 503 from the NAS's reverse proxy passes straight through.
- Server logs are an in-memory ring of 1,500 lines. They are lost on every restart or crash.
- `offline.html` says "You're offline… needs an internet connection". That is wrong whenever the phone is online and the server is down.
- Request ids already flow through the control plane, supervisor and runner.

### 1. Scores

| | Score | Why, from the broken-day view |
|---|---|---|
| R1 | 4 | The flight recorder and the case starting at the failure are right, but "enough information" isn't defined for each broken state. |
| R2 | 4 | The outbox and folding are good. What happens when the issue can't be opened for hours or days is still vague. |
| R3 | 4 | "Brief written after recovery" is good. Nothing yet says whether a brief written later is honest about what it couldn't see. |
| R4 | 4 | Goal inference needs the server's trail. On the device, the goal has to come from local evidence only. |
| R5 | 4 | The repairs are good, but nothing stops them looping or making things worse while the system is degraded. |
| R6 | 4 | The support lenses are good, but all of them live on the server. There are no lenses on the device for when the server is gone. |
| R7 | 5 | Guided cards plus a scripted brain is exactly what still works when the AI is down. |
| R8 | 3 | The layers are right, but several are assumed, not designed. Fixes are below. |
| R9 | 3 | Rolling log files are named, but today the logs live only in memory. Behaviour when the disk is full, during a crash loop, and against clock skew is missing. |
| R10 | 4 | Low fidelity survives an outage. Medium fidelity has no rule for "the recorder must never be what breaks the app". |
| R11 | 5 | One export gate, run on the server. Inside the church: trust people. |

### 2. What would raise each score

**R8: make every layer real.**
- **Precache the help bundle explicitly** with the service worker, as its own versioned entry next to `offline.html`. It must have no shared chunks with the main app, so it opens even when the main app's scripts fail to load. Test that it opens with the main bundle deleted from the cache.
- **Treat "the server answered, but wrong" as down.** Today only a thrown fetch counts.
  - On a navigation that returns 5xx, or HTML that isn't Halley's, serve the help offline page.
  - Give every Halley response a `X-Halley: 1` marker. Anything without it (a router or NAS error page) counts as "Halley can't reach home".
- **Rewrite `offline.html` into the layer-2 help page.** It should check one link at a time:
  - Phone online? (`navigator.onLine` plus a tiny no-cors fetch to a well-known site.)
  - Halley's address reachable?
  - Halley answering?

  Then it gives the plain verdict: "Your internet is fine. Halley's server isn't answering. That isn't your fault." After that come **Text Joy** (a pre-filled `sms:` link), **Copy report**, and **Save for later**. It must work with nothing but the cache.
- **Cover the preview tab too.** The service worker currently skips reserved paths and preview navigations, so a dead preview tab shows a blank page. It should show the same help page.
- **Help must fall to the layer below when it fails itself.** The lifebuoy's own error boundary drops to **Copy report / Text Joy**. A help crash is logged into the case as "help failed at step X".
- **Practice switch plus automated broken-state tests.** Each layer should have a test that runs in CI:
  - the server returns 502;
  - the server hangs for 60 seconds;
  - the AI returns 529;
  - email is refused;
  - GitHub returns 401;
  - the disk is full;
  - the phone is offline;
  - the main bundle fails to load.

  Each test asserts that the person still gets a verdict, a way to tell someone, and a saved case.

**R9: evidence that survives.**
- **Rolling log files** with a size cap. On a full disk, logging falls back to the memory ring and marks the case "server disk full: logs partial". Logging must never crash the process.
- **Crash-loop memory:** count restarts in a tiny file, so the snapshot can say "control plane restarted 6 times since 09:10".
- **Two clocks:** each device case records the device time and the offset it last saw from the server, so a timeline built after an outage lines up.
- **Device storage:**
  - call `navigator.storage.persist()`;
  - the recorder tolerates failing to write (private mode, quota full) and records "recorder unavailable" instead of throwing;
  - tell the developer when iPad Safari has evicted stored data ("device storage was cleared; the trail is partial").

**R1, R3: honest completeness per broken state.** The completeness meter should know what *can* be gathered right now. Example: "Server logs: will be added when Halley is back." When the server returns, the server attaches its snapshot for that time window. The brief marks each fact as **seen live** or **filled in afterwards**.

**R2: the reconnect storm.** When Halley comes back, 30 phones flush their waiting trays at once onto a server that is still recovering. Fix:
- phones send with random jitter (0 to 60 seconds);
- the server writes the files first, then folds by fingerprint and outage window;
- the agent writes **one** brief per fold, not 30, so the AI allowance and GitHub's rate limits survive.

The GitHub outbox should also show the developer "Outbox: 4 waiting, GitHub said 401 (token expired)". That is a support fact, not a monitoring alert.

**R5: safe repairs while degraded.**
- Each repair runs at most once per case.
- Each repair is skipped when the lights show the cause is upstream. For example, don't restart the preview when the supervisor is down; say "the part that runs previews is down; restarting won't help".
- **"Clear this phone's app cache" must keep Help's own store** (the waiting tray, the flight recorder and the rescued text). Otherwise the repair destroys the evidence and the unsent reports.

**R6: support lenses on the device.** When the server is gone, the device still knows the last successful contact ("last heard from Halley 09:12"), recent request failures and their status codes, the live-connection drop time, and storage and memory pressure. Show these in "What I know so far".

**R10: the recorder must never be the incident.**
- It gets a strict CPU and memory budget.
- It switches itself off under memory pressure or when frames stall, and records that it did.
- It has an admin kill switch.
- The low-fidelity step strip is always kept. The medium-fidelity layer is the one that sheds load first.

**R4:** On the device, the goal comes from the route template, the last control tapped and the draft id. The goal card works offline and is confirmed with one tap.

### 3. Ideas lost or weakened in the synthesis
- **"The server answered, but wrong" counting as down.** It is implied by "is it just you?" but not designed. It is the most common real NAS failure.
- **The disk-full case.** The intake writing files first is exactly what fails when the disk is full.
- **The reconnect storm, and folding before any AI work.**
- **Help reporting its own failure.**
- **The broken-state tests in CI.** The practice switch is only an owner question. The automated version should be part of building every layer, not optional.
- **Reference codes made on the device.** `HLP-7K2Q` has to be created offline, with no 0/O or 1/I, and must mean something before upload: it should encode the date and a device short id. Then Joy, told the code on the phone, can match it later through email intake or the waiting tray.

### 4. Walking the moments
- **M1 Stuck:** fine. It relies on the server only for the lenses.
- **M2 Broken:** fine if the error card is in the help bundle, not the main app. Today `ErrorBoundary` shows the raw `error.message` and "Something went wrong", so this needs replacing.
- **M3 Most things broken:** this is where it still fails me.
  - A NAS 502 page skips the offline fallback.
  - The offline page blames the person's internet.
  - The preview tab shows nothing.
  - On iPhone there is no Background Sync, so the waiting tray sends only when Halley is next opened. Say that honestly ("I'll send this next time you open Halley"), and offer **Text Joy** now.
  - If sign-in has expired while the server is down, the phone must still file, using the last known identity cached on the device, and confirm it later.
- **M4 Walking alongside:** works on the scripted brain. It needs the device lenses and the rule that repairs are skipped when the cause is upstream.
- **M5 Giving feedback:** "Here's what I'll send" must show what is waiting, and the expected send time, while offline.
- **M6 Gathering instrumentation:** has gaps for logs lost to a crash, a full disk and evicted device storage. Fixes are above.
- **M7 The developer:** an outage folds into one issue. The issue needs the snapshot taken *after* recovery, labelled as such, plus restart counts and the outbox's history.
- **M8 Getting an answer:** "Halley was down 9:10 to 9:40" needs the server to know the outage window. Take it from the earliest queued case's device time (corrected for clock offset) and the restart counter.

### 5. Answers to the owner questions
- **Q3 Actions:** yes to restarting the preview or workspace, retrying a save, resending email and retrying GitHub, with the once-per-case and skip-when-upstream rules. Clearing the app cache only if it keeps Help's store. Repairs that worked still go into the issue, folded.
- **Q6 Recorder:** always on, kept on the device. A recorder that only starts when Help opens has nothing to show for M2 and M3.
- **Q7 Watchdog:** only file when someone reported or a case is queued. Filing with nobody reporting drifts into uptime monitoring, which the charter puts out of scope (see Parked).
- **Q8 When fully down:** yes, go around the server:
  - volunteers get a pre-filled text or email to Joy (inside the church, so words are fine);
  - admins and the developer also get a pre-filled GitHub issue link carrying only the non-personal digest;
  - the full case follows when the server is back.

  Put Joy's number on the offline page and the office card, set by an admin and cached with the help bundle.
- **Q10 Storage:**
  - the device keeps 10 minutes rolling and frozen cases for 7 days;
  - server log files are capped, for example 200 MB rolling;
  - replays inside the church are kept 90 days after close, matching the current attachment retention;
  - disk use is shown on the developer's board.
- **Q11 Extras:**
  - **Help receiver:** yes, as a tiny third container that only writes case files to its own volume. The control plane imports them. It keeps accepting reports when the control plane crash-loops, and still answers when the main data disk is full.
  - **Practice switch:** yes, plus the CI tests.
- **Q9 Notifications:** in Halley and by email, so the "fixed" message still reaches people who only email in.

### 6. Questions instead of cuts
- **Should "Clear this phone's app cache" exist at all?** It is the one repair that can destroy unsent reports and the flight recorder. I would keep it only in the form that preserves Help's store.
- **Should a separate help receiver be a third container?** It adds a moving part to a two-container install, but it is the only layer that survives the control plane being down. I recommend yes.

### Parked
- The watchdog filing issues with nobody reporting is uptime monitoring; that is out of scope.
