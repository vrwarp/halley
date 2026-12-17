**Ken, observability engineer: concept review (phase 3)**

I read the code in the worktree (`packages/control-plane/src/request-context.ts`, `packages/control-plane/src/log.ts`, `packages/control-plane/src/index.ts`, `packages/workspace-runner/src/log.ts`, `packages/web/src/api.ts`, `packages/web/public/offline.html`) so this review is tied to what exists today. I modified nothing.

**What the code shows, in short**
- The server side of "one id from tap to log line" mostly exists. The control plane takes or makes an `X-Request-Id`, sends it back on the response, and passes it and `X-Halley-Run-Id` on to the supervisor and runner. Both stamp it on every JSON log line.
- The browser side does not exist. `packages/web/src/api.ts` never creates or keeps a request id, and live-connection messages carry none. Today the trace starts at the server, not at the tap.
- Server logs live only in memory: the last 1,500 lines per process (`recentLogLines()`), with credentials blanked. A crash or restart loses exactly the evidence we want.
- Log lines are not safe to export as they are. `msg`, `err.message` and `err.stack` are free text and can hold page titles, file names or what someone typed. Blanking secrets is not an allowlist. The concept's "log excerpt" in the issue would break the privacy rule unless it goes through the gate field by field.

## 1. Scores (R1 to R11)

| # | Score | One line |
|---|---|---|
| R1 | 4 | The flight recorder plus "a case starts at the failure" is the right model. It falls short because the browser half of the evidence (request ids, live-connection events) isn't specified as a schema. |
| R2 | 4 | Opening, folding by fingerprint, the outbox and two-way tracking are strong. The fingerprint definition is too loose to fold reliably. |
| R3 | 4 | The developer brief, with confidence levels linked to log lines, is excellent. It needs the evidence to be machine-checkable, not just prose. |
| R4 | 4 | Goal inference from the trail works only if the trail records meaning: Halley's action names, not just taps by element role. |
| R5 | 4 | Repairs that check themselves afterwards are good. Each repair needs its own recorded before and after evidence. |
| R6 | 4 | The support lenses are right. They need a defined read-only snapshot contract per component, so the lights can't hang on a broken part. |
| R7 | 5 | "The lights" and "Try it while I watch" are exactly instrumentation-led guidance. |
| R8 | 3 | The layers are right, but the evidence itself doesn't yet survive: server logs are memory-only today, and nothing says how the device recorder survives a crashed tab or a crashed recorder. |
| R9 | 3 | The ideas are right. The browser end of the id, durable server logs and an exportable log format don't exist yet. |
| R10 | 4 | Both medium-fidelity options are kept, which is good. What's missing: a shared event schema that low and medium fidelity both use, and a clock-sync rule so the browser and server scrubbers line up. |
| R11 | 4 | One export gate with seeded tests is right. Logs must be exported as allowlisted structured fields, never as raw lines. |

## 2. What would raise each score

**R1, R9 (browser end of the trace)**
- The web app creates a `X-Request-Id` for every call (`b-<session>-<counter>`) and writes `{requestId, route template, method, status, ms, server-echoed id}` into the recorder.
- Every live-connection message gets a `msgId`, and the server logs it.
- Each assistant run id goes into the recorder when the run starts.
- With these, "tap Publish → POST /publish → runner exit 137" can actually be stitched together. Today it can't.

**R8, R9 (durable server evidence)**
- Every process writes rolling JSONL files on disk (for example 5 × 10 MB per component) next to the in-memory ring.
- Fatal handlers make a synchronous last-gasp write.
- The supervisor writes a crash note whenever a runner exits: exit code or signal, last 50 lines, in-flight request ids.
- The incident snapshot reads these files, not the ring, so it still works after a restart.

**R9, R11 (logs that can leave the church)**
- Add a structured `code` field (for example `PREVIEW_READY_TIMEOUT`) and typed numeric and id fields to the log lines that matter.
- The GitHub issue carries only `{ts, component, level, code, requestId, runId, durations, status}` plus normalised stack frames from our own files.
- `msg` and `err.message` stay in the in-church case.
- Add a lint or test that fails when a new `log('error', …)` has no `code`.

**R2 (fingerprint)**
- Define it precisely: `code` (or error name) + the top 3 Halley stack frames, normalised (no line numbers, hashed file path) + route template + failing step name.
- Version the definition, so a change to the fingerprint doesn't silently split a group.
- Every issue shows the fingerprint hash so the developer can search on it.

**R4 (meaningful trail)**
- Record Halley's own action names at the point of intent (`publish.start`, `image.replace.open`, `draft.save.retry`), not just "button tapped".
- This is cheap, non-personal, and it gives the agent a goal to infer.

**R5 (checked repairs)**
- Every repair records a **probe before** and a **probe after** (for example, preview readiness probe: fail 40 s → ok 1.2 s).
- The brief says "Restart preview: fixed it (probe ok)" rather than "tried restart".

**R6 (support lenses)**
- Each component exposes one read-only `GET /support/snapshot` with a 2-second timeout and a fixed shape.
- The lights show "no answer in 2 s" as its own state, separate from "down". A missing answer is evidence too.

**R10 (replay)**
- One **event log schema** that feeds the step strip, the storyboard and both medium-fidelity options, so low fidelity always exists when medium fails.
- Record the server's clock offset on every response (`Date` header vs `performance.now`), so the joined scrubber is accurate to tens of milliseconds, not seconds.
- Recorder overhead budget: under 2% CPU, ring capped at about 5 MB. A recorder error turns itself off and files its own "recorder failed" event; it must never break the page.

**R11 (testing the gate)**
- Also run the gate on real anonymised fixtures: a canary page titled with a seeded name, an upload named after a seeded person, an error whose message contains a seeded email.
- Assert that none of them reach the issue body, the JSON bundle or the replay.

## 3. Ideas the synthesis lost or weakened
- **Recorder self-protection** is gone: the recorder must never be the thing that breaks the page (overhead budget, self-disable, its own health line on the lights).
- **Sampling of "silent failures"** is missing: background retries can flood the ring. Keep counts plus the first and last instance, not every one.
- **The server's own case clock.** The incident snapshot's "±2 to 5 minutes" should key off the request ids in the case first, and fall back to the time window only when there are none. As written it's time-only, which pulls in other people's noise.
- **Log levels on demand.** "Try it while I watch" should also turn on debug logging *on the server* for that session's request ids for 2 minutes, not only high-detail capture in the browser. That is the real payoff of the moment.

## 4. Walking M1 to M8 as Ken
- **M1 Stuck:** fails if the trail has only taps by element role. The intent events from section 2 are needed.
- **M2 Broken:** fails today at the first hop. There is no browser request id, so the timeline starts at the server.
- **M3 Most broken:**
  - Server down: device evidence survives, but nothing says the recorder stays alive through a dead main bundle. The recorder must live in the small separate help bundle, or in a Service Worker that keeps request records.
  - Server restarted: memory-only logs mean the snapshot is empty. Disk logs and crash notes fix this.
- **M4 Walking alongside:** the lights need per-component timeouts or they hang exactly when needed.
- **M5 Giving feedback:** fine, as long as the brief's evidence links resolve to fields in the bundle, not prose.
- **M6 Gathering instrumentation:** missing the size budget numbers. Suggest a core case of 50 KB or less first, the full recorder and replay later.
- **M7 Developer:** the bundle needs a versioned schema (`case.schemaVersion`) so `pnpm repro --case N` keeps working as Halley changes. Fingerprint as defined in section 2.
- **M8 Answer:** "confirmed fixed" needs the fingerprint version and the fix commit recorded, so a "returned" signal isn't a false alarm from a fingerprint change.

## 5. Owner questions I have a view on
- **Q5 Replay:** build the shared event schema and the step strip first, then **option B (rebuilt from state)** before A. It is non-personal by construction, while A relies on masking everything correctly. Keep the full replay in Halley and attach a masked step strip to the issue. Yes to Halley's own fixed labels.
- **Q6 Recorder scope:** **always on, on the device**, with the overhead budget and self-disable. Evidence from before the failure is the whole point.
- **Q7 GitHub:** use the same repository as the code, so linked pull requests and closing work natively. One issue per fingerprint with +1 comments carrying new evidence only.
- **Q10 Storage:** on device, 10 minutes or 5 MB. Server logs about 7 days of rolling files. Cases and replays 90 days, or until 30 days after the issue closes. Cap help storage on the NAS (say 2 GB) and evict the oldest replays first.
- **Q11 Extras:** yes to a tiny separate help receiver that writes files first, and to the practice switch. It is the only way to test that the instrumentation survives each broken state.
- **Q4 Reproduction:** yes, with its own small allowance. Record whether reproduction succeeded as an evidence field.

## 6. Things to cut (questions for the owner only)
- **"Clear this phone's app cache" as a repair.** Question for the owner: should this be allowed *only after* the case's device evidence has been uploaded or saved, since clearing it first destroys the recorder's evidence? I'm not proposing removing it, only ordering it.
- I propose no other cuts.
