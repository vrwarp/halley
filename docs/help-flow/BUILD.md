# Halley Help: build notes

How each slice was built, and the APIs later slices build on. The concept is in `CONCEPT.md`; the
owner's requirements are in `CHARTER.md`.

## Slice 1: evidence

The foundations: one event format, reference codes, the browser end of the trace, the flight
recorder with frozen cases, durable server logs with crash notes and restart counts, log codes, and
the server-side evidence collector. No Help UI yet.

### Shared event format (`packages/shared/src/help-events.ts`, exported from `@halley/shared`)

- `HELP_EVENT_SCHEMA_VERSION` (`1`); every event carries `v`, `t` (device epoch ms) and `seq`.
- `HelpEventSchema` (Zod, discriminated on `kind`) and the type `HelpEvent`. Kinds:
  `screen`, `intent`, `tap`, `request`, `live_message`, `live_connection`, `preview_load`, `assistant_run`,
  `error`, `freeze`, `console_error`, `service_worker`, `network`, `device`, `recorder`, `repeat`.
- **Two zones by construction.** Top-level fields only accept ids, codes, enums, numbers, route
  templates, fixed labels and normalized stack frames (patterns and enums, objects are strict).
  Free text may only live in the optional `inside` object (`message`, `stack`, `path`, `detail`).
  `toExportableEvent(ev)` drops `inside` and re-checks against `ExportableHelpEventSchema`
  (strict, no `inside` allowed); it returns `null` if anything would not pass. The export gate
  (a later slice) should use it.
- Helpers: `parseHelpEvent`, `routeTemplate(path)` (literal words only from `HALLEY_ROUTE_WORDS`,
  everything else `:x`; `/p/<id>/…` becomes `/p/:x/*`; query dropped), `normalizeStack(stack)`
  (Halley's own frames as `{file, line, col, fn}`, e.g., `assets/index-Ab12.js` or
  `control-plane/dist/routes/publish.js`; anything else one `<external>` frame).
  `control-plane/test/help-route-words.test.ts` fails when a new route word is missing.
- `FrozenCaseSchema` / `FrozenCase`: `{v, code, createdAt, expiresAt, deviceId, trigger, events}`.
  Trigger kinds: `http_5xx`, `network_error`, `request_hanging`, `error_boundary`,
  `unhandled_rejection`, `window_error`, `manual`; with `requestId`, `route`, `method`, `status`,
  `name`, `action` (the intent in progress).

### Reference codes (`packages/shared/src/reference-code.ts`)

Format `HLP-DDDN-NRRC`, e.g., `HLP-7K2Q-M4XA`: `DDD` the UTC day since 2025-01-01 (base 24, good
until 2062), `NN` the device's short id, `RR` randomness, `C` a Luhn mod-24 check character
(catches every single wrong character). Alphabet `23456789ACDEFHJKMNPRTWXY` (no 0/O, 1/I/L, B/8,
S/5, Z/2, G/6, Q, U/V). Made on the device, offline; the device never repeats a code it made
(it passes its codes as `taken`). Two devices collide only with the same device id, day and both
random characters (about 1 in 330,000 per pair of codes made that day).

- `makeReferenceCode({atMs, deviceId, random?, taken?})`, `newReferenceDeviceId()`,
  `isReferenceDeviceId(id)`.
- `normalizeReferenceCode(input)`: forgiving reader (case, spaces, dashes, prefix optional;
  spoken B/S/Z/G read as 8/5/2/6); `null` when invalid.
- `parseReferenceCode(input)`: `{day: 'YYYY-MM-DD', deviceId, random}` or `null`.

### The browser end of the trace (web)

- `packages/web/src/help/traced-fetch.ts`: `tracedFetch(input, init, {intent?, expectFailures?})`
  behaves exactly like `fetch`, and adds `X-Request-Id: b-<session>-<counter>`. It records a
  `request` event with the echoed id, the server time (`X-Halley-Time`, ms, else `Date`) and
  `clockOffsetMs = serverTime - (sentAt + ms/2)`. A 5xx, a network error, or no answer after 30 s
  (`outcome: 'hanging'`) freezes a case unless `expectFailures`. Used by `api.ts`,
  `improvements/api.ts` and the preview health poll (`expectFailures`).
- Intents: `help/intents.ts` names requests by method and route (`POST /api/sessions/:x/publish`
  → `publish.start`, `page.create`, `image.upload`, `draft.sync`, `change.undo`, …), linked to
  their request id. UI intents: `useIntentOnMount('publish.open' | 'proposal.open' |
  'page.create.open' | 'report.open')` in the dialogs; live messages in `help/live-trace.ts`
  (`assistant.send`, `assistant.stop`, `assistant.continue`, `assistant.cancel_queued`,
  `checks.fix_now`, `checks.hold`). `recorder.recentIntent()` gives the one in progress.
- Live connection: every client message gets `msgId` (`m-<session>-<counter>`,
  `ClientMessageIdSchema` in `protocol.ts`). The control plane logs `WS_BROWSER_MESSAGE`
  (`msgId`, also as `requestId`, `type`, and for a submit its `requestId` as `runId`; never the
  text). The runner handles each message inside a log context (`requestId = msgId`,
  `runId = submit's requestId`), so the assistant turn's lines carry the run id.
- Assistant runs: `createAssistantRunTracker` records `assistant_run` start/end with
  `runId` = the `submit_input` `requestId`, and the outcome (`ok`, `error`, `aborted`).
- Control plane: honors a well-formed incoming `X-Request-Id` (`resolveRequestId`), echoes it,
  and sends `X-Halley-Time` on every response (`control-plane/test/help-trace.test.ts`).

### Flight recorder (`packages/web/src/help/`)

- `recorder.ts`: `FlightRecorder`; `instance.ts`: `getRecorder()` (the page's one recorder; a
  never-started memory one before installation); `instrument.ts`: `installHelpRecorder()` (called
  in `main.tsx`), `recordError(err, source)`, `recordScreen(screen, routeTemplate)`.
- Storage (`recorder-store.ts`): IndexedDB database `halley-help` (stores `events` with index
  `t`, `cases` keyed by code, `meta`), or `MemoryRecorderStore`.
- Limits (`RECORDER_LIMITS`, overridable per instance): window 10 min, ~5 MB, frozen cases 7 days
  (max 30, each up to 512 KB of the newest events, one per failure kind/route/status a minute), hanging 30 s, freeze 2 s, overhead budget
  2% of wall time per 10 s, 5 own errors, 5 freezes a minute, heap 90%, flush every 1 s, a
  repeated failure summarized after 30 s quiet.
- API for later slices:
  - `record(input)`, `recordIntent(action, ref?)`, `recentIntent()`,
    `nextRequestId()`, `nextMessageId()`.
  - `snapshot()` → `{takenAt, deviceId, events, status}` (the last 10 minutes).
  - `freezeCase(trigger)` → `FrozenCase | null`; `listFrozenCases()` (newest first, expired ones
    dropped), `getFrozenCase(code)`, `discardFrozenCase(code)`.
  - `status()` → `{state: 'on'|'memory_only'|'off', storage, storageReason
    ('indexeddb_unavailable'|'quota_exceeded'), offReason, persisted, evicted, events, approxBytes,
    dropped, overhead, frozenCases}`; `subscribe(fn)` for changes. `storage === 'memory'` is the
    "I can't keep notes on this device" state; `evicted` says the browser wiped the trail.
  - `applyServerSwitch(enabled)`: the admin kill switch, from `helpRecorder` in `/api/auth/me`
    (`HALLEY_HELP_RECORDER=off`), remembered on the device.
- What it records: screens (`appRouteTemplate` in `lib/app-route.ts`), taps (role plus
  `data-help-id` / `data-testid` only; a press on a disabled control too), intents, requests, live
  messages and connection open/drop/reconnect, assistant runs, errors (window, unhandled
  rejection, error boundary; message and stack inside-only), freezes (long tasks, or a stalled
  heartbeat), `console.error` (text inside-only), Service Worker events, network changes, device
  facts (coarse OS/browser/class from the user agent, screen, memory, cores, standalone, device
  id, persisted storage).
- Self-protection: never throws into the page; turns itself off (with a `recorder` event saying
  why) past the overhead budget, under memory pressure, on stalled frames or after its own
  errors; samples repeated silent failures (first in full, then the last in full plus a `repeat`
  `{key, count, firstT, lastT}`); asks `navigator.storage.persist()` (not in Firefox, which would
  ask the person); falls back to memory when IndexedDB fails or fills up.
- Tests: `help/*.test.ts` (fake-indexeddb, fake clocks).

### Durable server evidence (`packages/shared/src/log-files.ts`, `@halley/shared/log-files`, Node only)

Layout under the log directory:

```
<dir>/control-plane/<startIso>-<pid>-<n>.jsonl   rolling JSONL, newest last
<dir>/supervisor/…                               the supervisor's own lines
<dir>/runner/…                                   every runner's lines (written by the supervisor; each has sessionId)
<dir>/crash-notes/<atIso>-<component>-<id>.json  {v, at, component, id, exitCode, signal, oom, uptimeMs, inFlightRequestIds, lastLines (50)}
<dir>/restarts/<component>.json                  {component, count, since, starts[]}
```

- `RollingLogFile({dir, component, retention?, flushMs?})`: `append(line)` (buffered, credentials
  blanked), `flushSync()` (the last gasp), `status()` (`partial`, `droppedLines`, `lastError`),
  `recentLines()` (memory ring), `setRetention()`. On a write error lines stay in memory, the
  writer is `partial`, it retries after 30 s and writes a `LOG_GAP` line (`dropped`, `gapFrom`)
  first when it can write again. Never throws.
- `pruneLogDir`, `logRetentionFromEnv` (`HALLEY_LOG_FILE_MB` 10, `HALLEY_LOG_FILES` 5,
  `HALLEY_LOG_RETENTION_DAYS` 14, `HALLEY_LOG_TOTAL_MB` 200), `DEFAULT_LOG_RETENTION`.
  Decision 10 makes retention an admin setting: a later slice can call `setLogRetention()`
  (control plane `log.ts`) / `RollingLogFile.setRetention()`.
- `writeCrashNote`, `readCrashNotes`, `recordProcessStart`, `readRestartRecord`,
  `restartsBetween`, `listLogFiles`.
- Control plane (`log.ts`): `startLogFiles(dir)` at start (`HALLEY_LOG_DIR`, default
  `<DATA_DIR>/logs`; `config.logDir`, `resolveLogDir(config)`), `logFilesStatus()`,
  `flushLogsSync()`, `writeOwnCrashNote()` in the uncaught-exception handler (with the request
  ids in flight from `request-context.ts`). A local supervisor that dies unexpectedly gets a crash
  note from `workspace-host-driver.ts`, which passes `HALLEY_LOG_DIR` to it.
- Workspace runner package (`log.ts`): the same for the supervisor (`startLogFiles(dir,
  'supervisor')`; default `<WORKSPACES_DIR>/logs`). The supervisor writes runner output to
  `runner/` (JSON lines as they are, other lines wrapped with `stream`) and a crash note on every
  unexpected runner exit (`writeRunnerCrashNote`; in-flight ids from the runner's fatal line, else
  the request ids in its last minute of lines). The runner's fatal line names its in-flight ids.
- Docker: both Compose files mount `/logs` in **both** containers (`halley-logs:/logs` in
  `docker-compose.yml`; updated to bind mount `./logs:/logs` in `docker-compose.prod.yml`) and
  set `HALLEY_LOG_DIR=/logs`; the entrypoints create and own it. The collector in the control
  plane therefore reads the supervisor's and runners' files too.

### Structured log codes

- Every server error line has a `code` (written right after `level`), e.g.,
  `PUBLISH_FAILED`, `SESSION_START_FAILED`, `RUNNER_EXITED_UNEXPECTEDLY`, `LOG_GAP`.
  Numbers and ids are typed fields (`exitCode`, `durationMs`, `requestId`, `runId`).
- `scripts/check-log-codes.mjs` (`pnpm check:log-codes`, run first in `pnpm test`) fails when a
  `logger.error(…)` / `log('error', …)` in the control plane or workspace runner has no code;
  `scripts/log-codes-detect.test.mjs` tests the detector.

### Evidence collector (`packages/control-plane/src/help/evidence.ts`)

- `collectEvidence(logDir, {requestIds?, runIds?, msgIds?, window?, maxLines?}, {writerStatus?})`
  → `{matchedBy: 'ids'|'time_window'|'none', span, lines, crashNotes, restarts, partial,
  truncated, filesRead}`. Matches by ids first, follows the run ids those lines name (a publish
  run started by a request), and falls back to the time window only when nothing matched. Reads
  files only, so it works after a restart. `partial` lists `LOG_GAP`s in the span and failing
  writers. `restarts[component]` = `{starts, since, restartsInWindow, lastStart}`.
- `toExportableLogLine(line)` → `{ts, component, level, code?, requestId?, runId?, durations?
  (…Ms fields), status?, errName?, errCode?, frames?}`; `toExportableCrashNote(note)` → codes,
  numbers, request ids and the exportable form of its JSON lines. `msg`, `err.message`, paths
  and names never appear.
- Tests: `control-plane/test/help-evidence.test.ts`, `log-files.test.ts`; runner side
  `workspace-runner/test/durable-logs.test.ts`.

### Readings and open points

- Run ids: an assistant run's id is the `requestId` the composer already gives `submit_input`;
  publish runs keep their server-made `runId`, which the collector follows from the request.
- Frozen cases expire after 7 days (decision 10) rather than the concept's earlier "a day".
- The recorder's own status line on "the lights" and its "I can't keep notes on this device"
  wording belong to the Help UI slice; `status()` provides the state.
- `X-Halley: 1` on every response (concept §7) is left to the broken-days slice.

## Slice 2: Help itself

Help cases on the server (replacing the reports), the Help button and sheet, the data-driven card
engine with the scripted brain, the lights, the error card, disabled controls that explain
themselves, struggle detection and nudges, My help and a basic admin list. Voice: `VOICE.md`.

### Shared API (`packages/shared/src/help-api.ts`, `help-situations.ts`)

- Base `HELP_API_BASE = '/api/help'`. Moments `HELP_MOMENTS` (`stuck | broken | most_broken |
  idea`), sources `HELP_SOURCES` (`button`, `error_card`, `long_press`, `mini_button`,
  `disabled`, `struggle`, `nudge`, `menu`, `email`, `on_behalf`, `migrated`), stages
  `HELP_STAGES` (`received → understood → sent → working → fixed → told`, labels in
  `HELP_STAGE_LABELS`). Only `received` is set in this slice; slice 4 moves the others (each with
  its trigger, concept §6).
- `CreateHelpCaseRequestSchema` (`code`, `moment`, `source`, `situation?`, `subject?`,
  `sessionId?`, `route?`, `evidence: {frozenCase?, snapshot?}` validated with the slice-1 event
  schema, `answers[]`, `goal?`, `words?`, `lights?`, `sentByPerson?`, editors: `onBehalfOf?`,
  `inboundEmailId?`), `EnrichHelpCaseRequestSchema` (the same, later: answers, events, goal,
  words, lights, moment, situation, sentByPerson). `HelpAnswer` = `{card, answer, label, at,
  typed?}` (ids are exportable codes; `label`/`typed` are inside-only text).
- Views: `HelpCase` (list), `HelpCaseDetail` (+ answers, goal, subject, words, lights, route,
  `device: {events, trigger, recorder}`, `server: HelpServerEvidenceSummary`, `thread`).
- Lenses: `HELP_SERVER_LENSES` (`health`, `draft`, `preview`, `assistant`, `email`, `github`,
  `recent-errors`), `HELP_CHAIN_LENSES` (`phone → server → draft → preview → assistant → email →
  github`), `LENS_STATES` (`ok | degraded | down | no_answer | not_applicable | unknown`),
  `HELP_LENS_TIMEOUT_MS` (2000), `HelpLensResult` (`{lens, state, code, ms, checkedAt, facts}`,
  facts are numbers/codes/short ids), `HelpLights` (what a case keeps), `HelpAssistantChatLens`.
- `HelpAllowance` (`assistant` and `help`, each `{capped, spentTodayUsd, dailyCapUsd,
  resetsAt}`), `HelpSettings` (`helpDailyCapUsd`, `developerName`), `HelpStatus`
  (`signedIn`, `role`, `developerName`), quiet notes `HelpStuckNoteRequest` / `HelpStuckNote`
  (`kind` from `HELP_STRUGGLE_KINDS`, `route`, `helpId`: codes only).
- `HELP_SITUATIONS` (24 ids → plain title + moment) with `helpSituationTitle(id)`; add a
  situation here first, then its tree on the device.

### Control plane (`packages/control-plane/src/help/`, `routes/help.ts`)

- Migration **18** (`help/schema.ts`): tables `help_cases`, `help_case_messages`,
  `help_stuck_notes`, `help_spend`; every old report became a case (source `migrated`, a code
  made from its date with device id `MM`), report messages moved to `help_case_messages`, the
  `improvement_*` tables and `improvements.*` settings were dropped. `help/legacy-improvements-schema.ts`
  only keeps migration 14 runnable. `HALLEY_IMPROVEMENTS` is no longer read
  (`retiredSettingsWarnings` logs a warning while it is set).
- **File first** (`case-files.ts`, decision 19): `<DATA_DIR>/help/cases/<code>/intake.jsonl`,
  append-only lines `{v:1, seq, op: 'create'|'enrich', at, by, body}`, fsync'd before the
  database row; `server-evidence.json` holds the full `collectEvidence` result.
  `HelpService.recover()` (run at start) applies lines the database never saw (`intake_seq`);
  torn last lines are skipped, the next write starts on a fresh line.
- `HelpService` (`ctx.help`, also returned by `createControlPlane`): `createCase(body, user)`
  (a known code adds to the case; someone else's code is a 409), `enrichCase(row, body, user)`,
  `collectServerEvidence(code)` (by the case's request/message/run ids, else ±5 min; runs after
  intake and again when events arrive), `lens(name, {user, sessionId})`, `allowance(user)`,
  `canSpendHelpAllowance(estimateUsd)` / `recordHelpSpend(costUsd)` (**Help's own daily AI
  allowance**, default $0.50, admin setting; slice 3's agent must call these, never the editing
  spend), `settings()` / `updateSettings()`, `developerName()` ("the developer" unless set),
  views `toCase` / `toDetail` / `listMine` / `listAll` / `stuckNotes`, `store` (`HelpStore`:
  `getCaseByCode`, `updateCase` (use it to move `stage`), `addMessage`, …).
- Lenses (`lenses.ts`, `runServerLens`): each source has 2 s on the server; `no_answer` is its own
  state. `health` (db ping + supervisor readiness + log writer), `draft` (session status, crash
  record, boot progress), `preview` (`isSessionAstroReady`), `assistant` (the person's spend +
  `help/outcomes.ts`: the AI provider's last answers through the proxy), `email`
  (`EmailService.status()`), `github` (`help/outcomes.ts`: the GitHub client's last answers;
  401/403 → `token_rejected`), `recent-errors` (other people's cases in the last hour by
  situation). `noteServiceOutcome('ai'|'github', status)` is called from the LLM proxy and
  `GitHubService.request`.
- Routes under `/api/help`: `GET /status`; `POST /cases` (also signed out: 30 anonymous intake
  steps per 10 minutes in total); `POST /cases/:code/enrich` (the code is the key for signed-out
  cases); `GET /cases[?scope=all]` (all: editors/admins); `GET /cases/:id|:code`;
  `POST /cases/:id/messages`; `GET /lens/:name[?session=]` (signed out: only `health`, the rest
  answer `not_applicable` / `signed_out`); `GET /lens/assistant-chat?session=`
  (what the person typed to the assistant, read-only, decision 17); `GET /allowance`;
  `GET|PUT /settings` (admins); `POST /notes`, `GET /notes` (editors/admins);
  `GET /inbound-emails` (editors/admins). Intake bodies may be 8 MB.
- Email intake: editors and admins file a case for someone who emailed in (`source: 'email'`,
  `inboundEmailId`, `onBehalfOf`); the case has no `person`, `filedBy` is the editor.
- No new-case emails (decision 9). Tests: `control-plane/test/help-cases.test.ts`.

### Web (`packages/web/src/help/`)

- `HelpProvider` (in `main.tsx`, **above** the app's `ErrorBoundary`, with its own boundary):
  `useHelp()` → `{open(req), close, isOpen, setPlace, place, status, setNavigator}`;
  `useHelpPlace({screen, route, sessionId, signedIn, drafts, userId})` from each screen (App does
  it). `HelpOpenRequest` = `{source, code?, frozen?, subject?, disabled?, situation?, retry?,
  workSaved?}`. It renders the **Help** tab (left edge, `data-testid="help-button"`), the pulse
  (`data-help-pulse`, "Looks fiddly. Want a hand?"), the one-time draft nudge, the long-press
  bubble ("This isn't working") and the sheet.
- Card engine (`engine/`): cards are data (`CardDef`: `line`, `more`, `reassure`, `answers`,
  `guess`, `elseNext`, `notSureNext`, `typing`, `useful`, `special`, `first`); `AnswerDef`
  (`next`, `situation`, `send`, `close`, `useful`, `act`, `goal`, `moment`, `useCase`, `words`
  for typed matching). `CardSource` = `{card(id, ctx), start(ctx), situationStart(sit, ctx)}`;
  **slice 3 plugs the AI agent in as another `CardSource`** (or one that wraps `scriptedBrain` and
  falls back to it), and can pass it to `HelpSheet` (`brain` prop). `startEngine` / `step` are
  pure; effects: `file`, `enrich`, `act`, `use_case`, `close`. The engine adds "I'm not sure" to
  every card and "No, something else" to guesses, handles Send now / Skip / Tell me more /
  Walk me through it, the typing side door (`typed` → reflect card → `reflect_yes`), corrections
  of "What I know so far" (`correct`), and counts taps (`usefulAtTap`). Filing: at open when
  `filesOnOpen(ctx)` (a frozen case, an error card or a mini-button), else after the first answer.
  `HelpCtx` carries `code`, `frozen`, `recent`, `matched`, `situation`, `lights`, `allowance`,
  `disabled`, `subject`, `action`, `developer`, … (`engine/types.ts`). `knownSoFar()` builds the
  plain facts.
- Scripted brain (`brain/`): `cards.ts` (the rhythm cards `hoping`, `happened.*`, `areas`,
  `guess_goal`, `recent`, the short path `short` / `short.try`, `disabled`, `control`,
  `after_try`, `send`, `sent_later`, `sent`, and `<situation>.found` / `<situation>.try`),
  `situations.ts` (per situation: found line, More, reassurance only when true, tries, known
  fixes), `match.ts` (`fingerprintOf(frozenCase)` = `{code, route, step}`, `matchFrozenCase` →
  `{situation, known, fix}`), `account.ts` (`allowanceLine`: "The assistant has done its work for
  today; it comes back at 7pm."), `disabled.ts` (`DISABLED_CONTROLS`: `data-help-id` →
  `data-help-reason` → one line + help document; a test checks each line's `docPhrase` is still in
  its document and that each id is on a control).
- Lights (`lights/lights.ts`): `runLights({sessionId, events, recorderStatus, lens?, …})` →
  `LightsReport` (`sentence`, `lights`, `byLens`, `device` (device lenses: last heard, recent
  failures and statuses, connection drop time, storage and memory pressure, recorder / "I can't
  keep notes on this device"), `others`, `lastHeard`, `slowest`); `lightsSentence`,
  `deviceLines`. The client times each lens out at 2 s too (`helpApi.lens`).
- Error card (`error-card/ErrorCard.tsx`, imports only React; slice 5 can bundle it alone):
  `ErrorCard({code, safety: 'saved'|'server_kept'|'unknown', what?, onTryAgain?, onGetHelp?,
  onCarryOn?, failedTries?, fullScreen?, footer?})`. `ErrorBoundary` and `LoadErrorScreen` use it
  (codes from `recordError()` — it now returns the frozen case — or
  `recorder.latestFrozenCase()`); `recorder.newReferenceCode()` makes a code when none exists.
- `ThatDidntWork({action: 'publish'|'save'|'upload'|'assistant'})`: freezes a `manual` case with
  the intent and opens the short path. Placed in the publish window, the Add menu (uploads), next
  to the composer's send (desktop) and on the editor's red notices (Halley has no Save button; a
  failed save shows there).
- Gestures (`gestures/press.ts`): long-press (600 ms) and taps on disabled controls (checked
  with `elementsFromPoint`, since disabled controls may get no events). Struggle
  (`gestures/struggle.ts`): `StruggleWatcher` fed by `recorder.onEvent()` (new) and
  `noteAssistantQuestion(text)` (from `useComposer`); kinds as above, each at most once in 5 min.
- `tray.ts`: intake steps Halley couldn't take wait in `localStorage` (`halley.help.tray`) and are
  sent in order on the next open / `online`; slice 5 grows this into the full waiting tray.
  `nudge.ts`: one nudge per half-finished draft (own, unpublished changes, idle ≥ 2 h).
- Pages (`pages/HelpPages.tsx`): `MyHelpPage` (`/?view=help`), `HelpCasePage`
  (`/?view=help&case=ID`), `HelpAdminPage` (`/?view=help-admin`: all cases, quiet notes, file for
  someone / from an email), `AdminHelpPanel` (Admin screen: settings), `ParcelTracker`.
  Slice 4's developer case page and Joy's board grow out of `HelpAdminPage` / `HelpCasePage`.
- `data-help-id`s added: `publish-confirm` (+ `data-help-reason`), `dashboard.new-edit`,
  `chat.get-latest`, `chat.undo`, `chat.add`, `page.create`, `page.retry-content`,
  `chat.start-editing`, `didnt-work.*`, `error-card.*`, `draft-start.get-help`.

### Readings and open points

- "Save": Halley saves as you go and has no Save button; the save mini-button sits on the editor's
  error notices, where failed saves and sends surface.
- "Tell me more" (beside Send now) means "I'll tell you more": on a question card it opens the
  typing side door, elsewhere it goes on to the next helpful card; **More** expands a one-line card.
- The first card says **Send it / Walk me through it** on the short path and the disabled answer
  (the cards Help opens with when the evidence is clear); question cards keep Send now / Tell me more.
- Signed-out people can file (limited); the Help tab shows on the sign-in screen.
- New-case emails to admins were dropped with the reports (decision 9; the developer sees cases in
  Help cases until slice 4 opens issues).
- Not here: the AI agent (slice 3 uses `recordHelpSpend` and a `CardSource`), GitHub and the
  export gate (slice 4: use `toExportableEvent` and the answer/card ids, never `label`/`typed`),
  offline page / precache / practice switch (slice 5; the tray and error card are the hooks),
  replay (slice 6).

## Slice 3: walking alongside

The help agent, goal first, the known-problems shelf, workarounds, safe repairs that prove
themselves, the ghost hand and do-it-together, rescue, try it while I watch, listening closer, a
person at every layer (Ask … now, helping someone), Show me how, and clarifying questions. Owner
decisions 3, 4, 13, 14 and 17 hold throughout: the agent never edits and never reproduces problems.

### Shared (`help-goals.ts`, `help-agent.ts`, additions to `help-api.ts`)

- **Goals** (`HELP_GOALS`, `HELP_GOAL_IDS`: `start_draft`, `change_words`, `ask_assistant`,
  `add_page`, `publish`, `undo_change`): each names its help document (`topic`; a test checks it
  exists), an `area` (`HELP_AREAS`, the picture grid), a `doneLine`, and steps with `line` (what
  Help says), `say` (what Joy says, "Ask them to …"), `target` (the `data-help-id` the ghost hand
  outlines; a test checks each is on a control) and `done` (intents / taps / screens / request
  prefixes). `goalProgress(goalId, events, sinceMs, already)` ticks steps in order;
  `HelpGoalStateSchema` (`goalId, words, confidence: confirmed|guessed, step, steps, since,
  achievedAt, paused, sessionId`) is the goal card kept on the case; `goalCardLine()` →
  "Goal: Post Sunday's announcement · Step 2 of 4".
- **Repairs**: `HELP_REPAIRS` (`restart_preview`, `restart_workspace`, `retry_save`,
  `resend_email`, `retry_github`, `clear_cache`), `HELP_RESTART_REPAIRS` (confirm card),
  `HELP_DEVICE_REPAIRS` (run on the device, recorded on the server), `HelpRepairRecordSchema`
  (`before`/`after` probes `{state, code, ms}`, `outcome`, `note`, `reportQuietly`), `repairLine()`
  ("Restart my draft's preview: fixed it, ready in 1.2 s (it was not ready).").
- **Agent**: `HelpAgentCardSchema` (one line, More, reassurance, 1–4 answers) whose answers can
  only carry a `HelpSupportActionSchema` (`next`, `card`, `situation`, `goal`, `repair`,
  `workaround`, `point`, `prepare_request`, `ask_person`, `watch`, `send`, `close`: nothing edits);
  `HelpAgentContextSchema` (codes, Halley's own wording, answers); `HelpAgentResponseSchema`
  (`{ok:true, card, tools}` or `{ok:false, reason}`); `agentCardSpeaksWell()` refuses cards that say
  what Help remembers ("last time", "you usually", weekdays), developer words or "!".
- **Cases**: `HelpCase.askedPerson`, `brain` (`agent | scripted | mixed`); `HelpCaseDetail.goalState,
  repairs, lastCard, clarify, workaround, fingerprint, afterRecovery, watch` (all with defaults);
  create/enrich carry `card` (the card the person sees) and `brain`; enrich also `clarify`
  (`{standing, personThinks, evidenceShows}`) and `workaround`. `fingerprintKey(trigger)` =
  `code|route|step`.
- **Settings / status**: `HelpContactSchema` (`name`, `how`, `email`), `HelpSettings.contacts`
  (decision 8; `PutHelpSettingsRequestSchema` keeps contacts when left out); `HelpStatus.contactName`
  and `highDetailUntil`. `HelpMeSchema` (`activeGoal`, `watchLater`, quiet `memory`),
  `HelpKnownSchema`, `HelpAskPersonResponseSchema`, `HelpWatchRequestSchema` (`HELP_WATCH_MS` =
  2 min), `HelpLiveLinesSchema`, `HelpCaseStepsSchema`, `HelpListen*`. Struggle kind
  `hard_to_find`; recorder reasons `high_detail_on|off`.
- `@halley/shared/help-docs`: the help documents (text) generated by `pnpm help:build` for the
  agent in the control plane (checked by `help:check`).

### Control plane

- Migration **19** (`help/schema.ts` `HELP_CASE_COLUMNS_V19`): `fingerprint` (indexed),
  `goal_state_json`, `repairs_json`, `asked_person_at/_name`, `last_card_json`, `brain`,
  `after_recovery`, `clarify_json`, `workaround`, `watch_json`. The admin list orders asked-for
  cases first.
- **The agent** (`help/agent.ts`): `runHelpAgent({ctx, help}, req, user)` calls the Messages API
  directly (`config.anthropicBaseUrl`, key, `HALLEY_HELP_MODEL` default `haiku-latest` resolved by
  `optimizeService.resolveConcreteAnthropicModel`), streaming, `tool_choice: any`, at most 4 rounds
  and 10 s. Before each call `canSpendHelpAllowance(estimate)`, after it `recordHelpSpend(cost)`
  (`computeCostUsd`), and `noteServiceOutcome('ai', status)`. Tool list `HELP_AGENT_TOOLS` =
  read-only `check_lens`, `read_help_doc`, `known_problems`, `past_fixes`, `read_assistant_chat`
  plus the one support action `show_card`; any other tool name → `refused_tool` (nothing runs),
  no card / invalid card / remembers aloud → `not_a_card`, no key → `no_ai`, allowance →
  `allowance_used`, failures → `ai_failed` / `ai_timeout`. Memory (`help.me(user).memory`) goes in
  the system prompt with the rule never to say it. Only the Anthropic provider is wired.
- **Repairs** (`help/repairs.ts`): `startRepair(deps, row, user, repair, req)` enforces once per
  case (`already_tried`), the confirm for restarts (400), upstream skip (health lens down or
  `supervisor_not_ready` → `skipped_upstream`), probes before (lens) and after (polls the lens until
  ok, up to `REPAIR_WAIT_MS`), returns `running` at once and finishes in the background; a repair
  that worked is `reportQuietly` and noted in the case thread ("Already tried: …"). Restart preview
  calls the runner's `/internal/astro/restart`; restart draft does what `POST /sessions/:id/restart`
  does; resend email runs `email.pollNow()`; `registerRepairHook('retry_github', fn)` is the hook
  **slice 4** plugs GitHub sending into (until then `not_available`). Device repairs are recorded
  from what the device saw.
- **Watching** (`help/watch.ts`): `startWatch(code, prefix, until)` / `watchFor(requestId)`;
  `RequestContext.debug` makes `log()` write debug lines for that request whatever
  `HALLEY_LOG_LEVEL` (the access line too). Listens (`help.listen(kind, target, hours)`, kept in
  settings `help.listen`) mark a person's or draft's requests debug the same way and give the
  device `highDetailUntil`. `help.liveLines(row)` reads the memory log ring for the watched prefix.
- `HelpService` additions: `setGoal`, `goalState`, `me(user)`, `known(fingerprint, code,
  situation)` (open cases with the fingerprint, this case's position, closed ones like it with their
  last message), `askPerson(row, user)`, `setWatch`, `liveLines`, `listens`/`listen`/
  `stopListening`/`highDetailUntil`, `steps(row)` (goal steps ticked from the intake events),
  `repairs`/`recordRepair`, `contacts`/`contactName`.
- Routes: `GET /me`; `PUT /cases/:code/goal`; `GET /known?code=`; `POST /cases/:code/ask-person`;
  `GET /cases/:id/steps` (staff or own); `POST /cases/:code/watch`; `GET /cases/:id/live` (admins);
  `POST /cases/:code/repairs/:repair`, `GET /cases/:code/repairs`; `POST /agent` (signed in; signed
  out → `signed_out`); `GET|POST|DELETE /listen` (admins); `/status?session=`. Tests:
  `control-plane/test/help-alongside.test.ts`.

### Web

- **Engine** (`engine/`): `AnswerDef` gains `goalId`, `goalConfidence`, `thumb`, `repair`,
  `workaround`, `ask {fallback}`, `prepare`, `clarify`, `quiet`, `footer`; acts `ask_person`,
  `point`, `prepare_request`, `not_now`, `myself`, `watch_now`, `watch_later`, `rescue_put_back`,
  `rescue_copy`; effects `ask_agent`, `repair`, `goal`, `workaround`, `clarify`; action `goto`
  (moves without a tap). Every card gets **Ask … now** and **I'll do it myself** (`footer`;
  `askPersonLabel(contact)`), except ending/waiting cards (`noFooter`, special `thinking`).
  `agentMayAsk` / `acceptAgentCard` keep the ≤ 3 taps rule with any brain. `quiet` ("Show me how")
  files nothing unless a situation or Send comes up. `HelpCtx` gains `contact`, `goalGuesses`,
  `goal`, `known`, `repairs`, `rescue`, `clarify`, `watchLater`.
- **Agent brain** (`agent/agent-brain.ts`): `AgentBrain(fallback = scriptedBrain, ask =
  helpApi.agent)` is the `CardSource`; agent cards are `ai.<n>`; `next(code, ctx, state, events,
  from)` → card id or null (then `mode = 'scripted'` for the rest of that Help). `agentStarts(ctx)`:
  only when Help is unsure (signed in, general, no known short path / disabled / rescue / goal).
  The sheet asks it on open (8 s) and on answers with `ask` ('thinking' card, then `goto`).
- **Scripted cards** (`brain/alongside.ts`): `goal_guess` (thumbnails, `elseNext: goal_grid`),
  `goal_grid` and `show_me` (picture grids, up to six), `goal_how`, `goal_done`, `known`,
  `workaround_sent`, `repair.confirm.<restart>`, `repair.running`, `repair.result`,
  `watch_offer`, `watch_again`, `asked`, `rescue`, `thinking`; `clarify` (`brain/clarify.ts`:
  hypotheses per situation with evidence predicates, `nextQuestion` picks the best split, at most
  three, `clarifySummary`). Situations gain `workaround` and `repairs`; `<situation>.try` lists the
  workaround, then untried repairs, then its tries (max 4). Start order: disabled → rescue → known
  → short → guess_goal → control → found → resumed goal → watch_again → recent → situation → goal
  guess → hoping. Hoping answers now also pin their goal.
- **Goals** (`goals/infer.ts`): `inferGoals({events, chat, screen, memory})` → `{ranked (3),
  confident}`; memory only nudges, never guesses alone. The sheet reads the assistant chat lens
  (1.5 s) and `/me` memory.
- **Sheet**: pinned goal card with **Not now**; thumbnails (`sheet/Thumb.tsx`); footer answers;
  **Show me how to do something**; `RepairProof`; the card seen and the brain go with filing and
  enrich steps; clarify summary on reaching `send`; repairs run after filing (`afterFiling`),
  polling the server (`sheet/repair-timing.ts`); `retry_save` uses the request's retry; clear
  cache saves the device evidence first (`cache.ts` `clearAfterSaving`; never touches IndexedDB
  `halley-help` or `halley.help.*`).
- **Outside the sheet** (`Alongside.tsx`, `ghost/`): `TogetherStrip` (steps tick from the recorder;
  **Show me where** / **I'll find it myself**, **Not now**, the ending line; a step not done in
  60 s while showing how files a `hard_to_find` note), `GhostHand` (outline only, `pointer-events:
  none`, `stripPlacement` puts the strip on the other half), `WatchStrip` + `narrate()`,
  `beginWatch` (high detail 2 min + server watch), `startHelpedStream` (after Ask … now the device
  sends its steps every 5 s for an hour). `HelpProvider` exposes `HelpAlongside` to the sheet, shows
  the goal badge (from `/me`, any device), applies `highDetailUntil`, installs rescue.
- `prepare.ts` (`prepareRequest`, `onPreparedRequest` used by `useComposer`), `rescue.ts`
  (`installRescue`; forgets sent forms and accepted composer sends), recorder
  `setHighDetail`/`highDetail`/`requestIdPrefix`.
- `data-help-id`s added: `editor.publish`, `preview.edit-mode`, `page.switcher`, `page.new`,
  `dashboard.title`, `composer-input`.
- Pages: asked flag first on the list, "write-up to finish after recovery", **What they saw in
  Help**, **Help them now** (helping someone), the live view (admins), **Listen closer** (admins),
  contacts in the Admin panel.
- Slice 2 fix: the "That didn't work" mini-button shows on phones (compact **Didn't work** beside
  Send, and below `lg` in the desktop composer).

### Readings and open points

- "Resend a failed email": Halley keeps no record of outgoing emails that failed, so the repair
  checks Halley's mailbox again (`pollNow`), which retries messages whose processing failed.
- "Clear this phone's app cache" clears Cache Storage and the Service Worker; its "after" probe
  is the next load (`note: reload_to_check`).
- Debug-level logging while watching covers the control plane; the runner's own lines keep their
  level.
- The agent runs on the Anthropic provider only; with another provider (or no key) Help runs on
  the scripted brain (`no_ai`) and the case is marked to finish its write-up after recovery
  (slice 4 writes it).
- Joy's "same goal card" is the case's goal state and the last card seen; slice 4's board can
  render it live.
- `docs/help/help-step-by-step.md` is new (goals, fixes, a person); `halley-help.md` points to it.
- Not here: write-ups and the export gate, GitHub sending (`registerRepairHook('retry_github')` is
  ready) and Joy's board / the developer case page (slice 4); offline, precache and the practice
  switch (slice 5); replay (slice 6).

## Slice 4: feedback and GitHub

One case file with three renderings, completeness checked by code, the export gate as the only path
to GitHub, issues opened automatically in Halley's own repository and tracked both ways, `/ask`, the
"fixed" message the developer approves, the outbox, clarifying by email, Joy's board, the
developer's case page and issue health board, and retention as admin settings. Owner decisions 1,
3, 4, 7, 9, 10, 11, 12, 16 and 20 hold throughout: issues go live from the start (no dry run), the
person only ever sees their code, stuck moments never open issues, Halley does not reproduce
problems itself, fixes are told in Halley only.

### Two fixes from slice 3

- **Help's agent on every provider** (`control-plane/src/help/model.ts`): `resolveHelpModel(ctx,
  setting)` picks the model (the Help setting `model`, else `HALLEY_HELP_MODEL`, else the install:
  `anthropic/haiku-latest` when the assistant runs on Anthropic, the assistant's own model on
  OpenCode Go; a provider without a key is skipped). `openHelpConversation(ctx, ref, {system, user,
  tools, maxTokens, requireTool})` → `HelpModelConversation` (`turn(signal)` → `{calls, text,
  costUsd}`, `addToolResults`, `estimateUsd`): Anthropic through the Messages API directly (as
  before), OpenCode Go through `@earendil-works/pi-ai` like the optimizer (every protocol it serves,
  with tools, `fetch` injectable for tests). `runHelpAgent` uses it; still Help's own allowance,
  still `no_ai` → scripted brain. `HelpSettings.model` / `modelInUse`; the picker is **Halley Help
  Model** in Admin → Models (saved with Help's settings). Tests: `help-agent-providers.test.ts`.
- **Help while a goal is paused** (`web/src/help/sheet/GoalOffer.tsx`): the Help button opens
  `{offerGoal}`: "Welcome back. What would you like to do?" with **Carry on with: <goal>** and
  **Something new** as equal buttons; nothing is filed by the offer. The badge still resumes at once.

### Shared (`packages/shared/src/help-feedback.ts`, additions to `help-api.ts`)

- Stage `fixed_live` ("Fixed, try again") between `fixed` and `told`; `helpStageLine(stage,
  developer)`. `HELP_OUTCOMES` (`sorted`, `kept_back`, `stuck_note`, `wont_fix`, `duplicate`) in
  `help-api.ts`; `HelpCase.outcome`, `news`.
- Completeness: `HELP_COMPLETENESS_ITEMS` (per kind, which are required), `HelpCompleteness`
  (`items[{id,label,ok,required,why,fill}]`, `enough`, `line`), `completenessLine()`.
- The brief: `HelpBrief` (triage line, goal, what happened, expected, steps, evidence facts with
  `seen: live|afterwards` and `ref` into the bundle, already tried, component, likely cause with
  confidence `near_certain|likely|possible|guess` and code area, questions, what the person thinks,
  confirmed by, what would prove it, severity, since last good, summary, fingerprint).
- Person: `HelpReceipt` (`sentence`, `completeness`, `outward: HelpOutward` = the exact gated
  title/labels/body and its `state`, `attachments`), `HelpTracker` (stage, line, outcome, approved
  `fixed: HelpFixedMessage` with `tryAgain`, `stillHappening`, `ask`, `easierWay`, `people`),
  `HelpAttachment`, `HelpAsk`. Joy: `HelpJoyCard`, `HelpBoard`, `HelpPersonFailures`,
  `HelpCheckNow`. Developer: `HelpIssue`, `HelpOutboxItem`, `HelpHealthBoard`, `HelpDeveloperCase`.
  `HelpRetention` (+ `DEFAULT_HELP_RETENTION`), `HELP_EMAIL_QUESTIONS`, `HELP_ISSUE_TITLES`,
  `HELP_ISSUE_AREAS`, `HELP_FINGERPRINT_VERSION` (1).
- `HelpStatus.device` (retention for the recorder) and `news`; `HelpMe.attachTrail` (cases a
  helper opened for this person: the device enriches them with its snapshot); `HelpSettings.repo` /
  `repoInUse`; `CreateHelpCaseRequest.forPerson` (staff, "New case for…").

### Control plane

- Migration **20** (`help/schema.ts`): `help_issues`, `help_outbox`, `help_asks`,
  `help_email_messages`, `help_brief_examples`, `help_pseudonyms`; case columns `issue_id`,
  `outcome`, `sent_at`, `told_at`, `still_asked_at`, `still_answer`, `heartbeat_at`, `same_as`,
  `attachments_json`, `confirmed_at`, `news_at`, `seen_at`.
- **The export gate** (`help/gate.ts`), the only path to GitHub. `buildNeedles({people,
  setupValues, insideTexts, exportTokens})`: emails, name tokens and phrases from the people list
  (users, contacts, the developer's name, people filed for, email senders), the church's setup
  values (site repo, addresses, allowed domains) and the case's inside text (words, typed answers,
  `inside` fields, transcripts, notes and forwards, server `msg`/`err.message`); words of the case's
  own exportable values are not treated as secrets. `ExportGate.v(kind, value)` admits one value by
  kind (`id`, `code`, `number`, `route`, `version`, `label`, `hash`, `fixed` = Halley's own
  wording, `iso`, `device`), `maybe()` drops instead, `summary(text)` checks the agent's summary,
  `seal({title, body, labels})` checks the whole payload (emails, names, phrases; label shape) and
  throws `GateRefusal` — a refused payload is recorded in the outbox as `held` with the reason.
  `exportableFrame` keeps Halley's own files only. Names that are ordinary words ("Will", "Joy")
  count when written as names, or anywhere in free text.
- **Fingerprint** (`help/fingerprint.ts`): `caseFingerprint({trigger, events, serverErrorCodes,
  serverFrames, situation, route})` → `{v, key, hash (12 hex), parts{code, frames, route, step},
  rootKey}`; frames are `<sha of the file without bundler hash>:<fn>`, top 3, no line numbers;
  `rootKey = root:<SERVER_CODE>` groups different-looking cases. Ideas fingerprint by area and goal.
- **Renderings** (`help/brief.ts`): `CaseFile` (row, events, frozen case, server evidence, answers,
  goal, repairs, clarify, lights, attachments, notes, person, role, build, model route, last good),
  `completeness(f)`, `buildBrief(f)`, `hypothesis(f, {sameCauseTraces})` (rules: oom crash note →
  server error code → app error frames → hanging/offline/5xx without lines; ≥3 traces raise to near
  certain), `personSentence`, `plainSteps` (Joy), `stepStrip` (masked, outward), `stitchedTrace`,
  `composeBundle` (schemaVersion, exportable events/lines/crash notes, reproduction steps with
  `<typed text n>` placeholders, `pnpm repro --case`), `composeIssue` (the fixed shape, "Paste this
  to your coding agent", the JSON bundle in `<details>`), `composeFold` (+1 with new evidence only,
  "Confidence raised"), `issueTitle` (`[help][moment][area] <title> during <step> (xN)`),
  `issueLabels` (moment, area, severity, `help:offline-captured`, `help:server-down`,
  `help:replay-attached` (set when slice 6 attaches a replay), `brief:written-after-recovery`).
- **GitHub** (`help/github-help.ts`): `HelpGitHub` on `config.githubApiBaseUrl` with the install's
  credentials (`GitHubService.getAccessToken()`: the App installation token or `GITHUB_TOKEN`), or
  `HALLEY_HELP_GITHUB_TOKEN` when the App is not installed on the help repository. Repository: the
  Help setting `repo`, else `HALLEY_HELP_REPO`, else `vrwarp/halley`. `githubReason(err)` →
  "GitHub said 401: token expired or not accepted".
- **`HelpIssues`** (`help/issues.ts`, `help.issues`): `sendCase(code, 'person'|'auto'|'contact')`
  (stuck → `stuck_note` with a `hard_to_find` note and a `doc.<topic>` gap note; same fingerprint →
  fold, a returned fingerprint after its fix reopens; root cause → fold "grouped by root cause";
  else a new issue composed through the gate, with the agent's summary when the AI is there), the
  outbox (`drainOutbox(force)`, backoff 1 min/5 min/15 min/1 h/3 h, in order per issue, `retryNow`
  wired to the `retry_github` repair), `syncIssue` (labels `help:triaged`, `brief:useful` /
  `brief:not-useful` kept in `help_brief_examples` and used as examples for the summary writer;
  linked pull requests from the timeline; merged → `fix_commit`; the running build
  `HALLEY_BUILD_SHA` contains it (compare `ahead|identical`) → `fix_live_at` → the drafted fixed
  message; comments `/ask …` (`parseAsk`: `[A | B]` choices, `via contact`), `/fixed-message ok`,
  "Duplicate of #N"; closed `not_planned` → `wont_fix`; duplicate → `mergeInto`; write-up after
  recovery; confirmed fixed after 3 quiet days records fingerprint version and fix commit),
  `stageFor(observations)` (the triggers, pure), `approveFixedMessage` (cases → told, a message in
  Halley, the same email thread for email-in cases, a comment on the issue), `answerAsk` (the answer
  through the gate), `still()`, the heartbeat (5 quiet days) and "Still happening?" (7 days),
  `autoSend` (broken cases nobody sent, after 10 quiet minutes; signed-out cases with no evidence
  are `kept_back`; stuck cases become their note), views (`tracker`, `receipt`, `outward`,
  `joyCard`, `board`, `healthBoard`, `developerCase`, `issueView`), `pseudonym` ("Person #7
  (volunteer, iPad)", numbers in `help_pseudonyms`). `tick({force})` runs all of it; `start()` every
  `HALLEY_HELP_TICK_MS` (60 s; polling each issue every `HALLEY_HELP_POLL_MS`, 5 min). Halley
  receives no GitHub webhooks, so tracking is by poll. `deps.helpLoop: false` keeps tests in charge.
- `HelpService`: `helpModel()`, `lastGood(f)` (control-plane access lines), `retentionSettings()` /
  `setRetention()` (applies `setLogRetention` at start and on change), `usage()`, `retention()`
  (cases past `caseDays` unless their issue is open, or `caseDaysAfterClose` after it closed;
  `replay*` files past `replayDays`; then the cap: oldest replays first, then closed cases'
  attachments), `emailAnswer(code, text, from)` / `emailQuestionsText` / `parseNumberedAnswers`
  (a case filed from an inbound email gets the numbered questions on its thread),
  `newsFor(user)`. The access log line carries `userId` (for "what Halley saw go wrong for them").
- Email: `EmailService.sendHelpReply(inboundEmailId, code, text, kind)` (kind `help`, on the
  inbound message's thread, remembered in `help_email_messages`); a reply on that thread goes to
  `help.emailAnswer` (inbound status `help_reply`).
- Routes (`routes/help-feedback.ts`): person `GET /cases/:id/receipt`, `POST /cases/:id/send`
  (`{confirmed}`; the short path sends `confirmed: false`), `POST|GET /cases/:id/attachments[/:aid]`
  (6 MB, in the case folder), `GET /cases/:id/tracker` (marks news seen), `POST /cases/:id/still`,
  `POST /asks/:askId/answer`; staff `GET /board`, `GET /cases/:id/card`, `POST /board/reply`,
  `POST /cases/:id/forward|same-as|send-to-developer|sorted`, `GET /board/people`,
  `GET /board/person?email=`, `POST /board/new-case`, `POST /board/check`; admins
  `GET /cases/:id/developer`, `GET /health-board`, `POST /issues/:id/fixed-message/approve`,
  `POST /sync`, `POST /outbox/:id/retry`, `GET|PUT /retention`.
- Tests: `help-github.test.ts` (gate with seeded fixtures and a control case, fingerprints and
  folding, root cause, tracker triggers incl. the running build, approval both ways, reopen, won't
  fix, duplicates, still happening, heartbeat, brief examples, outbox retries, stuck, completeness,
  ideas, email, retention), `helpers/fake-help-github.ts` (`FakeHelpRepo`, also served by the e2e
  harness's fake GitHub).

### Web

- `sheet/Receipt.tsx`: the send card's "Here's what I'll send: … Is that right?", the meter, at most
  one more question (`FILLS`: `goal_grid`, `dark_when`, `idea.what`, `idea.often`; answered by
  enrich), **Add a voice note** (MediaRecorder; words through the browser's speech recognition where
  available go into the case as the transcript), **Add a screenshot** with `Scribble` (canvas), and
  the "what leaves" line with the exact text. The sheet calls `send` after filing when the person
  sends (and with `confirmed: false` when the short path or the known-problems card says "I've told
  the developer"); the ticket says where it went; the sent card thanks the person.
- Ideas: `idea.found` → **Let's write it up** → `idea.what` → `idea.often` → `send`.
- `pages/FeedbackPanels.tsx`: `PersonPanel` (tracker line, **Fixed, try again** with **Try again**
  back to the draft and goal step, thanks, `/ask`, **Still happening?**, **Here's an easier way**,
  what was sent with attachments and exactly what went), `JoyPanel`, `DeveloperPanel`.
- `pages/HelpBoard.tsx`: `JoyBoard` (Check now, New case for…, known problems, stages oldest first)
  and `IssueHealthBoard` (issues, outbox with **Try now**, **Check GitHub now**, usage, retention).
  `HelpAdminPage` is now the **Help board** (one admin area). `ParcelTracker` names the developer.
- `HelpProvider`: applies `status.device` to the recorder (`recorder.setLimits`), enriches cases in
  `me.attachTrail` with the device's snapshot, shows **Something new in My help**.
- `pages/FeedbackPanels.dom.test.tsx`, `alongside.dom.test.tsx` (the goal offer).

### End to end

`tests/help-github.e2e.test.ts`: a broken case (sign-in call answering 502 → error card → Get help
→ the short path) opens an issue in the fake `vrwarp/halley` through the gate; a second person folds
in as a +1 with `(x2)`; no address, name or site name in anything that left; a merged pull request
→ **Fixed**; the running build gains the fix → **Fixed, try again**, the fixed message drafted on
the issue; the admin approves it on the case page; the person sees **Fixed, try again** with
**Try again** and "Your report helped fix this for 2 people."

### Readings and open points

- "Opened without a submit-to-developer step": a broken case goes to GitHub when the person sends
  it, when the short path tells them "I've told the developer", or by itself after 10 quiet minutes.
  Stuck moments never go (decision 11). Joy's **Send to the developer** is for cases Help kept back
  (signed-out cases with no evidence) and anything not sent yet; it is not offered for stuck ones.
- The agent's technical summary is written from exportable facts only, then checked by the gate; a
  summary the gate refuses is left out (the issue still opens). A summary writer that let a name
  through would hold the whole issue (the control test).
- "Help's own issue repository" defaults to `vrwarp/halley`; the GitHub App must be installed there
  or `HALLEY_HELP_GITHUB_TOKEN` set (Issues read/write, Pull requests read, Contents read for
  compare). The running build's commit is `HALLEY_BUILD_SHA` (set by the image build); without it
  "Fixed, try again" never fires.
- "Won't fix → workaround pinned to the goal card": the person's case and tracker show **Here's an
  easier way** with the workaround; the goal card in the sheet does not show it yet.
- Voice transcription uses the browser's own speech recognition (Chrome, Safari); elsewhere the
  recording is kept without words.
- `pnpm repro --case` is referenced on every issue; the script itself is slice 6. `help:replay-attached`
  is set when a replay is attached (slice 6).
- Not here: the device outbox when the server is down, offline page, practice switch (slice 5);
  replay and the reproduction script (slice 6).

## Slice 4 handover: what slices 5 and 6 build on

- **Slice 5 (broken days)**: `tray.ts` still holds `file`/`enrich` steps; a waiting tray item that
  carries `sentByPerson` is sent on by `autoSend` once filed. The outbox already explains waits
  ("GitHub said 401: …"); the outage issue can reuse `sendCase` with a shared fingerprint
  (`rootKey`) and `caseFlags().offlineCaptured` / `serverDown` labels. Joy's board has Check now and
  New case for…; the office log can file through `POST /board/new-case`.
- **Slice 6 (replay)**: put replay files as `replay*` in the case folder (retention and the cap
  already evict them first); set `caseFlags().replayAttached` so issues get `help:replay-attached`;
  the bundle's `reproduction.steps` (typed text as placeholders) is the input for
  `pnpm repro --case <code>`; masked step strips go through `stepStrip(f, gate)`.

## Slice 5: broken days

Help when most things are broken (R8; concept §7 and its review additions, plus the R8 parts of
§1, §2 and §4). Owner decisions 8 (admin-configured contacts, no built-in default), 11 (the
practice switch, with an end-to-end test for every state), 18 (no watchdog) and 19 (no third
container) hold throughout.

### The slice-4 fix

- **Won't fix → "Here's an easier way" pinned to the goal card**: `HelpMe.easierWays`
  (`{code, goalId, text}` for the person's `wont_fix` cases with a workaround) and
  `HelpMe.activeGoal.easierWay`; the sheet shows `help-goal-easier` under the goal card when the
  case's code or the goal matches (`easierWayText(workaround)` in `help/service.ts`).

### Shared (`packages/shared/src/help-broken.ts`, additions to `help-api.ts`)

- `HALLEY_MARK_HEADER` (`X-Halley`), `HALLEY_PRACTICE_HEADER` (`X-Halley-Practice`),
  `HELP_LITE_SCRIPT` (`/help-lite/help.js`), `HELP_LITE_CONFIG` (`/help-lite/config.json`),
  `HELP_OFFLINE_PAGE`, `HELP_PAGE_PATH` (`/help`), `HELP_TRAY_JITTER_MS` (60 s).
- Verdicts `HELP_VERDICTS` (`phone_offline`, `halley_unreachable`, `halley_not_answering`,
  `halley_slow`, `halley_answering`, `preview_stopped`, `app_failed`, `help_failed`),
  `verdictLine()`, `verdictIsOutage()`.
- The digest: `encodeHelpDigest()` / `parseHelpDigest()` — `HLPD1 <code> <yyyymmddThhmmZ>
  <situation> <verdict> <route template|-> <phone|tablet|desktop|unknown>`; anything not in
  Halley's own shape is dropped (it is non-personal by construction).
- `HelpQueuedSchema` on `CreateHelpCaseRequest.queued` (`trayId`, device `at`, `sentAt`,
  `clockOffsetMs`, `verdict`, `identity` = the person the device last knew); `trayId` and
  `helpFailedAt` on enrich. Sources `help_page`, `office_log`.
- `HelpContact.phone` and `.hours`; `phoneOf()`; `HelpLiteConfigSchema` (contacts, developer name,
  repo, public URL, jitter, practice). `HelpStatus.me` and `.practice`. `HelpMe.unconfirmed`.
- `HelpCaseDetail.queued` (`happenedAt` on Halley's clock, `arrivedAt`, `verdict`), `.claimed`,
  `.deviceStorage` (`deviceStorageLine(recorderStatus)`: evicted / memory-only / off),
  `.helpFailedAt`, `.outage`.
- Outages: `HelpOutageSchema`, `outageMessage(from, to)` ("Halley was down from 9:10 to 9:40. It's
  fixed. Your report helped."), `clockTime()`. Practice: `HELP_PRACTICE_STATES`,
  `HELP_PRACTICE_LABELS`, `HelpPracticeSchema`, `PutHelpPracticeRequestSchema`, `practiceLine()`.
  `HelpOfficeCardSchema`.

### Control plane

- **Halley's mark**: the access middleware sets `X-Halley: 1` on every answer (cloning immutable
  proxied responses), so the Service Worker can tell Halley from a NAS or router page.
- **Practice switch** (`help/practice.ts`, process-global, in memory: a restart turns it off):
  `startPractice(state, minutes, by)`, `stopPractice()`, `practiceNow()` (auto-off at `until`),
  `practiceFault(state)`, `practiceMiddleware()` (first middleware: `server_502` answers a plain nginx
  502 page **without** Halley's mark; `server_hang` holds requests 60 s then a plain 504, released at
  once when turned off). Exempt: `/api/help/practice`, `/api/health*` (orchestrator health checks),
  `/internal/*` (runners). Faults: `ai_529` in `openHelpConversation` (wrapped `turn`) and the LLM
  proxy (529 `overloaded_error`); `email_refused` in the mailer's `send` and the mailbox poll, and
  the email lens; `github_401` in `HelpGitHub.request` (and the GitHub lens via
  `noteServiceOutcome`); `disk_full` in `HelpService.appendIntake` (→ `HelpDiskFullError` → 507,
  `HELP_DISK_FULL`) and the health lens (`disk_full`); `preview_down` in the preview proxy
  (`PREVIEW_STOPPED_HTML`, Halley's own 503 page with **Get help** to
  `/offline.html#preview=<sid>`) and the preview lens. Routes (admins): `GET|PUT|DELETE
  /api/help/practice`. Every status carries `practice`, so every screen is labeled.
- **Intake** (`help/service.ts`): the waiting tray's `trayId` is remembered per case
  (`tray_ids_json`): a step sent twice (page and Background Sync) is taken once. `queued` fills
  `queued_json` (happened at = device time + measured clock offset, capped at arrival).
  Signed out with `queued.identity` → `claimed_email` (filed under them; `POST
  /cases/:code/claim` confirms; `/me.unconfirmed` lists them). A code that came in by email first
  becomes the device's person's case when the device files it ("the full case arrived from the
  device that made this code"). `helpFailedAt` → `help_failed_at`, a log line
  `HELP_FAILED_ON_DEVICE` and a thread note. Server evidence for a queued (or emailed) case is
  collected around when it happened. Migration **21**: `help_outages`; case columns `queued_json`,
  `tray_ids_json`, `claimed_email`, `help_failed_at`, `outage_id`.
- **Outages** (`help/outage.ts`, `help.outages`): `noteQueued(row)` at intake (before any AI work):
  a queued case whose verdict says Halley's server was the problem joins the open outage within
  30 minutes, or starts one (an email can join one, never start one). The window starts at the
  earliest corrected device time and ends at the first control-plane start after it (the restart
  counter) or the first arrival. Every case of an outage shares `outageFingerprint(id)`, so the first
  opens the issue (one brief) and the rest fold in as +1s; `autoSend` sends outage cases at once.
  The opening issue carries `outageLines()`: the window, cases and people, restarts, **the server
  snapshot taken after recovery** (lines, error codes, crash notes) and the outbox history.
  `settle(force)` (in `tick`; `HALLEY_HELP_OUTAGE_SETTLE_MS`, 10 min quiet) adds one message per
  person and stores it for Joy (`GET /api/help/outages`).
- **The reconnect storm**: files first (unchanged), folded by fingerprint and outage window at
  intake, one brief per fold. Fixed on the way: the outbox now drains `open_issue` before an
  issue's comments (a +1 queued while the opening was still being written used to block the issue
  for good).
- **Email covers the app** (`help/email-intake.ts`, `EmailService.dispatch`): outside a thread, an
  email with a digest, a reference code, or "Halley … broken / down / not working / won't open …"
  becomes a case (`help.caseFromEmail`: source `email`, the digest's or the email's time as
  `queued.happenedAt`, the numbered questions as before) or joins the case with that code; inbound
  status `help_case`.
- **The help bundle's settings** `GET /help-lite/config.json` (public; contacts, developer name,
  repo, public URL, `HALLEY_HELP_TRAY_JITTER_MS`, practice). **The standalone page** `GET|POST
  /help`: plain HTML, no script, a form that files a case (`help_page`, device id `WP` codes, 20
  posts / 10 min), the contacts with `tel:` / `sms:`. **The office card**: `GET /api/help/office-card`
  (`stale` when the contacts hash differs from the one printed), `POST /api/help/office-card/printed`.
  `GET /api/help/ping` is the help page's "Halley answering?" check. `/offline.html`, `/help` and
  `/help-lite/*` are never routed into a preview by the Referer fallback.
- Storage honesty: the issue's evidence says "Device notes: …" (`deviceStorageLine`, gate-fixed
  wording); the case detail and the case page say it too.
- Tests: `control-plane/test/help-broken.test.ts` (18).

### The Service Worker (`HALLEY_PREVIEW_SW_JS` in `proxy/preview-proxy.ts`)

- Help's own cache `halley-help-<help version>` (the version is a hash of `help-lite/help.js` and
  `offline.html`, `renderHalleyServiceWorker(indexHtml, helpFiles)`), filled at install with
  `cache: 'reload'` (only answers with Halley's mark); old help caches are deleted at activation only
  when the new one holds the bundle. `HELP_CONFIG` messages from the app refresh the kept settings.
- Navigations: `navigate(event, 'app'|'preview', sid)` races the fetch against 8 s (30 s for a
  preview); a throw (`offline`/`unreachable`), no answer (`hang`), a 5xx for the app (`5xx`), or an
  answer without Halley's mark that is HTML (`not_halley`) gets the help page, with meta tags
  `halley-reason`, `halley-where`, `halley-practice`, `halley-session`. Redirects and Halley's own
  answers pass through (the preview's starting, crash-loop and stopped pages, and the site's own
  errors). Preview navigations are now answered (the routing test changed by design).
- `/help-lite/*` and `/offline.html` are served from Help's cache (settings network-first) and never
  rewritten into a preview. Background Sync (`sync` tag `halley-help-tray`) sends the IndexedDB tray
  in order, stops at the first step Halley can't take, and tells pages `HELP_TRAY_SENT`.
- Tests: `web/src/pwa/service-worker-help.test.ts` (10), routing test updated.

### Web

- **The help bundle** (`src/help-lite/`, built by `vite.help.config.ts` into `dist/help-lite/help.js`
  after the main build; one IIFE, no React; ~210 KB, ~62 KB gzipped). `window.HalleyHelpLite.open`
  / `close`. `page.ts`: the layer-2 help page (checks one link at a time with `help/broken/checks.ts`:
  `navigator.onLine`, a no-cors probe to `https://www.gstatic.com/generate_204`, then `/api/help/ping`
  with Halley's mark; a dead preview checks `/p/<sid>/__editor/health` → `preview_stopped`), Leave it
  with Halley (biggest; tray item with the verdict; "What were you doing?" picks enrich it), the
  ways to tell someone (`parts.ts`: Text / Call the first contact, Copy report, QR digest via `uqr`,
  the contacts with hours or neutral words, the admin's GitHub link with the digest only), the
  waiting tray, the status line, the practice label, the office links; `#office-log`, `#call-sheet`,
  `#office-card`. `overlay.ts`: `app_failed` (the error card in plain DOM, then the scripted brain's
  cards; files or keeps in the tray) and `help_failed` (logs `helpFailedAt` into the case, or files a
  new one). `office-log.ts`: Joy's office log (same fields as a case, `office_log` with `onBehalfOf`,
  kept in the tray, waits for a staff sign-in without holding other steps).
- `public/offline.html` is the help page's shell (plain words and kept contacts without the bundle);
  `index.html`'s boot check opens the bundle when an `/assets/` script fails or the app hasn't
  started (`window.__halleyApp`, set first thing in `main.tsx`) 4 s after load (15 s at most).
- **The waiting tray** (`help/tray.ts`) is now IndexedDB `halley-help-tray` (local storage or memory
  when it can't be), async: `addToTray`, `trayItems`, `flushTray({send})`, `flushTrayAfterJitter`,
  `fetchSender` (plain fetch: 2xx sent, no mark / 5xx / 429 wait, 401/403 for `onBehalfOf` →
  `signin`, other 4xx dropped), `hasBackgroundSync`, `requestBackgroundSync`, `expectedSendLine`,
  `waitingLine`, `rememberIdentity`, `rememberClockOffset`. The old local-storage tray moves over.
- `help/broken/`: `checks.ts`, `report.ts` (Copy report text, `smsHref`, `telHref`,
  `githubIssueHref`, `deviceKind`), `config.ts` (`refreshConfig`, `cachedConfig`, kept in
  `halley.help.config` and sent to the Service Worker), `office.ts` (`officeCardHtml`,
  `callSheetHtml`, `qrSvg`, `printHtml` from a hidden frame).
- App: `HelpProvider` keeps the identity, the clock offset and the help settings, flushes the tray
  with jitter when Halley answers or the phone is back online, shows the practice banner (admins:
  **Turn it off**), and its `HelpBoundary` falls to the bundle (`lite-loader.ts`: `openLiteHelp`,
  `setHelpStep`/`helpStep`). `ErrorBoundary` opens the bundle when no Help is there. The sheet:
  `simpleModeLine` (status line), `TellSomeone` (tray + Text / Call / Copy report), the easier way,
  `waitingWords('full')` for a full disk. Admin: contacts' phone and hours, `OfficeCard`,
  `PracticeSwitch` (`pages/BrokenDays.tsx`). Joy's board: `BrokenDayKit` (office log, call sheet,
  the digest note, outages with the drafted message). My help: "Was this you?". Lights: the device
  cleared its notes / storage full lines.
- Error card words moved to `error-card/words.ts` (the bundle uses them without React).

### End to end

`tests/help-broken.e2e.test.ts` (9, one stack, ~40 s): server 502 (two people, the dead preview
tab, one outage issue, one message each, Joy's draft), server hang, phone offline (bundle and page
from the phone's own copy; Background Sync sends it), main bundle failing (the boot check opens the
bundle), AI 529 (simple mode, scripted brain, the issue after clearing), email refused (the lights),
GitHub 401 (the outbox reason, the issue after **Try now**), disk full (507 → the tray → filed on the
next visit), preview stopped (Halley's page, the help page's verdict, filed at once). Each checks a
verdict, Text / Call with the code, Copy report, the contacts' hours, and the case filed.
`HALLEY_HELP_TRAY_JITTER_MS=300` keeps it quick; the probe outside Halley is routed.

### Readings and open points

- "A tiny no-cors probe": `https://www.gstatic.com/generate_204` (no personal data; only whether it
  answers). It only decides between "your internet" and "Halley's server" when Halley can't be
  reached; a phone that reaches Halley's address is online whatever the probe says.
- "Answered, but wrong" for the **preview tab**: an answer with Halley's mark passes (the preview
  proxy's own pages and the site's own errors are not hidden); only failures and answers without the
  mark get the help page. For the app, Halley's own 5xx also gets it.
- "Server hangs 60 s": the page gives up after 8 s (help page) and the check after 5 s; requests
  held by the practice switch are let go the moment it is turned off.
- **Practice "kill the preview / runner"** pretends in the preview proxy and the preview lens rather
  than killing the runner (killing it would restart by itself and touch real drafts); "GitHub 401"
  covers Help's own GitHub calls, not publishing.
- **Background Sync** exists in Chromium; on iPhone the tray says "I'll send this next time you open
  Halley" and offers Text … now. Both may send the same step: the server takes it once (`trayId`).
- Sign-in expired meanwhile: the case is filed under the identity the device last knew
  (`claimed_email`, proportionate in a high-trust install), confirmed by the person in My help.
- The outage window's end uses the control plane's restart counter when Halley restarted, otherwise
  the first arrival ("Halley answered again"). "It's fixed" in the message means Halley answered again.
- The help bundle is ~62 KB gzipped (the shared schemas come with the scripted brain); the main app
  is ~316 KB.
- In `pnpm dev` the bundle is not built (the boot check then shows its plainest words); build once
  to try it.

## Slice 5 handover: what slice 6 builds on

- **Replay** files go in the case folder as `replay*` (retention and the cap evict them first); set
  `caseFlags().replayAttached` so issues get `help:replay-attached`. Cases that waited on a device
  have `queued_json` (`happenedAt` on Halley's clock, `deviceAt`, `clockOffsetMs`): line the replay
  up with it. Outage cases share `outage_id`; an outage issue's replay is per case (link them from
  the +1s).
- The help bundle (`src/help-lite/`) must stay free of React; if the replay viewer is needed on
  broken days, give it its own plain-DOM renderer there, or keep it in the app only.
- `deviceStorageLine()` says when the trail is partial (evicted / memory-only): the replay should
  say so too.
- The digest (`HLPD1 …`) is the only thing that leaves the church by hand; don't add replay data to
  it.

## Slice 6: replay

Replay (R10; concept §5 and its review additions, plus the replay parts of §4, §6 and §9). Owner
decisions 4 (Halley never reproduces problems itself; the issue carries the reproduction), 5 (step
strip, then medium fidelity B rebuilt from state, then A; the full replay stays in Halley; the issue
gets the masked step strip and an admin-only link; unmasked viewing by the person, Joy and admins),
10 (retention as admin settings) and 12 (the agent drafts, the developer approves) hold throughout.

### Shared (`help-events.ts`, `help-replay.ts`, additions to `help-feedback.ts`, `help-api.ts`)

- **One schema, two new kinds.** `state` (replay B: `screen`, `route`, `panel`, `draft {status,
  preview, changes, publish, busy, mode}`, `help {card, rhythm}`, `controls [{label, disabled}]`,
  `notices`, `turns` (a count), `scrollPct`, `vw`, `vh`) and `dom` (replay A: `cause`, `vw`, `vh`,
  `scrollY`, `nodes [HelpDomNodeSchema {p, tag, x, y, w, h, label, role, text (a length), ti, input,
  img, frame: preview|other, disabled, bg}]`, `truncated`). Top-level fields are ids, codes, fixed
  labels, numbers; words only in `inside`, which gains `title`, `turns [{who, text}]` and `texts`.
  `HELP_MEDIUM_EVENT_KINDS`, `isMediumEvent()`; recorder reasons `medium_shed_a`, `medium_shed_b`;
  `HelpRecorderStatus.medium {a, b: on|shed}` (optional). Route words `replay`, `repro`.
- **The replay builder** (`help-replay.ts`, used on the device and the server): `buildHelpReplay({code,
  events, server?, queuedOffsetMs?, layers?, notes?, masked?, maxSteps?})` → `HelpReplay` (`clock
  {offsetMs, source: requests|queued|none, samples}` = the median of the requests' measured
  `clockOffsetMs`, else the waiting tray's; `steps [{i, at (Halley's clock), t, kind, line (plain),
  masked (strip line), failed, requestId, label, state, frame, server[]}]`, `failure`, `states`,
  `frames`, `server [{at, component, level, code, requestId, runId, status, ms, text, step}]` joined
  by request id, echoed id, run id and the live message's `msgId`, `layers {strip, b, a, server:
  {state: present|none|shed|evicted, count, why}}`, `notes`). `maskReplay()`, `stepStripLine(ex,
  check)` (the masked line; the control plane's `stepStrip` now runs it through the gate),
  `stepPlainLine(ev)`, `labelWords(label)`, `storyboard(r, max)` (screens, taps, intents and the
  failure; keeps the failure when trimming; `ringFor(frame, label)`), `PREVIEW_NOT_RECORDED_NOTE`.
  API schemas: `HelpReplaySchema`, `HelpReplayUploadRequestSchema` / `…ResponseSchema` (`kept {a,
  b}`, `shed: none|a|ab`, `why`), `HelpReproResponseSchema`.
- `HelpReplayCheckSchema` (`state: passes|fails`, `at`, `commit`, `by`), `HelpIssue.replayCheck`,
  `replayCheckLine(check, code)` ("Replay now passes ✓", "Replay still fails", "Replay not rerun
  since the fix. Run `pnpm repro --case <code> --report`."). `HelpRetention.replayCaseMb` (4).
  `HelpHealthBoard.replayShedding` (`none|a|ab`).

### Control plane

- Migration **22**: `help_cases.replay_json` (`ReplayKept`: per layer `count`, `bytes`, `state`,
  `why`), `help_issues.replay_check_json`.
- **Kept apart** (`help/replay.ts`, `help.replays`): `takeMediumOut(body)` splits `state`/`dom` out of
  every intake step (frozen case, snapshot, later events) before the intake file is written, so the
  intake stays the small core case; `accept(row, events)` keeps them as `replay-b.jsonl` /
  `replay-a.jsonl` in the case folder (`CaseFiles.appendReplay|readReplay|writeReplay`),
  deduplicated, and sets `help:replay-attached` on the case's issue when the first medium layer
  arrives after it opened (`HelpIssues.replayAttached`, an `update_issue` through the outbox).
- **Shedding** (`shedding()`): a full disk (or the practice switch's `disk_full`) sheds both medium
  layers; Help's cap 90% used sheds A, 97% both; more than `HALLEY_HELP_REPLAY_LOAD` (8) replays in
  10 s (the reconnect storm) sheds A. One case keeps at most `replayCaseMb`: the oldest A frames go
  first, then the oldest B states. An `ENOSPC` while writing sheds both. The step strip (intake) and
  the server's lines are never touched; each shed layer says why in plain words (`SHED_WORDS`).
- **Retention** (`HelpService.retention`): replay files past `replayDays` go; then the cap evicts A
  (oldest first), then B, then closed cases' attachments; each eviction marks the layer `evicted`
  with why ("Removed after 90 days (Help's retention setting).", "Removed to stay within Help's
  storage limit.").
- **Watching** (`routes/help-replay.ts`): `POST /cases/:code/replay` (the people who may enrich: the
  person, a signed-out case by its code (30 uploads per 10 minutes signed out), editors, admins); `GET /cases/:id/replay[?masked=1]` for
  the person themself, Joy (editors) and admins, with words (masked on request); anyone else 404.
  `help.replays.build(caseFile, {masked})` adds the server's evidence lines (their `msg` inside),
  the waiting tray's offset, the layers' states, "the log was partial", `deviceStorageLine`, and the
  device's own shedding.
- **On GitHub** (`brief.ts`): the masked step strip (shared `stepStripLine` + the gate), a **Replay**
  section with counts and the full admin link `<HALLEY_PUBLIC_URL>/?view=help&case=<code>#replay`
  (owner decision: the path is sealed by the gate, then `withFullReplayLink` adds Halley's own address
  there and in the bundle's `inHalley`; the address stays a gate needle everywhere else), `help:replay-attached` from `caseFlags` (`CaseFile.replay`),
  and the bundle's `replay {strip, rebuilt, masked, inHalley}`. Medium events never go in the bundle.
  **Reproduction** (`reproductionOf`): `open` (route templates), `tap` (fixed labels), `type`
  (`<typed text n>` for actions that type), `intent`, `request` (method, route, outcome, status), up
  to the failing request, plus `failing`; the whole is sealed by the gate and held back (with why) if
  refused. "What leaves" says "(a replay with every word left out)" and "the full replay" stays.
- **"Replay now passes ✓"** (`issues.ts`): `/replay passes [commit]` / `/replay fails` comments
  (`parseReplayCheck`) → `recordReplayCheck` (the issue's `replay_check_json`, a gated
  `**Replay now passes ✓**` comment, a note on each case). The drafted "fixed" message comment carries
  `replayCheckLine`. Approval is not blocked by it (see open points).
- `GET /cases/:id/repro` (admins): the gated bundle and the command.
- Tests: `control-plane/test/help-replay.test.ts` (15: split at intake, upload and dedupe, signed-out uploads limited, who may
  watch, one clock and the join, masked, the issue's strip/link/label and nothing seeded, the label
  arriving later, the replay check, full disk, cap and load, per-case trim, retention by age and cap,
  the repro script from the gated bundle, tampered bundles, the CLI, verdicts).

### `repro/` (`pnpm repro --case <code>`)

- `repro/lib.mjs` (pure): `parseArgs`, `extractBundle(issueBody)`, `issueIsCase`, `readBundle(bundle,
  code)` (only steps of Halley's own shapes; anything else is dropped with a note, never run),
  `routeToPath`, `routeMatcher`, `verdict(failing, seen)` (`reproduced` exit 1, `passes` "Replay now
  passes ✓" exit 0, `not_reached` exit 2, `no_failure`), `reportComment`, `generateScript(code, read)`
  (a standalone ES module exporting `CODE`, `STEPS`, `FAILING`, `reproduce({chromium, base, email,
  session, executablePath})`; runnable as `node repro/out/case-<code>.mjs [base]`).
- `repro/repro.mjs`: finds the bundle (`--bundle`, `repro/cases/case-<code>.json`, or the GitHub
  issue carrying `<!-- halley-help case=<code> ` via `GITHUB_TOKEN`, `--repo`/`HALLEY_HELP_REPO`,
  `--github-api`/`GITHUB_API_URL`, `--issue`), writes `repro/out/case-<code>.mjs` (`--out`), runs it
  with Playwright from the control plane's dependencies (`--base`/`HALLEY_REPRO_BASE`, `--email` for
  dev login, `--session` for `:x`, Chromium from `HALLEY_REPRO_CHROMIUM` or
  `HALLEY_E2E_CHROMIUM_PATH`), and with `--report` comments `/replay passes|fails <commit>`.
  `repro/out/` and `repro/cases/` are git-ignored. The fake help GitHub lists issues with bodies.

### Web

- **Recorder** (`recorder.ts`): the medium layers stay within `mediumShare` (40%) of the device's
  bytes (oldest A frames trimmed before B states, never core events); `shedMedium('a'|'b')` for the
  rest of the page load when its overhead passes 60% / 85% of the budget, the kept bytes 85% /
  95%, the heap 75% / 85%, or (A only) storage is memory-only, before the recorder itself would
  turn off; `mediumAllowed`, `noteWork(ms)` (capture's cost counts), `status().medium`. A frozen case
  keeps its core events (512 KB) first and medium events within `maxCaseMediumBytes` (384 KB).
- **Capture** (`replay/capture.ts`, installed by `installHelpRecorder`): `setReplayState(part)` (the
  editor reports its draft, title and last six chat turns; the sheet its card id, rhythm and line),
  `captureReplayFrame`. B on screen changes, taps, failures, state reports and settled mutations; A
  likewise, at most one a second (failures excepted), skipped when unchanged; inputs never with their
  value, images gray, iframes as `frame` (the preview: `/p/` or "preview" in its title), 800 nodes at
  most, colors for big pieces and controls (≤ 150 computed styles).
- **The core case first**: `deviceEvidence` leaves medium events out; `mediumEvidence(recorder,
  frozen, budget)` (B first, up to half; then the newest A frames) goes with `sendReplay(code,
  frozen)` after filing and again when Help closes (`replay/send.ts`, `helpApi.uploadReplay`).
- **Views** (`replay/ReplayView.tsx`): `ReplayView` (layers line with the clock offset, notes and
  why, the scrubber with ‹ ›, the storyboard, *What they saw (rebuilt from Halley's state)*
  (`StateView`), *The Halley page (masked recording)* (`FrameView`, masked until **Show words**;
  the preview a labeled hatched box), the step list, *Halley's server at this moment* with joined
  lines bold), `Storyboard` (red ring, **It went wrong here**, a big arrow for the person),
  `ReplaySection` on every case page (**What happened (replay)**, **Watch it**; opens at `#replay` or
  after "See the full replay"). `replay/OwnReplay.tsx`: **Want to see what happened?** on every
  `found` card, built on the device from its own notes; **See the full replay** when filed
  (`HelpNavigator.openCase`). Developer panel: `replayCheckLine` above **Approve and send** and the
  repro command; board: **One replay: MB at most** and the shedding line.
- Tests: `recorder.test.ts` (+3), `replay/capture.dom.test.ts` (4), `replay/ReplayView.dom.test.tsx`
  (5), `case-payload.test.ts` (1); shared `help-replay.test.ts` (8).

### End to end

`tests/help-replay.e2e.test.ts` (1 journey, ~15 s): a person with a planted name types planted words
into Help, then Halley's own call answers 502 → the error card → Get help → the person's own short
replay (storyboard, arrow) → the issue in the fake GitHub with the masked step strip, the admin path,
`help:replay-attached` and nothing planted → the admin's replay (both medium layers present; masked
until **Show words**, then the planted words in a frame) → the person sees her own, a volunteer gets
404 → the fix merges and is live, the drafted message carries the repro instruction → `node
repro/repro.mjs --case …` finds the bundle on the fake issue, writes a script with nothing planted,
runs it against the stack ("Replay now passes ✓", exit 0) and reports `/replay passes` → the
developer's case page shows "Replay now passes ✓" above **Approve and send** → approved.

### Readings and open points

- **B "re-renders the real components with placeholder text"**: B is rebuilt from Halley's own
  recorded state into a schematic Halley screen (`StateView`: the screen, the draft's chips, the
  grayed-out controls by their labels, notices, the Help card, the chat turns) rather than mounting
  the editor's real components (which need a live draft, a runner and a preview). Words show for the
  people allowed to watch; masked, they are gray blocks.
- **A is keyframes, not a mutation stream**: a masked frame at each moment that matters and when the
  page settles, rather than rrweb-style incremental mutations. It keeps the device within its budget
  and is simple to mask by construction; it can miss something that appeared and vanished within a
  second.
- "Text masked by default": A starts masked for everyone, with **Show words** for the people allowed
  to watch; B shows words to them by default (it holds only titles, chat turns and Help's lines).
- **The admin link** is a full link (owner decision after slice 6): `HALLEY_PUBLIC_URL` plus
  `/?view=help&case=<code>#replay`, added after the gate seals the issue, and only there and in the
  bundle's `inHalley`. Halley's address is still held back anywhere else.
- **"Replay now passes ✓" does not block approval**: it shows above **Approve and send** and on the
  drafted comment. Owner question below. Decision 4 holds: Halley never runs the reproduction; the
  developer's `pnpm repro --report` (or a hand-written `/replay passes`) is the signal.
- The reproduction stops at the failing request (what came after doesn't reproduce it); taps whose
  control isn't on screen are skipped with a note; draft screens need `--session`; the site preview's
  own pages (`/p/:x/*`) are never opened.
- Replays filed from the waiting tray or the help bundle (broken days) carry the step strip only; the
  medium layers follow when the case is filed from the app. The help bundle does not render replays.
- Help-lite now bundles the capture module through `instrument.ts` (a few KB, no React).
- Owner questions: (1) should the issue's admin link be a full address (that needs the gate to allow
  Halley's own public address)? (2) should **Approve and send** wait for "Replay now passes ✓"
  (with a way around when the problem can't be replayed locally)?

## Slice 6 handover

- Every fidelity reads the one event log: add a new kind to `help-events.ts`, then its plain and
  masked line in `help-replay.ts`.
- `HelpReplays.shedding()` is the place to add other load signals; `SHED_WORDS` the wording.
- The reproduction's step shapes are mirrored in `repro/lib.mjs` (`cleanStep`); change both together.

## Fix round 1 (walkthrough review round 1)

Every Blocking and Should-fix item of the eight reviews (ruth, tomas, joy, imani, developer, ken,
blackout, expander), mapped to the commit that fixes it, or why not. Owner-wait items (FIX-1.md's
list) are left as they were and named here. Commits, oldest first:

| Commit | Theme |
|---|---|
| `4ad5ba9` | A: the bottom of a card fits the moment |
| `e52c513` | B: never state a cause Help didn't measure |
| `cfaf67b` | C: the publish window says when publishing doesn't start |
| `2c0a109` | D: the phone editor: point, tick, prepare, one goal, try again |
| `c1613fc` | E + G: Joy's world; rehearsals marked as practice |
| `5ec6969` | F + H: the gate leaves out a field, not the issue; the developer's issue tells the truth |
| `a3f68bf` | I: `pnpm repro` proves something (failed before, passes after, or couldn't reproduce) |
| `34c7419` | J: the replay for people |
| `5185edf` | Should-fix batch (the /help page, "Show me where", restart grouping, goal grid, tray labels, the assistant's Didn't work chip) |
| `afe9217` | e2e proof (practice marking, a gate-held field, exact request-id match); summary holds named; stuck vs broken truthful |
| `ac60355` | Plain error words first; news on the Help tab; the issue closes when people are told; since-last-good names its request |
| `f3514ce` | Broken days: one outage one issue, "From the phones", tray replays, the hang rehearsal's banner |
| `1a756f7` | The failure's own replay frame; office links for the office; the /help page's limits said |
| docs commit after `1a756f7` | Help docs reviewed, three screenshots retaken, this section |

K, L and M have no commits of their own: K (disabled-control answers send nothing) is in `4ad5ba9`
and `5185edf`, L (the extra question, "Here's what I'll send" from the short path) in `4ad5ba9` and
`5ec6969`, M (tracker labels on a phone) in `c1613fc`.

### Where reviewers disagreed (chose the one closer to CHARTER.md)

- **The case page's order** (Joy: the person and her helper panel first; Developer: the brief
  first). CHARTER puts the person first and keeps developer words away from people. Chosen: the
  page reads for the person; for admins a one-line developer bar sits at the top (triage, issue
  number, repro state) and the full brief is folded under "For the developer" (`5ec6969`).
- **Simple mode** (Ruth: no banner unless the AI is really down; Expander: say why a card was
  scripted). Chosen: Ruth's. The "Simple mode" line shows only for the real AI-away reasons
  (`e52c513`); a refused agent answer quietly falls back to the scripted card.
- **The welcome back** (Tomás SF6: say when and where). Owner decision 14 keeps the welcome back to
  one line without times; left as decided.

### Ruth

Blocking: 1 "I've told Sam" then Send it, `4ad5ba9`. 2 "Everything is fine" after a failed
publish, `e52c513` (the lights name the failure or say "I couldn't see why yet"). 3 seven extra
controls on every card, `4ad5ba9`. 4 "I'm not sure" where it makes no sense, `4ad5ba9`. 5 her
replay is a developer screen, `34c7419`. 6 the publish window says nothing, `cfaf67b`. 7 her case
page talks about her, `c1613fc` (the helper panel only on other people's cases). 8 tracker words
cut off, `c1613fc`.
Should fix: 1 what happens next, `4ad5ba9` (ticket: "Sent to … You'll see it move in My help.").
2 Help over the thing it explains, `5185edf` ("Show me where" closes the sheet and outlines the
control). 3 restart among the gentle choices, `5185edf` (under "More things to try", "Restart my
draft (keeps your words)"). 4 Simple mode, `e52c513`. 5 "What Sam will get" jargon and the goal
cross, `e52c513` / `5ec6969` (plain labels, the one question asked). 6 two Try agains, `2c0a109`. 7 "23:41 to
23:41", `c1613fc`. 8 offline tray label, `5185edf`. 9 nothing says the waiting report went,
`e52c513` / `c1613fc`. 10 technical words: HTTP status under More `ac60355`; "(0.0 s)" `e52c513`; office
links only for admins and contacts `1a756f7`. 11 Help tab and pill cover the screen, `ac60355`
(a small New badge on the tab; the tab itself unchanged, see below). 12 picture tiles wrap,
`5185edf`.

### Tomás

Blocking: 1 pointing does nothing on the phone, `2c0a109` (e2e: "phone editor pointing"). 2
prepare hides what it prepared, `2c0a109`. 3 two goals at once, `2c0a109`. 4 "I've told Sam" next
to Send it, `4ad5ba9`. 5 the footer takes half the screen, `4ad5ba9`. 6 Try again drops him at the
top, `2c0a109`.
Should fix: 1 phone tracker, `c1613fc`. 2 the tray never says Sent, `e52c513` / `c1613fc`. 3 offline report
mislabeled, `5185edf`. 4 Simple mode, `e52c513`. 5 "Didn't work" by Send, `5185edf`. 6 welcome
back when and where: not changed (owner decision 14, above). 7 preview stopped but lights fine,
`e52c513`. 8 "Fixed it" ends there, `4ad5ba9`. 9 Text Joy below the fold, `e52c513` ("Tell
someone" above the optional pick). 10 Help's taps in his replay and repro, `34c7419` / `5ec6969`.
11 "Request failed (HTTP 502)", `ac60355`.

### Joy

Blocking: 1 the office-log call vanished, `5ec6969` (the gate counted Halley's own log wording as
inside words; it now leaves a distrusted field out and says so) and `c1613fc` (the log reads back
what she wrote, with Change it). 2 one sitting became five cases, `c1613fc`. 3 her card talks
developer, `c1613fc`. 4 "Help them now" without a goal, `c1613fc`. 5 passing a stuck case to Sam
by hand: owner-wait ("Joy sending a stuck case by hand"), not built. 6 the outage message,
`c1613fc` (span words, who it goes to) and `afe9217` (never "It's fixed" for a rehearsal).
Should fix: 1 "You've been told" on her board, `c1613fc` ("Person told", shorter stage names). 2
"Ask Joy now" at midnight: owner-wait (out-of-hours "Ask Joy now"); "they" is now her name
("Joy usually replies within a day"), `c1613fc`. 3 Ruth sees the helper panel, `c1613fc`. 4 the
call sheet and office card weren't shown: they are real pages (`#call-sheet`, `#office-card`);
the walkthrough captured the wrong frame, nothing to change in code; the card's wording changed
in `1a756f7`. 5 the office log keeps no readable record, US dates, `c1613fc`. 6 her board is the
developer's board, `c1613fc` (developer parts under one admin fold). 7 two "file for someone"
boxes, `c1613fc` ("Someone rang or emailed you?"). 8 steps in a muddled order and "Workaround
given: none", `c1613fc`. 9 "Ask the office now" with nobody set up, `4ad5ba9` ("Ask a person",
and who will see it).

### Imani

Blocking: 1 the footer drowns the question, `4ad5ba9`. 2 the most important failure is silent,
`cfaf67b`. 3 Help states causes it doesn't know, `e52c513`. 4 Ruth's replay is a developer tool,
`34c7419`. 5 pointing and preparing on the phone, `2c0a109`.
Should fix: 1 the progress bar: owner-wait ("progress meter"), unchanged. 2 jargon in "What Sam
will get", `e52c513` / `5ec6969`. 3 the receipt's next step, `4ad5ba9`. 4 "Fixed, and you've been told",
`c1613fc` ("It's fixed. Thank you for spotting it."). 5 tracker labels, `c1613fc`. 6 the pill
covers content, `ac60355`; tucking the Help tab itself when it overlaps content is not done (the
tab keeps its place; a moving tab was judged riskier for finding Help than the overlap). 7 "Show
me how" disappears with the agent, `4ad5ba9` (it belongs to the card frame). 8 the wrong guess has
no pictures, `5185edf` (No, something else goes to the picture grid). 9 the /help page form,
`5185edf` (one question per screen). 10 "Is that right?" about device notes, `e52c513`. 11 the
struggle pulse on scrubbing, `34c7419`. 12 the recorder-off message blames the device, `e52c513`.

### Developer

Blocking: 1 "seen live" points at the wrong requests, `5ec6969` (exact id match; e2e in
`afe9217`). 2 triage blames the wrong layer, `5ec6969`. 3 the evidence misses the failure,
`5ec6969`. 4 other people's traffic, `5ec6969` (labeled "not matched by request id", counts
only). 5 the fingerprint splits one bug, `5ec6969` (v2: minified names dropped to the file, the
status code, Help's own steps left out); source maps: owner-wait. 6 repro passes without
reproducing, `a3f68bf`. 7 Halley and GitHub disagree, `5ec6969`. 8 a held case never reaches him,
`5ec6969` (opens without the field, says which and why; e2e in `afe9217`; the technical summary
the gate refuses is now named too, `afe9217`). 9 rehearsals open real, unmarked, critical issues,
`c1613fc` / `5ec6969` (marked, labeled, left open; close-on-practice-end is a setting, off). 10 one
502 on one phone is "critical", `5ec6969` (severity from the evidence).
Should fix: 1 the case page leads with the person, `5ec6969` (disagreement above). 2 numbers,
`5ec6969`. 3 Seen goes stale on +1, `5ec6969`. 4 goal not known, `5ec6969`. 5 the issue stays
open after the fixed message, `ac60355`. 6 the enormous bundle, `5ec6969` (compact, size shown).
7 plurals, `5ec6969`. 8 "Still happening? yes", `5ec6969`. 9 "logs 0 MB", `5ec6969` (KB). 10
Listen closer shows no state, `5ec6969`. 11 the recorder switch, `e52c513` (on the Help panel;
the environment variable still wins). 12 versions unknown: the app build is filled in now; the
service worker version and Astro stay "unknown" until those parts report a version (not built).

### Ken

Blocking: 1 refs don't resolve, `5ec6969`. 2 the failing request missing, `5ec6969`. 3 time-window
traffic, `5ec6969`. 4 the fingerprint's parts, `5ec6969` (source maps: owner-wait). 5 Help's own
activity dominates, `34c7419` / `5ec6969`. 6 the lights can't see the failure, `e52c513`. 7
rehearsed faults leave no server trace: owner-wait ("the practice switch logging faults
server-side"). 8 the recorder's status, `e52c513`.
Should fix: 1 exported line fields, `5ec6969` (route, method, status, code on every line). 2
bundle size, `5ec6969`. 3 Replay A misses the failure, `34c7419` (a frame on typing and sending)
and `1a756f7` (a failed step uses the frame taken just after it). 4 rebuilt screens use ids,
`34c7419`. 5 Listen closer state, `5ec6969`. 6 "logs 0 MB", `5ec6969` (KB; per-component file
counts are not shown yet). 7 outage window precision, `c1613fc`. 8 time-window evidence crosses
people, `5ec6969`. 9 since last good, `ac60355` (names the request it is based on).

### Blackout

Blocking: 1 a rehearsal becomes a real outage, `c1613fc` / `afe9217`. 2 the gate holds a case
forever, `5ec6969`. 3 one outage, several issues, `f3514ce` (most-broken cases filed straight away
join the open outage). 4 the outage issue has no evidence, `f3514ce` ("From the phones") and
`5ec6969` (codes in the snapshot, the phone's last answer); practice log lines: owner-wait. 5 the
rehearsal never exercises the real failure: owner-wait ("a real stop-the-server rehearsal"). 6
verdicts state unmeasured things, `e52c513`.
Should fix: 1 the hang rehearsal has no banner, `f3514ce`. 2 gstatic filtered, `e52c513` ("I
can't tell"). 3 "(0.0 s)", `e52c513`. 4 Text Joy below the fold, `e52c513`. 5 Copy report shows
nothing, `c1613fc`. 6 a tray case goes silently, `c1613fc`. 7 the recorder's shed rule, `e52c513`.
8 "/help works even when Halley won't open", `5185edf` / `1a756f7`. 9 the stitched trace hides
the failure, `5ec6969`. 10 US dates in the office log, `c1613fc`. 11 "Replay now passes" on a
transient 502, `a3f68bf`. 12 broken-day cases carry only the step strip, `f3514ce` (the tray sends
the frames the phone holds; Background Sync sends from the service worker, which still sends the
case only). 13 "Ask the office now" with no contacts, `4ad5ba9`. 14 iPhone wording never captured:
not done; this environment has Chromium only (no WebKit). The iPhone line is covered by the tray
unit tests.

### Expander

Blocking: 1 walking alongside buried under send, `4ad5ba9`. 2 pointing and prepare on the phone,
`2c0a109`. 3 the medium replay is a placeholder and mostly Help, `34c7419`. 4 "Replay now passes"
proves nothing, `a3f68bf`. 5 the brief forgets what Help knew, `5ec6969` (confirmed goal, repairs
tried, workaround, seen count).
Should fix: 1 Simple mode, `e52c513`. 2 "Show me how" disappears, `4ad5ba9`. 3 the lights never
check what failed, `e52c513`. 4 polling fills the trace, `5ec6969`. 5 "Try it while I watch" and
the live tail: Listen closer is built; making "Try it while I watch" a default is owner-wait. 6
the known-problems moment: the full card ("This is a known problem… you're the 2nd", workaround
first) is built and shows when the case matches a known issue; the walkthrough's case wasn't on
the shelf yet. 7 the thank-you trail ("earlier today"), `2c0a109`. 8 Joy's board wording and two
forms, `c1613fc`. 9 the helper panel on Ruth's own case, `c1613fc`. 10 settings split three ways:
the recorder switch joined the Help panel (`e52c513`); the model stays in Admin → Models and
retention on the Help board (not moved this round). 11 "Here's what I'll send" from any send,
`4ad5ba9` / `5ec6969`. 12 typing stays a side door: unchanged (each typed answer is reflected back
as a card); a second typed turn is for the next walkthrough to capture.

### Owner-wait items, unchanged

Approve-and-send blocking; source maps on the server; rehearsal issue auto-close / Halley-only
(left open, labeled; close-on-practice-end is a setting, default off); a real stop-the-server
rehearsal; the practice switch logging faults server-side; undo for mis-tapped reports; opening
the short card by itself on failure; quick card default on phone; "Try it while I watch" default;
volunteers seeing the lights chain; "Restart my draft" for every volunteer; the progress meter;
which replay view the person gets; Joy sending a stuck case by hand; editors seeing developer
sections; out-of-hours "Ask Joy now"; a signature look.

### Found while fixing

- A 5xx on a route no rule knows was filed as "stuck" and kept in Halley while the card said "Sent.
  The developer has it." It is broken now (it goes to the developer), and a stuck moment's card
  says "Noted. This stays in Halley…" (`afe9217`).
- Evidence collection read the log files before this process's buffered lines were written, so a
  fresh failure fell back to a time window. It writes them first now (`afe9217`).

## Fix round 2 (owner decisions, round 2)

Every round-2 decision (CONCEPT.md, "Owner decisions (round 2)", 23 to 41) mapped to the commit that
builds it, then the fix-round-1 leftovers. Each code commit is followed by a docs commit (the help
documents reviewed against it). Commits, oldest first:

| Commit | Decisions |
|---|---|
| `dda3629` (docs `6fa6441`) | 23, 24, 26 |
| `024ca0b` (docs `3071b8c`) | 25 |
| `338ca3f` (docs `b675f5c`) | 29, 30 |
| `2b86deb` (docs `353ac35`) | 31, 32, 33 |
| `c4cc8b2` (docs `9b8b580`) | 27, 28, 34 to 41 |
| `fb24301` (docs `bb639f7`) | fix round 1 leftovers |

### The decisions

- **23** Approve and send waits (`dda3629`). The button is grayed out until the replay check reads
  "failed before ✓ · passes after ✓" (`replayCheckProvesFix`), with *Approve and send waits for the
  replay check* above it. **Can't be replayed, send anyway** sends with one tap; the message keeps
  `sentAnyway` (who, when, why) and the issue gets "**Sent without a replay check.**" naming the
  GitHub login, or "an admin in Halley" (no names leave; the name stays on the message in Halley).
  `/fixed-message ok` follows the same rule (Halley answers on the issue that it waits);
  `/fixed-message ok anyway` overrides.
- **24** Rehearsal issues close themselves (`dda3629`): the fix-round-1 setting now defaults on;
  switching practice off runs the GitHub pass at once, and each `help:practice` issue closes with
  "This was a practice run: an admin was breaking Halley on purpose, and nothing was really down."
- **25** Source maps on the server only (`024ca0b`). `vite build` makes hidden maps (no
  `sourceMappingURL`) and a build plugin moves them from `dist/assets/` to `packages/web/sourcemaps/`
  (never served; copied into the control-plane image, `HALLEY_WEB_SOURCEMAPS`); every `.map` request
  is a 404. `help/sourcemaps.ts` decodes them (no new dependency) and maps minified frames to the real
  file, line and function (named from the caller's call site) when the case file is read, so the
  brief, triage, bundle and fingerprint use real names; the maps never leave. Fingerprint v3. A real
  Vite build rebuilt after unrelated code changed keeps the fingerprint (`help-sourcemaps.test.ts`);
  the e2e checks no script points at a map, every `.map` is refused and the server holds them.
- **26** Open without the field (`dda3629`): already the default from fix round 1; comments say it
  is final; no new setting (`wait_for_admin` is the outbox's own "Send without it" path).
- **27** Only the pulse (`c4cc8b2`): a frozen case (a failure the person just caused) pulses the Help
  tab and the matching "That didn't work" pill for 12 s; nothing opens by itself.
- **28** The undo (`c4cc8b2`): after "That didn't work"/"Didn't work" Help's queue is held about ten
  seconds ("Sending in … s. Tapped it by mistake?" **Undo**). Undo files nothing and sends nothing
  ("Taken back. Nothing was sent."); only a quiet note (`withdrawn`) stays under "Where people get
  stuck".
- **29** The real stop (`338ca3f`). See below.
- **30** Practice log lines (`338ca3f`): every rehearsed failure logs an error line with its practice
  code (`PRACTICE_SERVER_502`, `PRACTICE_SERVER_HANG`, `PRACTICE_PREVIEW_DOWN`, `PRACTICE_AI_529`,
  `PRACTICE_EMAIL_REFUSED`, `PRACTICE_GITHUB_401`, `PRACTICE_DISK_FULL`, `PRACTICE_REAL_STOP`) and the
  request's id (the 502 and the hang read the phone's `X-Request-Id` before Halley's own middleware);
  the case evidence matches it by id. Readings that are not failures (the lights, the preview's own
  health poll) don't log.
- **31** Time-window lines in full (`2b86deb`): every line of the window goes (allowlisted fields,
  other sessions' request ids included), each line from another session marked `notMatchedById`,
  the section labeled "not matched by request id" with how many came from other sessions; the
  counts-only `otherTraffic` of fix round 1 is gone.
- **32** Stuck cases by hand (`2b86deb`): **Send to the developer** on a stuck case for editors and
  admins (`sendCase(…, 'contact')`); it still never goes by itself.
- **33** The board's sections for everyone on it (`2b86deb`): the fix-round-1 admin fold is gone;
  editors see GitHub, the outbox, disk and retention, read only ("Only admins can change these.");
  `GET /health-board` and `GET /retention` are open to editors, changes stay with admins.
- **34** Unchanged and confirmed: the lights' sentence first, the chain behind Show me, for anyone
  (the component has no role branch; the e2e "the lights" runs as a volunteer).
- **35** "Ask Joy now" out of hours (`c4cc8b2`): it goes to Joy at any hour; `contact-hours.ts`
  reads the hours an admin wrote ("Mon to Fri, 9 to 1", "Mon-Fri 9am-5pm", "Weekdays 9:30 to
  13:00", …) and the phone says, on its own clock, "Joy isn't in just now and will see it tomorrow
  from 9:00"; hours it can't read are quoted back.
- **36** The person's replay (`c4cc8b2`): the storyboard with "where Halley stopped" is always what
  the person's case shows first (also when opened at `#replay`); **See the full replay** opens the
  full replay.
- **37** "Restart my draft" (`c4cc8b2`) is offered only after "Restart my draft's preview" was tried
  and didn't help (also straight from that restart's result card); a draft that won't open tries the
  preview restart first.
- **38** The quick card on a phone (`c4cc8b2`): after an error, on a narrow screen, the first card
  is the short card ("That didn't work. I've told …", "Here's what you can do now"), with **Walk me
  through it** for the full walk.
- **39** "Try it while I watch" right away (`c4cc8b2`): among the first things to try; its card
  offers "Yes, I'll try it now" and "Next time" as equal choices ("Save it for later" renamed; Skip
  stays, it is always optional).
- **40** The status line (`c4cc8b2`): "Looking at: publishing", "Trying: your draft's preview",
  "Ready to send: …", "Sent: …" in place of the four-segment meter (not "Sent" during the undo).
- **41** The ticket stub (`c4cc8b2`): `TicketStub` (Help's green, a dashed tear line with two
  notches, the code large; read out as "Your reference code: H L P, …") on the sent ticket, **Here's
  what I'll send**, My help's rows and the case page; on the printed office card (an example code,
  "Read it out when you call."); on the issue as a small text stub (`ticketStubText`) at the top.

### The real stop (decision 29)

**Really stop Halley** (admins, under the practice switch; one confirm card; 2, 5 or 10 minutes):

1. `PUT /api/help/practice/real-stop` writes `help-practice-stop.json` in the data folder (since,
   until, who; written atomically), logs `PRACTICE_REAL_STOP`, flushes Help's evidence and shuts
   the control plane down cleanly (in-flight requests finish, SQLite closes, logs are written), then
   exits with **code 75**.
2. Whatever runs Halley starts it again at once. In Docker that is `restart: unless-stopped` (the
   compose files also set `HALLEY_HELP_REAL_STOP=on`, which is what offers the button). The new
   process reads the note and **waits without listening** until `until` (`HELP_REAL_STOP_WAITING`),
   so phones see a real outage (connection refused: "Halley's server can't be reached"). Docker's
   health check reports unhealthy meanwhile, which `unless-stopped` does not act on. Restarting the
   container meanwhile changes nothing (it reads the same note); deleting the note ends the wait
   within a second; a note asking for more than 15 minutes is ignored.
3. Back (`HELP_REAL_STOP_BACK`): the note becomes `help-practice-stop.done.json` with `backAt`, and
   its window is remembered as practice, so reports left on phones meanwhile are rehearsals, their
   outage issue is `[practice]`, and it closes itself (decision 24).

Nothing is lost: phones keep reports in the waiting tray; case files are written before the stop
(intake writes first, evidence is flushed); drafts live in the workspaces (Docker) or on disk (local)
and their sessions resume. Without something that restarts it (no `HALLEY_HELP_REAL_STOP=on`, or a
process that didn't register the stop handler, as in unit tests), the panel says why and offers
nothing. The e2e harness can restart the control plane like Docker (`restartLikeDocker`: the same
port, on exit 75); `help-broken.e2e` stops the real process, checks the help page's verdict and the
tray, the case filed after it is back (marked practice), the practice outage issue opened and closed,
and that a draft and an earlier case are still there. Seconds instead of minutes are allowed only
with `HALLEY_HELP_PRACTICE_QUICK=1` (the e2e).

### Fix round 1 leftovers (`fb24301`)

- Versions in the brief: the Service Worker version the phone ran (from its `halley-shell-<version>`
  cache, recorded on `service_worker` events as `sw-<version>`) and the Astro version the site
  declares (its `package.json` on the base branch, read at most hourly; `HALLEY_ASTRO_VERSION` wins).
  The bundle's "event schema" now gives the event schema's version (it gave the fingerprint's).
- Per-component log file counts on the Help board ("Log files: control-plane 3 files (30 MB), …").
- Settings in one place: the Admin Help panel names Help's model with **Change Help's model** (it
  scrolls to and focuses the model picker) and says retention is on the Help board. The settings
  themselves were not moved (the model stays with the other models, retention on the board).
- The Help tab tucks away to a small "?" while it sits over the page's content (checked with
  `elementsFromPoint` on scroll, resize and every 3 s); full size when pointed at, focused, pulsing,
  or clear. It stays where it is and keeps its name for screen readers.
- Tray cases sent by the Service Worker carry their replay frames: a waiting case keeps the frames
  the phone held when it was left; the page and Background Sync both post them after the case.

### Found while fixing

- `help-broken.test.ts` "joins it" raced (two cases sent at once could open the outage issue in
  either order; only one carries the help page's check); they are sent in order now (`338ca3f`).
- Decision 31 changes what an issue may carry for time-window cases: other sessions' request ids and
  routes now go to GitHub (labeled). They are Halley's own ids and route templates, never names,
  words or user ids.
- The tucked Help tab first swapped its "?" for "Help" as the pointer arrived, which removed the
  node the press began on, so the tap was lost (the full e2e's phone pointing test caught it). Both
  labels are now the same nodes without pointer events of their own (`5a477d2`).
- Results at the end of the round: `pnpm build`, `pnpm typecheck` and `pnpm test` pass (shared 64,
  astro-dev-edit 347 + 5 skipped, web 406, control-plane 430, workspace-runner 209); the full e2e
  passes (11 files, 93 tests, including the new `help-round2.e2e.test.ts`); the silent-catch and
  log-code checks and the help-document steps pass.

## Fix round 3 (walkthrough review round 2, owner decisions 42 to 57)

The second walkthrough review (`wt-review-2/FIX-2.md`, eight personas) mapped to commits, then the
owner's answers (decisions 42 to 57, recorded in CONCEPT.md in `a92da57` and `05956d2`), then what was
not done and why. Two items were decided by the coordinator with the owner's knowledge: the undo is
for the "That didn't work" pill only, and a person's full replay is a person's version.

### Blocking themes

| Theme | Commits | What changed |
|---|---|---|
| C Help never breaks the app | `92f69c8` | `useHelpPlace` cleans odd data (`safe.ts`: a drafts list that isn't a list, odd entries, a place that can't become JSON) and never throws; the tucking check and nudge are guarded; the tab, badges and practice banner sit in a quiet boundary with a plain Help tab as fallback; a failure is noted once as `HELP_INSTRUMENT_FAILED` (source `caught`). An issue whose top frame is Help's own says "Halley Help itself caused this" and is `area:help`. |
| A Undo honesty | `3b058cb` | During the undo the card says "I'll tell Sam in 8 s", the bar and status line "Sending to Sam in 8 s", no tick; after Undo the status line reads "Taken back: nothing was sent". The status line wraps, says "Told Sam about publishing" / "Kept in Halley" / nothing when there is nothing to say. |
| D Request-id chain on broken days | `d4eb4fc`, `ec3b0f2` | The help page's ping, preview check and practice question go through `tracedFetch` (the phone's id, recorded, no case of their own); the tray's sends carry an id; the Service Worker stamps Halley's own page loads (`b-sw…-n`) and tells the help page (`halley-nav`), which records the failed load. Outage cases add the server's lifecycle lines (stop, start, rehearsed faults) in a window anchored on the first failed request; the triage names a stop or restart; "From the phones" says when it went dark; the snapshot keeps to the outage's window. |
| G Replay check truthful | `e338edf`, `3b3384b` (decision 42) | An issue remembers its reported build (migration 24). A pass counts only after a failure, on a build with the fix (fix commit, or one GitHub says contains it), not "in front of Halley", and (42) a simulated "before" only for failures in Halley's own code. `pnpm repro` reports "Not proof" (exit 6, `in-front`) and a wrong `--commit` (exit 7). Halley shows "Not proof: …" in red; the GitHub comment says where each half ran. |
| H One consistent brief | `0df93a3`, `561ba31` | One tried record (repairs, tries from cards) for Joy, the brief, the case page and the issue; "Confirmed by the reporter" only with a confirmed goal; the case page takes the issue's cause and confidence together; "Reproduced" follows the replay check (case page and issue body); the same open questions in both; the person's case page in their words ("What Help noted" as sentences, no "goal ×"); the stitched trace folds Help's taps and says when the server finished a request the browser gave up on. The one-tap "Right?" on the receipt was superseded by decision 49. |
| F Rehearsals end cleanly | `4aa3b77`, `0c4c014` (46), `5e62809` (47) | The banner goes when Halley says the rehearsal is over (help page and app); a live case is practice only by the server's exact clock or a failure inside the window; real and practice cases never share an issue; rehearsal reports are not "others had trouble". (46) practice cases leave My help and the board when the rehearsal ends. (47) the real stop is announced 10 s first; open phones remember it and keep the banner until Halley is back. |
| E One 502 is not an outage | `94801af` | A live case from a 5xx the device saw answered, with the lights' server check fine and no open outage, is "[help][broken][auth] One request failed while Halley answered", severity medium. The help page, tray, office log, email and an open outage still make outage cases; (52) a `/help` "Halley won't open" report stays most-broken. "Still happening?" means the last hour. |
| I Hand-sent stuck case | `7bbbc8e`, `49685a1` (45) | The confirmed goal (picked or in Help's own words) is the issue's goal and title ("[help][stuck][app] Start a new draft"); the fingerprint names the situation when there is no code. (45) Joy's optional reason goes to GitHub through the gate under "Why the office sent it", held back by name when distrusted, and never used as a needle against the rest. |
| J Stuck-note honesty | `2354348`, `da54f1c` (48) | The tray pill asks where the report went: "reached Sam" only when it did; a stuck note "is in Halley for Joy. It didn't go to Sam."; it goes after 20 s. A stuck note's receipt says "What stays in Halley for the office:". (48) a report that waited on the phone because Halley was failing always goes to the developer. |
| K Help never covers | `572e804` | The tab stays its small "?" over content while pulsing; the tuck check samples the whole tab; news is a dot on the tab and a line in the sheet; reduced motion gets a still ring; the "Done" strip docks at the top and goes after a few seconds; a "Next: …" strip goes with its screen; "Didn't work" beside the assistant asks what didn't work; no "I'm not sure" on the quick card. |
| L Recorder off | `bd3504f`, shrunk by `ec30304` (decision 65) | With Help's notes off, a failure Help opened from is named as unseen, never "everything is fine"; "Want to see what happened?" is hidden when nothing was kept. After decision 65 "off" only happens when the recorder turns itself off to protect the device. |
| M Typed words | `aa1ef5a` | 'So: "…". Right?' reads back the person's own words; a matched answer is said quietly under them. |
| B One code | `e3f70e3` (decision 44) | "That didn't work" right after its action failed, and the pulsing tab, open Help on that failure's case: the error card's code is the case's code. |

### Owner decisions 42 to 57

- 42 `3b3384b`; 43 `5481c89` (a button for the developer: "Halley is answering again; please try once more.", the issue says there was no code fix to replay and closes; never the "fixed" message); 44 `e3f70e3`; 45 `49685a1`; 46 `0c4c014`; 47 `5e62809`; 48 `da54f1c`; 49 `561ba31` (the goal is asked before anything is sent when Help can't tell it; the case waits behind it and takes the answer; the undo starts after; the receipt no longer asks the goal).
- 50 `13a3fb3` (ending card "Halley is back, your report went." with **Back to Halley**; with `de87758`: "Sent" once, no Tell someone now or Check again once settled; the banner clears in `4aa3b77`).
- 51 `eead1b8`, `6a319c3` (descoped). Removed: `phone` and `hours` from contacts, `contactHours` from the status, `hours` from "Ask … now"'s answer, `shared/contact-hours.ts` and its tests, Text and Call (`sms:`/`tel:`) in the tell panels, the help page, its tray and `/help`, the help page's "Show QR code" digest, the out-of-hours wording and the receipt's "usually looks at these" line. Added in their place: **Email …** (`mailto:` with the code and the report) and the contacts' emails in the admin's order. The office card keeps its QR to `/help` (`uqr` stays for that).
- 52 kept as is (no change); 53 `6a22ba4`; 54 and 55: nothing built (as decided); 56 `6a22ba4` (layer B and every storyboard show Halley underneath with one "Help was open" chip).
- 57 `d66a70a` (descoped). Removed: the "This is a known problem" card and the known-problems shelf (`GET /api/help/known`, `HelpKnown`, the agent's `known_problems` tool and its prompt line), workaround answers in the scripted situations and the card after one, the agent's `workaround` action, the `workaround` field on cases and enrich requests, workaround words on Joy's card and replies and in the issue's severity and "Already tried", "Known problems right now" on the board, "Here's an easier way" (a won't-fix is now "Not planned": "This won't change soon. Thank you for telling us."), `workarounds.ts`, and the tests for those parts. The `workaround` column stays in the database, unused. Kept: fingerprint folding (+1, Seen), repairs and try options.

### Should-fix items done

`de87758` (receipt wording, "Ask a person (on the Help board)", no "Reply to Someone" for a /help report, "Your phone was offline" on the help page, readable Seen, no "frames -"), `f1f04a5` (the person's full replay: no times, codes or internal names, fits 390 px, drawn panels), `b4f464c` (plain read-only retention, "HLP-XXXX-XXXX" example, outbox drains behind a new issue and says why rows wait), and in theme commits: "Sent without a replay check." with a capital, no stale replay instruction after a send, the help page's `/help` line no longer says "ring the person below".

### Not done, and why

- Held by the coordinator pending the Pruner's audit (adds scope), then not built: per-person ticks in the outage kit, Listen closer's on/off state (Listen closer itself is gone, decision 60), extra replay frames (Help-closed and typing frames), per-goal "Try again" labels, runner log codes, ticket stubs on broken-day pages, the agent re-reading the issue on each +1, a real disk-full drill (also decision 55), an iPhone (WebKit) run, Joy's "Help them now" and "Try it while I watch" capture frames, "Ask Joy at night: show me the next step", two message boxes on Joy's case, frames by hash in the fingerprint line, "Likely cause (likely)" wording, the stack list in the issue body, the clock-offset sample count.
- "mark callers Joy must ring": dropped by decision 51b.
- The audit's item 4 (one record of what Help knows read by every screen) is built only where it was cheap: one tried record (H), one cause and confidence (H), one status sentence (A/J). A single shared case-knowledge object across web and server was not built this round.
- "Change Help's model" not moving to the picker was not reproduced in tests (the link already scrolls and focuses the element when it is on the page); left as is.
- No e2e for theme L (the recorder only turns itself off under load or after its own errors, which a browser run can't cause on demand); unit and DOM tests cover it.
- Screenshots: the Help board was retaken in `246aea2` (no "Known problems right now"). The others that show old wording (the Help sheet's "Looking at: what you were doing", Text/Call on the help page) were not retaken; the text and captions around them are up to date.
- Proxy logs (54): not collected, as decided.

### Found while fixing

- `recordReplayCheck` used the issue record passed to it, which went stale when several comments arrived in one sync (the second saw no "failed before"); it reads the issue afresh now.
- The gate's needles included every typed answer, so a reason Joy typed would have held back unrelated sections as "words from inside the church"; the office reason is checked on its own and excluded from the needles.
- Help's own `/api/help/status` polling counted as "routine requests" in the evidence table; with decision 53 it is in the "+N Help lines" count.

### Owner decisions 58 to 67 (scope cuts)

Recorded in CONCEPT.md in `82691b5` (decision 10's separate settings superseded by 64). Each cut
removed the code, its tests (rewritten as "Changed by design" tests that the thing is gone), e2e
lines, docs and settings; `packages/control-plane/test/help-scope-cuts.test.ts` checks the removed
routes, tables and settings stay gone. Migration 25 drops what the cuts left in the database:
tables `help_asks`, `help_brief_examples`, `help_pseudonyms`; columns `help_cases.still_asked_at`,
`still_answer`, `heartbeat_at`, `same_as`, `claimed_email`, `tray_ids_json` and
`help_issues.confirmed_fixed_json`, `useful`, `heartbeat_at`, `root_key`, `duplicate_of`; settings
`help.listen`, `help.recorder_off`.

| Decision | Commit | Removed |
|---|---|---|
| 67 voice notes only | `d1be01e` | **Add a voice note** on the receipt (MediaRecorder, speech recognition), its playback in My help, the `voice` attachment kind, `transcript` on attachments, the transcript in the receipt sentence, the trail and the gate's inside text, audio file types on the server. Screenshots and Help's memory stay; the sheet's "Say it" dictation is not a voice note and stays. |
| 66 `/ask` and numbered email questions | `fdcaf09` | The `/ask` comment and its parser, the tap-question on the person's case, Joy's card and the developer's page, `POST /asks/:id/answer`, `HelpAsk*` schemas, `help_asks`; the numbered questions emailed to someone who wrote in (`HELP_EMAIL_QUESTIONS`, `emailQuestionsText`, `parseNumberedAnswers`) and the `/ask` line in the brief's footer. A reply on a Help email thread now goes into the case as the person's words (`emailReply`). |
| 60 Listen closer and the helped stream | `ef482fb` | The admin's **Listen closer** panel, `GET/POST/DELETE /listen`, `HelpListen*` schemas, the stored setting, `highDetailUntil` in the status, the access log's person/draft lookup, `markHelped`/`startHelpedStream` (live steps sent for an hour after **Ask … now**). **Try it while I watch** keeps its debug lines. **Help them now** ticks only from steps the device already sent and says "Ask them to say when each step is done." |
| 59 Still happening?, heartbeat, confirmed fixed, 👍/👎 examples, Person #N | `f292ea6` | The one-tap "Still happening?" (route, tracker field, GitHub comment), "Still on the developer's list.", the confirmed-fixed comment, `brief:useful`/`brief:not-useful` kept as agent examples and the board's count, `Person #N` pseudonyms (the reporter is now "volunteer, iPad"). The board's "still happening" column stays: it is evidence (seen in the last hour), not the cut question. |
| 61 fingerprint plus outages only | `5c36567` | Root-cause grouping (`rootKey`, folding by a shared server code, "grouped by root cause"), **This is the same as…** (Joy's Join box, `POST /cases/:id/same-as`), merging duplicates closed by hand on GitHub, and the case outcome `duplicate` nothing set anymore. |
| 65 both recorder off-switches | `ec30304` | `HALLEY_HELP_RECORDER`, the admin's *Keep Help's notes on people's devices*, `helpRecorder` in `/api/auth/me`, the device's remembered kill switch and its `kill_switch` reason, "an admin switched them off". |
| 63 identity claims; a goal per sitting | `d3c971e` | The identity a phone sent with a waiting report, filing under it, "Was this you?" (**Yes, this was me**), `POST /cases/:id/claim`, `claimed_email`; the paused goal (`activeGoal`) in `/api/help/me`, so the badge lives in the page only. The remembered identity only picks the help page's links for the person's role. |
| 62 tray from the page only | `491e80c` | The Service Worker's Background Sync and `HELP_TRAY_SENT`, the random wait after an outage (`HALLEY_HELP_TRAY_JITTER_MS`, `jitterMs`), tray ids and the server's take-once check (`tray_ids_json`), the move from the older local-storage tray. The tray says "I'll send this as soon as Halley is back while this page is open, or next time you open Halley." on every device. Decision 48 still applies. |
| 64 one disk cap | `eaf5553` | Nine of the ten retention settings (device minutes and MB, frozen-case days, log days and MB, case days and days after close, replay days, one replay's MB) and the status's device limits; Help no longer sets the log files' retention (they keep `HALLEY_LOG_*`). Nothing goes by age; over the cap the oldest goes first: masked recordings, rebuilt screens, closed cases' attachments, then whole cases whose issue isn't open (never when the logs alone are over the cap). One replay keeps at most 4 MB, fixed. |
| 58 one broken-day page | `5e40d6f`, `37c494c` (e2e `13cd2e5`, docs `2ad3991`) | Held, then built once the owner answered "One build only": see "Decision 58" below. |
| Kept | (no change) | Duplicate settings, the full practice switch, replay layer A, the automatic replay-check gate, the six repairs. |

**Decision 58 was held, as the owner asked ("stop and tell me why before deleting"):** a single page
cannot survive a broken main bundle without its own build. The owner answered **"One build only"**:
`/help` shares the app's build and can break with it. It was built afterward: see "Decision 58: one page, one build" at the end.

Also fixed while cutting: with the confirmed-fixed column gone, an issue is read back from GitHub
until its "fixed" message is approved (`json_extract(fixed_message_json, '$.approvedAt') IS NULL`),
so a `/fixed-message ok` on a closed issue still arrives.

### Scope cuts: size before and after

Measured the way `pruner.md` does: `git diff --numstat e903458 HEAD`, grouped (tests are files under
`test/`, `tests/` or named `.test.`/`.e2e.`; docs are `.md`; `gen` is `*.generated.ts`), plus counts
of Help's routes, tables, settings keys and `it(` blocks.

| | Before the cuts (`49f6bc8`) | After (`246aea2`) | After decision 58 (`2ad3991`) |
|---|---|---|---|
| Code lines added / removed | +30705 / −3566 | +29597 / −3567 | +29182 / −3600 |
| Docs | +4217 / −172 | +4250 / −172 | +4350 / −172 |
| Generated | +120 / −16 | +120 / −16 | +120 / −16 |
| Tests | +11381 / −1371 | +11454 / −1371 | +11621 / −1374 |
| Help routes | 66 | 59 | 59 |
| Help page routes outside `/api/help` (`/help`, its settings) | 3 | 3 | 2 |
| Help tables | 11 | 8 | 8 |
| Help settings keys read | 10 | 8 | 8 |
| Retention settings an admin sets | 10 | 1 | 1 |
| Unit `it` blocks | 1217 | 1220 | 1226 |
| Help e2e `it` blocks | 31 | 31 | 31 |

The code is about 1100 lines smaller after the other cuts, and about 450 more after decision 58
(measured from `c29b7f5`, the last commit before it: see "Decision 58: one page, one build").
Tests grew a little because each removed feature's tests were rewritten to check it is gone rather
than deleted. The docs column of the last run was measured before this file and CONCEPT.md recorded
decision 58.


### Checks at the end of fix round 3

- `pnpm build` and `pnpm typecheck`: pass. `node scripts/check-no-silent-catch.mjs` and
  `node scripts/check-log-codes.mjs`: pass. `pnpm help:stale` lists nothing; `pnpm help:labels`,
  `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test` after the cuts: all pass (shared 60, astro-dev-edit 347 with 5 skipped, web 433,
  control-plane 450, workspace-runner 209). Two tests were added after that run (the flagged Help
  call in the trace, the person's masked page) and pass with their files.
- Full e2e (`pnpm test:e2e`, 96 tests): 92 passed on the first run after the cuts. The four that
  failed were fixed in `42e0d6e` (two followed the cuts, two were real) and their files pass again
  (23 tests), as do help-replay, round 3 and the Help e2e rerun after the fixes (9 tests).

### Found while cutting

- The stitched trace folded every Help call the phone saw answered, so the agent's rehearsed 529
  (the agent falls back to scripted cards, the phone gets 200) lost its device row; a Help call the
  server logged a warning or error for now stays listed.
- A person's replay drew Halley's internal names on the masked page's buttons ("answer what now");
  the person's view draws the boxes without them.
- The GitHub e2e still expected "an admin in Halley chose" after the should-fix capitalized it.

## Decision 58: one page, one build

The owner's answer to the hold: **"One build only"**. `/help` is a second entry of the web app's one
Vite build (`help.html`) and shares its chunks, so if the app's own JavaScript is broken, `/help`
can break with it. Nothing was added to make up for that: no fallback build, no second bundle.

| Commit | What changed |
|---|---|
| `5e40d6f` | `help.html` (was `public/offline.html`) is an entry of `vite.config.ts` with `build.manifest`; `vite.help.config.ts`, the second `vite build` and `src/help-lite/` are gone (the page's files moved to `src/help/broken/`). `help-lite/overlay.ts` (the plain-DOM error card and scripted cards over a broken app) is gone: the boot check in `index.html` goes to `/help`; the error boundary with Help gone goes to `/help?code=…`; Help's own boundary says **Help stopped on this screen.** with the code, **Reload the page** and **Open the help page**, and still notes "help failed at step X" on the case (`help-fallback.ts`, through the waiting tray). The page and Joy's office log are one case form (`case-form.ts`): the person's details fold under **Add details (optional)** (what they were trying to do, what happened, a name, a code Halley showed them, their own words; the one-tap "What were you doing?" after leaving is gone), and the office adds who, how and when. When Halley answers, the button is **Send it to Halley** (a borrowed phone files from the page). The page's settings read and the tray's replay upload now carry the phone's request id, so every request the page makes to Halley does. |
| `37c494c` | `GET /help` serves the build's `help.html`; the server-rendered three-step form, its `POST /help` and its 20-per-10-minutes limit are gone (a report goes through `/api/help/cases` like the tray's). The Service Worker's stand-in page is `/help`; preview's **Get help** opens `/help#preview`. |
| `13cd2e5` | e2e: the device waits for `/help` and its built files in Help's cache; "the main bundle fails to load" is a changed-by-design journey through `/help`; the decision 31 journey sends its id-less report the way the page does. |
| `2ad3991` | Help docs: "When Halley is down", "Halley Help", "Help feedback" (reviewed). |

**Offline `/help`.** Kept, with a few lines that use the build's own manifest: the Service Worker
route reads `dist/.vite/manifest.json` and lists the `help.html` entry's file, the chunks it imports
and their styles (`helpPageAssets` in `routes/health.ts`, 14 lines); the Service Worker precaches
`/help`, those files and the settings in Help's own cache (`HELP_ASSETS`, 3 lines) and serves them
before any preview rewrite. So on a device that has opened Halley before, `/help` opens with the
server unreachable, hanging, answering 502 or the phone offline (the e2e journeys for each pass).
A device that never opened Halley has no copy and needs the server. If an update breaks the app's
shared chunk, the kept copy is that update's and breaks too; the plain words in `help.html` stay.

**Kept:** the ending card with **Back to Halley** (decision 50, `help-lite-ending`); the request-id
chain (`X-Request-Id: b-<session>-<counter>` on every request the page makes, `X-Halley-Time` on
Halley's answers; the Service Worker's stamped page loads, `b-sw…-n`, still recorded by the page).

**Size.** Measured the same way (`git diff --numstat e903458 <rev>`, grouped):

| | Before decision 58 (`c29b7f5`) | After (`2ad3991`) | The change itself (`c29b7f5..2ad3991`) |
|---|---|---|---|
| Code lines added / removed | +29601 / −3567 | +29182 / −3600 | +469 / −921 (net −452) |
| Docs | +4336 / −172 | +4350 / −172 | +58 / −44 |
| Generated | +120 / −16 | +120 / −16 | +8 / −8 |
| Tests | +11497 / −1371 | +11621 / −1374 | +319 / −198 |
| Help page routes outside `/api/help` | 3 | 2 | |
| Unit `it` blocks | 1222 | 1226 | |
| Help e2e `it` blocks | 31 | 31 | |

The earlier estimate ("about 1000 lines") counted what went (`overlay.ts` 240, `office-log.ts` 166,
`main.ts` 31, `lite-loader.ts` 60, `vite.help.config.ts` 25, the server's form about 215); the merged
case form (`case-form.ts` 201, most of it the office log moved), the fallback (`help-fallback.ts` 39)
and the manifest reading came back, so the code is 452 lines smaller.

**Changed by design (tests rewritten, none skipped):** `one-build.test.ts` (was the help bundle's
build test: no second build, `/help` is an entry, no React and no scripted cards in the page, the
boot check goes to `/help`); `page.dom.test.ts` (doing in the form; the office log is the case form;
the two overlay tests replaced by the case form for a never-seen phone, `/help?code=…` keeping the
code, and every request the page makes carrying an id); `help-fallback.dom.test.tsx` (Help's boundary
offers the page with the same code; "help failed at step X" queued for the case); the Service
Worker tests (`/help` and the manifest's files instead of `offline.html` and `help.js`);
`pwa-assets.test.ts`; `help-broken.test.ts` (the built page at `/help`, no form, the Service Worker
lists exactly the page's files; the id-less report is "[most-broken] Halley unreachable", decision 52;
the never-seen page's neutral words are covered by the page's own test); `help-scope-cuts.test.ts`
checks decision 58 (no `POST /help`, no `/help-lite/help.js`, no `offline.html` or tray-sync message
in the Service Worker, the page's request id echoed with `X-Halley-Time`).

**Found while doing it:** the Service Worker still answered a `HELP_TRAY_SYNC` message by calling a
`sendTray` that decision 62 had removed; nothing sent the message, and the handler is gone. The help
page's settings read and the tray's replay upload had no request id; they have one now.

**Not done:** the settings URL keeps its old name (`/help-lite/config.json`, `HelpLiteConfig`) and
the page's test ids keep `help-lite-*`: renaming them is churn with no change for anyone. No
screenshot shows the help page, so none was retaken.

**Checks** (on `2ad3991`): `pnpm build` and `pnpm typecheck` pass; `node scripts/check-no-silent-catch.mjs`
and `node scripts/check-log-codes.mjs` pass; `pnpm help:stale` lists nothing; `pnpm help:labels`,
`pnpm help:build` and the app-help skill test (7) pass. `pnpm test`: all pass (shared 60,
astro-dev-edit 347 with 5 skipped, web 437, control-plane 452, workspace-runner 209). Full e2e
(`pnpm test:e2e`, all 12 files, background-checks and browse-and-ask included): 96 of 96 passed on the
first run.

## Fix round 4 (walkthrough review round 3, owner decisions 68 to 79)

All nine reviewers of round 3 were "not satisfied". Their Blocking and Should-fix items were merged
into themes A to L in `wt-review-3/FIX-3.md`, which marks the items that waited for the owner
([OWNER]) and the ones that would add a part ([SCOPE?], not built). Truthfulness came first. The owner
then answered the panel's questions (decisions 68 to 79, recorded in CONCEPT.md in `56759c2` and
`78bbb62`).

### Themes

| Theme | Commits | What changed |
|---|---|---|
| A Decision 43 is never "fixed" | `d62f86f` | After "Halley is answering again", the case gets the outcome `answering_again`. The tracker, My help and the case page say "Halley is answering again. Please try once more." with no dots that run to Fixed. The GitHub issue closes as not planned, and reading it back keeps the message (never "won't change"). |
| B `/help` after Halley's own page failed | `386ccd7` | The boot check sends `/help?from=boot`. With that (or `?code=`) and the server answering, the verdict is "Halley's server is answering, but Halley didn't open on this phone. You didn't break anything." The page offers Reload and the existing "Clear this phone's copy of Halley", not a big Open Halley, and files the report as `app_crashed` / broken. "Again" and "Halley is back, your report went." appear only if the page saw Halley away. Each line is said once: no status line repeating the verdict or the ending, one Email, the code once, one big button. The offline wording waits for the phone, the tray's own sentence is used (decision 62), and the office card says "usually works". |
| C Replay check | `9ee5501` | "Own code" (decision 42) comes from the failure the replay checks: a server error line for its request, or, with no failing request, an error with a stack frame. A pass on the reported build clears "failed before" and is remembered (`passedOnReported`): a simulated before never counts again until a real build fails. `pnpm repro` reads the reported build from the bundle and exits 8 ("Not proof: this is the reported build"). The person hears "failed before the fix" only when the reported build ran. |
| D Recorder order | `0dc2aa6` | The reproduction puts the typed placeholder right after the last tap on a text box, so New edit is no longer tapped while it is gray. |
| E and F Joy's hand-sent stuck case | `d1b1e05` | Decision 49's question is asked before a stuck note is sent. A part that leaks only when the whole body is checked is held on its own, never the whole issue. Joy's page says "Sent to Sam. Your reason wasn't sent: it had a name … in it." or "Not sent yet: …", never just "Sent". Her reason reads "The office added: …". "Wasn't sure" is shown without a count. |
| G Rehearsal and real reports | `bc44fb6` | A queued, tray or office-log report is practice only if it happened inside the rehearsal (its own time, ten seconds' clock grace). When it was sent never counts. Joy's kit says "Practice cases were cleared; nobody needs telling." for a practice outage. |
| H Outage window | `e6fba99` | A queued report keeps the phone's first failed request (`failedAt`). The window runs from the phones' first failure; office-log and email estimates never move it. An outage case's lifecycle lines keep to the outage's window. |
| I One story on GitHub | `2d6b87b` | The Brief line follows the Goal line after a confirm. A +1 keeps the first case's cause text and code and only raises the confidence. Late evidence raises the issue's cause (`raiseCause`), so the case page, the board and the issue agree. "Cause (likely)". The trace says when the server finished a request the browser gave up on. "No answer" is never "something in front of Halley answered". Rehearsal and in-front issues tell the coding agent there is nothing to fix. "Since last good" is a readable time. |
| J Cards | `4bd75f5`, `cafdbb6`, `38f943a`, `62f4431`, `5a2f01e` | The lights never say "everything is fine" on a failure card. Others' trouble is counted only when it is the same kind. A 5xx is not "Halley's side". Email says "isn't working just now". The countdown is said once (the bar with Undo), with "See what I'll send" before sending. "On Joy's Help board" replaces "Ready to send". The news dot leaves with practice cases. The real-stop banner says "Halley stops in a few seconds and is back by about 8:45." There is no My-help box on a fresh failure card. Skip has a neutral icon. After sending, the card says "What Sam got" and "Anything to add?". |
| K The person's case page | `6b20772` | "Halley went wrong", not "Something broke". The notes and log-line counts and the "ran without its AI" line are for helpers only. "Waited on the device" appears only when it really waited. |
| L Pat's half-done cuts | `223560b` | The disk cap (64) is in Admin's Help form and saved with Save Help settings. `/retention` and its client are gone; the board shows "Help's disk" read-only. The column is "Seen in the last hour". Docs, README and `.env.example` no longer describe cut features. Dead columns and stale comments are gone (`kill_switch` is kept only as a reason older devices may send). |

### Owner decisions 68 to 79

- **68** `b97e2bc`: the board's "Someone rang or emailed you?", `POST /board/new-case` and `GET /board/person` are gone. The office log on `/help` is the case form's office version. Its "Who" field picks from Halley's people (`GET /board/people`) when Halley answers, and the case is then theirs. It uses **Leave it with Halley** and the page's own waiting tray, with no Save to the log, Change it or list of its own.
- **69** `4c30890`: the call sheet (`callSheetHtml`, its buttons, `#call-sheet`) and the office card's printed mark (`office_card_hash`, `POST /office-card/printed`) are gone. Migration 26 drops the setting. The office card stays, and its admin text says who to email.
- **70** `dd9d273`: the HLPD1 digest (`encodeHelpDigest`/`parseHelpDigest`) and the admins' GitHub digest link are gone. Copy report keeps the code, and an email joins its case by the code.
- **71** and **72** `b35d385`:
  - Stuck issues skip the replay check (no send anyway and no "Sent without a replay check").
  - Every case ends on "Sam changed Halley because of what you told us. Please try it again." under **What changed**, with "Your report helped N people.".
  - Stuck cases have no Try again.
  - Answering again keeps its own message.
- **73** `4c6d95a`: a stuck note passed on stays quiet for the person. Their tracker reads as received until the change is in Halley, the box is "What the office sees", and nothing is said about GitHub.
- **74** `9865c5f`: a grayed-out button's answer files nothing (only "It still seems wrong" does).
- **75** `78bbb62`: "It's on Joy's Help board." (never "Joy has it. Joy usually replies within a day."). No email is sent.
- **76** `36a4f94`: "What didn't work?" takes its answer during the countdown and sends nothing early.
- **77** `ade33c3`: the practice 502 carries Halley's mark, the request id and Halley's time. A rehearsed 5xx on a preview still shows the help page.
- **78** `5ccfe9c`: the person's storyboard boxes show Halley's own fixed labels, with no gray bars. "This is where Halley stopped" appears once. Notices are in plain words.
- **79** `6b43154`: the error card and `/help` show the code on the ticket stub. The error card draws the stub itself, because it imports nothing but React and its words.
- Not built, as decided: Try again routing back to the failing screen after "answering again".

### Not done, and why

- **[SCOPE?] and held:**
  - hints on the two preview fixes;
  - stubs on the Ask Joy receipt;
  - "Carry on" after Ask Joy;
  - drawings instead of bare numbers in non-person storyboards;
  - runner log codes;
  - the crash message template;
  - folding asset 502 rows;
  - naming case and issue on outbox rows;
  - the replay server panel's route;
  - Seen as the failure time;
  - iPhone runs;
  - capturing "Try it while I watch".
- **Smaller card items:** first not reached, then done in the follow-ups below.
- **The "changed by design" consolidation (Pat SF6):** not done. The removal checks for decisions 68 to 70 went into `help-scope-cuts.test.ts`, and older ones were left where they are. None was weakened.
- **The two message boxes on Joy's case page (Joy SF5, Pat SF4):** done in the follow-ups below.
- **The office log's "Change it" before sending:** gone with its own list (decision 68: the page's tray instead).
- **`GET /inbound-emails`:** removed in the follow-ups below.

### Follow-ups (the items first not reached)

| Commit | What changed |
|---|---|
| `a6c15bf` | "I'm not sure" only on a card that asks something. A statement card ("Let's try this.") keeps the same next step as **Skip this**. A card that offers to ask a person itself (an agent card's "Ask Joy") no longer repeats **Ask … now** in its bottom row. |
| `2874fb5` | The goal strip parks while a card that just opened for a failure, or an ending card, shows. |
| `f29364c` | The goal badge says "step 2 of 2", not "2/2". |
| `f8aa088` | Step 2 of "Change some words" outlines the preview (`preview.frame`), since its words are inside a frame Help can't reach. |
| `04f503c` | The waiting tray's "Sent" note docks at the bottom center, clear of the page's controls. A report Halley holds says "is in Halley. My help shows where it goes next." |
| `7796757` | Joy's case page has one message box: **Reply to …** / **One reply for everyone**, or **Add as an email they sent** / **Add as call notes**. The conversation has no second box for helpers. The suggested reply is the email one only (decision 51); the text-message version is gone from the card data. |
| `cee6331` | `GET /inbound-emails` is gone; `help-scope-cuts.test.ts` keeps it gone. |
| `6ed4b56` | Help docs reviewed, generated files rebuilt. |

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped):

| | Before (`d502e1b`) | After (`3b06951`) | After the follow-ups (`6ed4b56`) |
|---|---|---|---|
| Code lines added / removed | +29182 / −3600 | +29176 / −3600 | +29182 / −3600 |
| Docs | +4417 / −172 | +4463 / −172 (before this section) | +4562 / −172 |
| Generated | +120 / −16 | +120 / −16 | +120 / −16 |
| Tests | +11621 / −1374 | +11948 / −1374 | +11970 / −1374 |
| Help route registrations (`routes/help*.ts`) | 61 | 56 | 55 |
| Unit `it`/`test` blocks | 1224 | 1239 | 1240 |
| Help e2e `it` blocks | 31 | 31 | 31 |

- **Code:** about the same size. The truth fixes added about as much as the cuts of decisions 68, 69 and 70 and the `/retention` routes took away.
- **Tests:** grew with the new checks.

### Checks

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing.
- `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- Screenshots retaken: the Help board, the sheet and the lights.
- `pnpm test`: all pass (shared 59, astro-dev-edit 347 with 5 skipped, web 443, control-plane 462, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 96 of 96 passed on the first run, on `3b06951`.

**Checks after the follow-ups** (on `6ed4b56`):

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing; `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 59, astro-dev-edit 347 with 5 skipped, web 444, control-plane 462, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files): 96 of 96 passed on the first run.

## Fix round 5 (walkthrough review round 4)

All nine reviewers of round 4 were "not satisfied". Their Blocking and Should-fix items were merged
into themes A to R in `wt-review-4/FIX-4.md`, which marks the items that wait for the owner
([OWNER]) and the ones that would add a part ([SCOPE?], not built). Truthfulness came first: every
fix is a condition, a reuse or a deletion. No route, table, setting, job or build was added.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| A Real reports folded into a rehearsal | `ce099af` | A case that isn't practice never joins a practice outage (and the other way around), so Margaret's report is not told "practice run", not counted in Joy's kit and not blamed on `PRACTICE_SERVER_502`. Tray items filed for someone else (`onBehalfOf`) send no replay from the office computer; the case page doesn't say it waited on her device; the office's notes read "The office wrote". |
| B Export gate | `2f9dd97` | Area words, moments and the failing step are Halley's own words, never needles, so an error message saying "drafts" no longer holds "[help][broken][drafts] …". A title still held falls back to `[help] Case <code>` (decision 26). "Send without it" never marks a row sent when nothing was queued. |
| C Proving run | `f9f0abb` | A fail on a build without the fix is a "before": said on GitHub ("Failed on the reported build"), never to the person. `--report` posts the pair as one comment, read in order. `pnpm repro` prints the ticks only on exit 0 (not on the reported build, a wrong commit or in front of Halley); a replayed recording reads "Simulated from the recording (not run)". |
| D "Back" and "again" | `8df7102` | "Halley is answering." unless the page saw Halley away. Offline: the tray waits for the phone and the ending is "Your phone is back online. Your report went."; a Halley that answers but couldn't take it: "as soon as Halley can take it". The page's verdict is noted as "The help page said: …", never a choice; what was typed as the goal is the goal. The remembered real-stop banner says "is stopped on purpose" once the moment passed; the status line and the admin's real-stop text say it waits. |
| E New edit's silent failure | `9a83263` | The dashboard shows the existing error card when New edit fails. |
| F Decision 73 | `5cf0afe` | "The office added: …" shows on helper views only. |
| G Decision 75 | `6b321a6` | The conversation says "… asked for a person. It's on Joy's Help board." |
| H Decision 72 | `a73eef3` | The tracker's "told" line is `helpEndingMessage`; the What changed box doesn't repeat it; "It's fixed now", "Fixed, …" and 'The "fixed" message:' are gone (Joy: "Sam changed Halley", Sam: "The message to send:"). |
| I Decision 78 | `063d313` | Every box of the person's storyboard carries Halley's own label for what the step touched; the failing box says "That didn't work"; an error card's internal name is never shown; the full replay says "This is where Halley stopped" once and its panels fit the phone. |
| J Decision 49 on the stuck path | `b5a091a` | Send it shows the question alone, with the status "One question first"; "Noted" and the ticket come after the answer. |
| K "Tried: skip this." | `74a2421` | `NOT_A_TRY` knows `skip_this`, `send_now` and `ask_joy`. |
| L Real-stop evidence | `b168a2e` | A rehearsal's evidence starts at its own switch (the real stop's announcement, so the stop line is in it), a real outage takes 15 s either side; the snapshot uses the same window. A network error's absence row says "no answer". |
| M Issues that contradict themselves | `90e2770` | Triage "Reproduced", "What would prove it", the paste block and the footer follow one no-fix reason (rehearsal, in front of Halley, stuck); a stuck issue has no Reproduce section (decision 71). A real check rewrites the paste block's triage line too; nothing else overwrites a no-fix issue's words. |
| N Cards | `498abd2`, `09efa0c`, `45f0668` (e2e) | A target bigger than half the screen keeps the strip at the bottom and its outline inside the screen; the badge never cuts "step 2 of 2". Cards about a failure the person chose use "I couldn't see why yet" and park the goal strip; the lights don't repeat a headline that names the failure; Skip this has an arrow; no "Trying: …" under "That fixed it."; a card whose waiting box offers Email … now drops Ask … now. |
| O Docs | `78bbb36` | Six help documents match the build (decision 71 in `help-feedback.md`, the stuck order in `halley-help.md`, and this round's wording); `help-lights` and `help-board` retaken. |
| P Pat's leftovers | `bdefc3c` | The disk cap is a plain setting (`disk_cap_mb`): `HelpRetentionSchema`, its merge and the board's `retention` field are gone. One sentence on who changes it. "Your code" on the error card. "Help them now" is not a heading over the same button; the column is "Cause"; no "Welcome back" within a sitting; stale comments gone. |
| Q `/help` density | `1c20ddd` | The sheet starts at the top; "You didn't break anything" said once; the checks read "fine"; the stub's code is not repeated in the waiting box; "Clear this phone's copy of Halley" says "Your drafts are safe on Halley." and goes once the report went. |
| R Small truths | `a93ee60`, `1063e0a` | The office log resets "When it happened"; the board says "Goes to Sam by itself" for a broken case not yet sent; "Halley" keeps its capital. Readable times on the case page and the outage issue; "evidence:" in the Cause line. (`0f507ef` closed a late rehearsal issue in the same tick; it broke an e2e step and was reverted in `6c24dd9`: the issue already closes itself on the next tick, which the walkthrough caught between ticks.) |

### Not done, and why

- **[OWNER], waiting for answers:** "Your report helped 1 person" (Imani Q2); the outage ending's "It's fixed" vs decision 72 (Pat Q2); practice issues closed as not planned (Developer Q1, Ken SF6); the agent's technical summary kept or dropped (Developer Q2); a reported build that both passed and failed (Ken Q1); a WebKit run of offline `/help` (Blackout Q1); who sees the office-log link on `/help` (Pat Q1, Joy SF4); "Carry on" after Ask Joy (Expander Q1); hints on the two preview fixes (Tomás Q1); the stub on "Help stopped on this screen" (Expander Q2). Theme F was built as a decision-73 fix; Ruth's and Imani's question about it is still open to the owner (one condition back if the owner wants it shown).
- **[SCOPE?], not built:** a masked input step in the recorder; file names on fingerprint frames; the practice page load carrying Halley's mark; the replay naming the failing request and a "no server line" row; the crash issue's sentence; step names out of titles; runner log codes; the dev login's rename (harness); "Change Help's model" scroll; a capture of Try it while I watch.
- **Not done this round:** the footer merge into one "More" (Tomás B5: a rearrangement of every card's bottom row; the two-routes part is done); "Since last good" with one sample on the outage issue; "(no answer)" in the agent's summary (the scripted fake's prose; the prompt already forbids it); the outbox's "Waiting to go (not tried yet)" after Try now (not reproduced here); the full Help tab over the case page (the tuck rule was left alone); "told you on the phone" on the helper's box, kept because "Add as call notes" and the office log's "Phone call" stay (Joy asked for them); the scattered "changed by design" tests (moving tests, no behavior; none weakened). The error card still draws its own stub: a unit test keeps it importing nothing but React and its words, so it can render when the app is broken.

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`c4d0056`) | After (`45f0668`) |
|---|---|---|
| Code lines added / removed | +29182 / −3600 (222 files) | +29357 / −3602 (222 files) |
| Docs | +4577 / −172 | +4607 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +11970 / −1374 (81 files) | +12151 / −1374 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged (the disk cap's key is now `disk_cap_mb`, a plain value) |

Code grew by 173 lines net, mostly conditions and one shared window function; tests by 181.

### Checks

On `45f0668` (with the review stamp on `help-feedback.md` after the revert):

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing; `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 59, astro-dev-edit 347 with 5 skipped, web 448, control-plane 466, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): the first run, on `78bbb36`, had 94 of 96: the lights test still expected "everything is fine" on a failure the person chose (updated, changed by design, `45f0668`), and the practice-outage test caught `0f507ef` closing the rehearsal's issue a tick early (reverted, `6c24dd9`). The run on `45f0668`: 96 of 96 passed.
- Screenshots retaken: `help-lights` (the goal strip parked, "I couldn't see why yet") and `help-board` ("Goes to the developer by itself").

## Owner decisions 80 to 87

The owner answered the questions fix round 5 left open (recorded in CONCEPT.md in `19c8149`),
choosing the simplest option each time. Each decision is a
condition, a deletion or a test. The only additions are one field and a migration that drops a column.

| # | Commit | What changed |
|---|---|---|
| 80 | `abb7c3a` | `/help` shows **For the office: office log** to everyone. During an outage the page can't know who you are, so it no longer checks the identity it last saw. The fix-round-1 test that kept it from editors was changed by design. |
| 81 | `37388a9` | The outage message is "Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us." The person's tracker and My help end on it (the case's `ending`, from the told outage) with no dots running to Fixed, never on decision 72's "changed Halley". |
| 82 | `25934e0` | A rehearsal's issue closes with an explicit `completed` (it was GitHub's default). Unit and e2e tests check `state_reason`. "Answering again" keeps `not_planned`. |
| 83 | `5fb316b` | Removed the technical summary: `writeSummary`, its prompt, the after-recovery write-up comment, the brief's `summary` and `writtenAfterRecovery`, the `brief:written-after-recovery` label and "· written after recovery". Migration 27 drops `help_issues.summary_written`. The gate tests that used the summary as the leaking field now use the office's reason (decision 45), in the unit tests and the e2e journey (Joy types an address into her reason). The helper line now reads "Help ran without its AI for this case." |
| 84 | `2535a23` | "The office added: …" shows on the person's own case too (`notedSentences` has no helper option). Nothing else about the pass-on is said (decision 73). The gate rules are unchanged. |
| 85 | `1de64e4` | No behavior change. A comment and a test note say the reporter counts ("1 person"), and so does the doc. |
| 86 | `86798dc` | A new `flaky` field on the replay check is set when the reported build both failed and passed, in either order. No "failed before" comes from that build or a replayed recording. The line says "Not proof: the replay both failed and passed on the reported build (flaky), so it doesn't show a fix." The person is told nothing, and **Can't be replayed, send anyway** still works and is recorded. The fix-round-4 test that counted such a failure as proof was changed by design. |
| 87 | `ce438d3` | `pnpm test:e2e:webkit` ran help-broken's "server 502" and "the phone is offline" journeys on WebKit (`HALLEY_E2E_BROWSER=webkit`), outside the default run, with a CI job `e2e-webkit` installing WebKit with the pinned Playwright. *(Note: `test:e2e:webkit` is not currently present in `package.json`.)* |
| Docs | `043267c` | `broken-days` and `help-feedback` updated, all listed documents re-stamped, generated files rebuilt. |

### Not done, and why

- Fix round 5's other owner questions are still open: "Carry on" after Ask Joy, hints on the two preview fixes, and the stub on "Help stopped on this screen". The [SCOPE?] items stay as listed there.
- The WebKit run covers only the two journeys decision 87 named. iPhone hardware is not run.

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`f68e12f`) | After (`043267c`) |
|---|---|---|
| Code | +29357 / −3602 (222 files) | +29322 / −3602 (223 files; the CI workflow is new to the diff) |
| Docs | +4668 / −173 | +4700 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +12151 / −1374 (82 files) | +12238 / −1375 (82 files) |

Code shrank by 35 lines, because the summary removal outweighed the flaky flag and the outage ending. Tests grew by 86 lines.

### Checks

On `043267c`:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 59, astro-dev-edit 347 with 5 skipped, web 450, control-plane 468, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 96 of 96 passed on the first run.
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=<webkit folder> pnpm test:e2e:webkit`, WebKit 2388 for Playwright 1.65.1): the two offline `/help` journeys passed on two runs in a row, with no code changes needed.

## Fix round 6 (walkthrough review round 5)

Tomás was satisfied; the other eight reviewers were not. Their Blocking and Should-fix items were
merged into themes A to H in `wt-review-5/FIX-5.md`, which marks the items that wait for the owner
([OWNER]) and the ones that would add a part ([SCOPE?], not built). Every fix is a condition, a reuse
or a deletion. The only additions are one migration that drops a column, one `HelpCase` field (the
tracker line, which moves work from the web to the server) and one exit code for `pnpm repro`.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| A Margaret's office-log outage (Ruth, Imani, Joy, Ken, Blackout, Developer, Expander B1) | `ae5bc74` | An office-log entry follows the email rule in `noteQueued`: it joins an outage the phones reported, never starts one, and estimates never move an outage's times, so nobody is told times Halley didn't see. A case that isn't practice never takes a line with a practice code (`PRACTICE_*`, `HELP_PRACTICE_*`, `HELP_REAL_STOP_*`) as evidence or cause; they stay counted, and a real outage's snapshot names none of their codes. Margaret's device trail came from `me().attachTrail` (her own device adding its later trail to any case filed for her, the cut "New case for" path): deleted. A case the office logged or an email made drops the device, last-good and steps items, says "Staying in Halley: what the office wrote, their name", and its receipt keeps the office's line breaks. |
| B One status line (Pat B1) | `9897c42` | The server's tracker line is the one line, on `HelpCase.line`; `HelpService.endingOf` works out every ending once (answering again, a rehearsal that is over, an outage). My help shows it; the web's own answering-again literal is gone and the dots hide whenever an ending is set. A cleared practice case opened by its address ends on its practice sentence. |
| C "Fixed" (Pat B2, SF1; Ken SF6; Developer SF4) | `8533fb3` | The bot's comments, the footer and the approve error say "the message". `/fixed-message ok` keeps working; `/message ok` does the same. The /help form asks for a name "so I can tell you what happened"; `help-feedback.md` no longer promises a "fixed" message. |
| D "Reproduced" (Ken B3, B4, SF1; Developer B2, SF1, SF7) | `9c7c1b0` | `reproducedWords` checks `flaky` first ("flaky on the reported build: it both failed and passed; not proof"). One `noCheckWords` (rehearsal, in front of Halley, stuck) drives the issue, the developer case page's triage and "Copy everything for my coding agent"; the case page hides "Reproduce it" then (`noReplay`), and in-front and rehearsal issues drop the Reproduce section. A real check never overwrites a no-fix issue's line. `pnpm repro --report` reads the issue's earlier comments: after a pass on the reported build, a fail there is flaky (no ticks, exit 9). A request nothing answered reads "no answer" in the stitched trace too. |
| E Records that claim things that didn't happen | `088d842` | Opening "Try it while I watch" is not a try. What Help noted: "Kept it in Halley." for Send it on a stuck case, "Said the guess was right." for a yes, no `”.`, the goal not said twice. The storyboard tells a tap once (no "You started a new draft." before the failure, no "Publish" after "Publish (confirm)"); the failing box names its screen; a picture shows only labels Halley has words for (the help page's form by its visible labels). The person's meter takes the failed step as the goal. The lights say "This computer" / "Your tablet" off a phone. A New edit failure is "A draft wouldn't open or start". |
| F Broken-day pages | `8ceb68b` | /help's Simple-mode line waits for the checks and no longer repeats when it sends (said once, under the button; the waiting box doesn't repeat it then). The admin's real-stop panel uses the phones' rule ("stopped on purpose" once the moment passed). The stuck ticket says "Kept in Halley."; the status line is quiet under "It's on Joy's Help board.". |
| G Ken's borrowed-phone issue (Imani SF5, Ken SF5, Blackout SF5, Developer SF3) | `ac58d97` | Decision 52's title stays; the issue says "The help page's check: `halley_answering` (Halley answered the page when this was sent)" and a typed goal reads "Typed by the person (their words stay in Halley)". |
| H Leftovers | `5a37472`, `7c0ca11`, `9c7c082` | Decision 83's `after_recovery` column and `afterRecovery` field (they repeated `brain`) are gone, with migration 28. Stale names (the disk cap's test id, retired fixture texts, "Joy has it" comments). Readable times in "From the phones", "When it went dark", the practice window, the case page's phone "Since last good" and the sent-anyway comment. |
| Docs | `ceb0d56`, `e3f2915` | `broken-days`, `help-feedback` and `halley-help` updated; every listed document re-stamped; generated files rebuilt. |

Tests changed by design: the decision-30 evidence test files its case inside the rehearsal (a real
case no longer takes a practice line); the stitched-trace test uses the agent's own failure code;
the real-stop evidence test marks its case as the rehearsal it is; the web tracker test passes the
server's ending; the lights test in a desktop browser (and the help e2e) reads "This computer"; the
/help status test drops the second promise; the e2e's `afterRecovery` check is the `brain` check
above it.

### Not done, and why

- **[OWNER], waiting for answers:** whether a real outage's automatic "Halley is working again"
  should also comment on and close its issue, or wait for the admin (Developer Q1); the failing request
  in Sam's replay (Developer Q2, also [SCOPE?]); a masked "typed into" recorder step and file names on
  fingerprint frames (Ken Q1, both [SCOPE?]); "Show me how" after the stuck question (Expander Q1); one
  sentence of what changed (Expander Q2, a new field); folding the card footer into "More" (Imani Q2,
  Tomás Q1). Ruth Q1 / Imani Q1 (outage times) is settled by theme A within existing rules: an outage
  always starts from the phones.
- **[SCOPE?], not built:** "Halley's mark" on the practice page load, step names in titles, hashed
  frames, the crash issue's sentence, "answer walk", the dev login's rename (harness), a capture of Try
  it while I watch (a walkthrough task), "Halley's server had a problem with it" on the lights.
- **Not done this round:** "(likely)" on board cells (fix round 5 chose it so the column could be
  just "Cause"); `evidence.requests` without an index in the in-front cause; the outage window starting
  at a stop line and "about a minute" for two (the window is set at intake, before the logs are read);
  two "last good" samples on the outage issue; the full Help tab over the case page (the tuck rule
  was left alone again); Skip's tick and "I'm not sure" on the Try-it-while-I-watch and found cards;
  the outbox's "not tried yet" after Try now (caught between ticks, not reproduced); one Halley
  comment per `--report`; the stub drawn four ways; scattered absence tests. The screenshots
  `help-lights` and `help-board` were not retaken (no wording on them changed).

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`ae1e892`) | After (`e3f2915`) |
|---|---|---|
| Code | +29322 / −3602 (223 files) | +29489 / −3602 (223 files) |
| Docs | +4747 / −173 | +4765 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +12238 / −1375 (82 files) | +12363 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged (migration 28 drops a column) |

Code grew by 167 lines net (mostly conditions, `noCheckWords`, the one ending function and the flaky
check in `pnpm repro`), tests by 125.

### Checks

On `ceb0d56` (code), with `e3f2915` adding only a docs sentence and the rebuilt generated files:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 60, astro-dev-edit 347 with 5 skipped, web 452, control-plane 470, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 96 of 96 passed on the first run.
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=<webkit folder> pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Owner decisions 88 to 91

The owner answered the questions fix round 6 left open (recorded in CONCEPT.md in `d3c8f9a`),
choosing the simplest option each time and declining the rest. Each decision is a reuse, a test or
one optional field; no route, table, setting or job was added.

| # | Commit | What changed |
|---|---|---|
| 88 | `883713b` | When a real outage settles and its people are told (decision 81), `settle` calls `HelpIssues.outageOver`, which posts the same comment as "answering again" ("Halley answers again. The outage is over (no code fix to replay), so the people were told "…" by Halley itself. Closing.") and closes the issue as not planned. Both now share one private comment-and-close step. Reading the closed issue back never turns the outage's ending into "This won't change soon." Rehearsals are left to their own close as completed (decision 82). A single failure in front of Halley still waits for the admin (decision 43). |
| 89 | `9e9c16b` | No code change. Fix round 6 theme A already guarantees it: an email or an office-log entry (a guessed time) never starts an outage and never moves its times, so every outage's times come from the phones. A new test files Margaret's email and Joy's office-log entry alone, checks that both read as "Halley was away" reports, and checks that no outage opens and nobody is told "Halley was down" or "Halley is working". With a phone's failed request, the outage's times are the phone's and a later estimate joins without moving them. The no-times sentence "Halley is working now. Thank you for telling us." is never needed, so it is not in the code. |
| 90 | (CONCEPT.md only) | The card's bottom-row links stay; no "More" menu. |
| 91 | `3943715` | **What changed, in one plain sentence (optional)** sits on the developer case page's existing approve step and is sent with **Approve and send** or **Can't be replayed, send anyway** (`changed` on the existing approve request). It is kept to one line of 160 characters and stored on the message (`HelpFixedMessage.changed`, inside the existing JSON column), and it is empty by default. The person sees it under the ending: on the case page in **What changed**, and in My help under the tracker line (`HelpCase.changed`). It is also said with the message in the conversation and the email reply. Nothing is shown when it is empty. It doesn't reach GitHub (the "told" comment doesn't carry it), so the export gate isn't involved. Approving from GitHub (`/fixed-message ok`) has no sentence. |
| Docs | `547b3a3`, `f1dc8cf` | `broken-days`, `help-feedback` and `halley-help` updated; every listed document re-stamped; generated files rebuilt. |

### Not done, and why

- **Declined by the owner:** the failing request in Sam's replay, "Show me how" after the stuck
  question, a masked "typed into" recorder step and file names on fingerprint frames, and the card
  footer's "More".
- An outage whose issue isn't linked yet when it settles (its first case never sent) doesn't close
  later by itself. Its cases are sent at once (outage cases skip the quiet spell), well before the
  10-minute settle, so this wasn't built.
- No new e2e journey for 88 or 91. The real-outage path has no e2e (the e2e outages are rehearsals),
  so unit and DOM tests cover both.

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`4fe0e79`) | After (`f1dc8cf`) |
|---|---|---|
| Code | +29489 / −3602 (223 files) | +29545 / −3602 (223 files) |
| Docs | +4841 / −173 | +4866 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +12363 / −1375 (82 files) | +12445 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged |

Code grew by 56 lines: the shared comment-and-close step, the "what changed" field, its input and
its two places on the person's pages. Tests grew by 82 lines.

### Checks

On `f1dc8cf`:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 60, astro-dev-edit 347 with 5 skipped, web 454, control-plane 471, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 96 of 96 passed on the first run.
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/pw-webkit pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Fix round 7 (walkthrough review round 6)

Ruth, Tomás and Joy were satisfied. The other six reviewers' Blocking and Should-fix items were
merged into themes A to I in `wt-review-6/FIX-6.md`, which marks what waits for the owner ([OWNER])
and what would add a part ([SCOPE?], not built). Every fix is a condition, a reuse, a deletion or a
test. Nothing was added: no route, table, setting, job, build or field. The harness hands out the
control plane's process id (one line) so an e2e test can freeze it.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| A A real outage's GitHub issue (Developer B1, Ken B1 B2, Blackout B1, Pat B1) | `fc7ac50` | Restarts: a case in an outage counts them in the outage's own window (as its snapshot does), and a real case never counts the restart a practice real stop caused (`withoutRealStops`, by the remembered practice window), so the cause and "Restarts in the window" agree. "Similar past issues" never lists a rehearsal's issue for a real one. A case in an outage has its own no-check reason, *no replay check (an outage: Halley wasn't answering)*; its cause (with no restart and no server error) is "Halley's server stopped answering and nothing restarted in the window: it hung, or something in front of it didn't pass the requests on"; its paste block points at the Outage section, never "Check the proxy or gateway"; its footer says Halley tells the people itself and closes the issue (decision 88). One ending: the developer panel offers no "Tell them: Halley is answering again" for a case in an outage, and `outageOver` skips an issue that is already closed. |
| A Tests | `fc7ac50`, `a5228a5` | A unit test files a real outage two minutes after a real-stop rehearsal (restart inside it, the rehearsal's issue on GitHub) and checks all of the above. A new Chromium e2e journey (decision 88), right after the real-stop rehearsal: the control plane is frozen with SIGSTOP while Ruth's phone opens Halley, she leaves it with Halley, it goes after SIGCONT, and the issue is not practice, blames no restart, says no "proxy", lists no rehearsal, and closes by itself as not planned with one comment; Ruth hears the outage's own words once. |
| B Decision 91's loose ends (Imani B1, Pat SF1, Joy, Ruth, Tomás, Developer SF7) | `f8118a2` | With no sentence, the ending's box has no **What changed** heading (the thanks and Try again stay). One limit: the approve request takes `HELP_CHANGED_MAX` (160). The placeholder is an example ('For example: "The New edit button works again."'). |
| C Decision 1 (Imani B2, Ruth, Tomás) | `d45fc80` | "… replayed your steps" uses the developer's configured name. |
| D "Try it while I watch" (Expander B1) | `64b1798` | The editor e2e journey goes past the offer: "Yes, I'll try it now", the watch strip and the server's running watch, Publish pressed again and "You tapped Publish…", the developer's live view gets this device's request lines, then "That's it": the server hears it is done and Help comes back on the same case. A test only; it found no bug. |
| E Records that say only what happened | `b4f7eae`, `b6114f3` | "You tried N times" counts the person's own tries (failed requests one of their actions started), not Halley's background requests or Help's checks. What Help noted quotes the help page's verdict as the page showed it (no "That isn't your fault"), with the period inside the quote. A storyboard box whose picture is the help page is drawn as Help ("the help page"), never under Halley's last screen (decision 56). The lights call a New edit failure "Starting your draft"; the status line says "your draft" for it (one line on a phone). |
| F Said once, and true, on broken days and the case page | `f48a8bc` | A check with no answer in time shows ✗; "Saved" once after Leave it with Halley; the help page's card grows with its content (the stub was cut off by a fixed height). A real stop's outage lasts until the stop ended, not until its process started (it waits the stop out first), so "about a minute" is not said for two. The stuck ticket says "Kept in Halley" once (the status line names the topic). The case page doesn't repeat "Part of an outage" under the outage's ending, the practice badge doesn't repeat the practice ending, and the office's words are not said twice. |
| G Margaret's office-log case (Developer, Imani, Joy, Pat) | `f48a8bc` | A case the office logged or an email made has no replay section, and says "Going to GitHub: what happened and when". |
| H Ken's borrowed-phone case (Joy SF1, Developer SF1, Ken SF1) | `faea1af` | The helper's card and reply use the name typed on the form ("Hi Ken,", or "Hello,"); a typed goal is quoted (`couldn't do this: "…"`), in the receipt too. A most-broken report from a device where nothing failed has the no-check reason *nothing failed on this device*: no "not attempted (run pnpm repro)", no Reproduce section. The help page's form (`case-form-*`) folds into "used Help" in the step strip. |
| I The developer's leftovers | `73eb892` | Outbox rows that wait name their issue. A rehearsal's (or outage's) close goes in the same pass that queued it, so issue #3 no longer stays open with "not tried yet" rows. Decision 77: a rehearsal's 5xx with no server line is "a rehearsed fault (the practice switch was on)". One `--report` comment with the pair gets one replay-check comment. One approve command: `/fixed-message ok` (the untaught `/message ok` alias went). "Since last good" on the case page has no backticks. |
| Docs | `17345d9` | `broken-days`, `halley-help` and `help-feedback` updated; every listed document re-stamped; generated files rebuilt. |
| e2e changed by design | `3621b59` | No "What changed" heading without a sentence; a finished rehearsal's issue is closed right after the pass that opens it. |

Tests changed by design: the noted-sentence test quotes the page whole; the status-line test for a
kept note names the topic; the case-page "What changed" check; the `/message ok` parse is null; the
"Since last good" line has no backticks.

### Not done, and why

- **[OWNER], waiting for answers:** the tracker's "Fixed · Fixed, try again" step names (Expander
  Q1); a lone report's automatic ending (decision 89's sentence, Pat Q1); `/help` on the office
  computer showing a code before anyone reported anything (Joy SF7).
- **[SCOPE?] or not this round:** the full Help tab tucking on the two remaining pages; Skip's tick
  and "I'm not sure" on two cards; the stub drawn four ways; absence tests; "fixed message" in code
  comments; step names in titles and the crash issue's sentence; "(likely)" on board cells;
  `evidence.requests` without an index; two "last good" times; "Wasn't sure." with no object.
- **Small wording left:** "Sent without a replay check" on a send-anyway whose check wasn't proof
  (the comment already quotes what the check read; four tests pin the words), and `pnpm repro`'s
  "Replay now passes ✓" in the after half of a flaky pair (its verdict below says "Not proof").
- A single no-answer timeout outside an outage still reads "in front of Halley" (only the outage
  case was asked for).

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`9cab51c`) | After (`3621b59`) |
|---|---|---|
| Code | +29545 / −3602 (223 files) | +29644 / −3602 (223 files) |
| Docs | +4917 / −173 | +4925 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +12445 / −1375 (82 files) | +12708 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged |

Code grew by 99 lines net (conditions, the outage's and "nothing failed" no-check reasons and their
paste lines, the rehearsed-fault cause), tests by 263 (two e2e journeys and the unit tests above).

### Checks

On `3621b59`:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 61, astro-dev-edit 347 with 5 skipped, web 456, control-plane 477, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 97 of 97 passed (96 before, plus the real outage). The first full run had one failure, the server 502 journey's "the practice issue is still open" check, which the same-pass close changes by design (`3621b59`); after that commit the two files passed alone and the full run passed.
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/pw-webkit pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Owner decisions 92 and 93

The owner answered fix round 7's questions (recorded in CONCEPT.md in `3a5396c`) and asked for the
two small wording leftovers to be fixed. Wording and tests only; nothing was added.

| # | Commit | What changed |
|---|---|---|
| 92 | `91c12a8` | The person's tracker says **Changed** and **Changed, try again**; the board's columns say **Being changed**, **Changed** and **Change is live**. Code comments, log messages and test names that called it the "fixed" message now say the ending message (the export gate's field name too). `/fixed-message ok` is still the one approve command. |
| 93 | (CONCEPT.md and docs) | A lone report (no outage), like Margaret's, keeps waiting for the admin's "Halley is answering again" (decision 43); no automatic ending, and decision 89's no-times sentence is not built. `broken-days` says so. |
| Not asked | | The code on `/help` before anyone reported anything (Joy SF7) stays. |
| Leftovers | `4d71d8e` | A send-anyway whose replay check ran but wasn't proof says "Sent without proof from the replay check" (issue and case page); "Sent without a replay check" only when none ran (four tests changed by design). `pnpm repro` prints "Replay passes (…)" for one half: ticks belong to the pair's verdict alone, so a flaky pair never shows one. |
| Docs | `c169a20` | `halley-help`, `help-feedback` and `broken-days` updated; the `help-board` screenshot retaken (its columns); every listed document re-stamped; generated files rebuilt. |

### Size

`git diff --numstat e903458 c169a20`, grouped as before: code +29646 / −3602 (223 files, +2 since
fix round 7), tests +12712 / −1375 (+4), docs +5007 (before this section), generated unchanged.
Routes, tables, settings keys, jobs and builds unchanged.

### Checks

On `c169a20`:

- `pnpm build` and `pnpm typecheck` pass; `check-no-silent-catch` and `check-log-codes` pass.
- `pnpm help:stale` lists nothing; `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 61, astro-dev-edit 347 with 5 skipped, web 456, control-plane 477, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, Chromium): 97 of 97 passed on the first run.
- WebKit (`pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Fix round 8 (walkthrough review round 7) and owner decision 94

Ruth, Pat and Blackout were satisfied. The other six reviewers' Blocking and Should-fix items were
merged into themes A to I in `wt-review-7/FIX-7.md`, which marks what would add a part ([SCOPE?],
not built). Decision 94 (recorded in CONCEPT.md in `7357d7a`) settles how a watched try ends.
Every fix is a condition, a reuse, a deletion, a string or a test; no route, table, setting, job or
build was added. The one new stored value is `result` on the case's existing watch record.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| A Decision 94: the watch ends with what it saw (Tomás B1, Imani B1, Expander B1, Ruth, Developer, Joy, Ken) | `bfb4e27` | The strip's verdict (its last "That went through." or stuck step) goes with **That's it**. A try that went through opens *That went through while I watched. I've told … anyway.* with **Carry on** only (the repair-worked card's shape); a failed one (or nothing seen) keeps the path to **Here's what I'll send**. The verdict is kept on the case's watch record and read into the one "Tried:" record: the helper's ten-second line (*Tried: try it while I watch — it went through*), the brief's Already tried and the issue's. Sam's live view says *Watched: it went through.* / *Watched: it failed again.* The watch e2e journey checks the card, the Tried line and Sam's view; unit tests for the verdict and the record. |
| B The issue's replay line (Developer B1, Ken B1) | `c52cad6` | No counts written at open: *The full replay stays in Halley: the steps, the screens the device sent and the server's lines on one scrubber.* The bundle's `replay` field drops `rebuilt`/`masked`; `help:replay-attached` says whether the screens arrived. One test. |
| C An ended case, on the helper's side (Joy B1, Pat SF1 to SF3, Blackout SF1, Developer SF2, Imani SF3) | `f40dfa1` | Once the person was told the ending, the suggested reply repeats those words with the code (not "Sam has it, and you'll see it move"). A case with its own ending (outage, answering again, rehearsal over) shows it in place of the Changed steps for the helper too, in the case list and on the case page. `answeringAgain` does nothing more for an issue already closed or an outage's. Tested on the real-outage unit test. |
| D Nothing failed: no invented failure (Joy B2, Ken B2, Imani B1) | `151f589` | "When you …, it stopped" only when a request failed, the screen or the assistant stopped; otherwise the situation's title. The goal card's goal leads the case only when it is the case's (not one already done; not the sitting's goal on a broken case where nothing failed and the person named the problem), so Tomás's preview case reads *had trouble: the preview didn't load*. Any broken case with no failure has *no replay check (nothing failed on this device)*: no `pnpm repro` line, its own paste text and footer, and its ending message skips the replay check as a stuck case's does. One unit test. |
| E The person's own finished case (Ruth SF1, Tomás SF1, Imani SF1, Joy SF2 SF3, Pat SF4, Expander SF3 SF4) | `324869b` | **What you saw in Help** (the frozen card with live-looking buttons) is shown to helpers only. **What Help noted** is not drawn with nothing under it; the replay section is not drawn for a case whose device sent no steps. The stuck ticket's stub has no caption (the card says it stays in Halley); the noted line is *Chose to keep it in Halley.* |
| F One storyboard rule (Imani SF2, Ruth SF2, Blackout SF2, Expander SF2) | `74abc90` | The person's storyboard marks the first failed step it draws as *This is where Halley stopped. Not you.*, also when the first failure was one of Help's own (undrawn) checks: the real outage's help-page box no longer reads "That didn't go through". Box labels wrap instead of "the box for what to …". One unit test. |
| G Words to the person (Expander SF1 SF5, Developer SF6, Blackout SF5, Imani SF3) | `0551596` | *About a minute* only under 90 seconds: fix round 7's window was right (20:30:04 to 20:32:02) but 1 min 58 s still rounded to a minute; now *for a few minutes*. *Sam replayed your steps: they didn't work before the change and work now.* The help page's tray says *Your phone is offline* while it still is. |
| H The outage issue (Ken SF3 SF4, Blackout SF3 SF4, Developer SF4) | `e74b276` | "Seen" (and "still happening") use when a waiting report happened, not when it arrived. A real outage's "What would prove it" ends at the server snapshot (no proxy log). Tested on the real-outage unit test. |
| I Developer leftovers (Pat SF5, Developer SF5, Ken SF6) | `463bc27` | *The change is in the running build* and *Change live in …, people told* on GitHub (decision 92's word). The step list in `issues.ts` says Changed; `sendHelpReply` loses its one-value `kind` parameter (the stored value is unchanged). |
| Docs | `2e870e5` | `help-step-by-step`, `help-feedback`, `halley-help` and `broken-days` updated and re-stamped; generated files rebuilt. |

Tests changed by design: the bundle's replay keys; *Change live*; *Chose to keep it in Halley.*;
the stuck status-line comment.

### Not done, and why

- **One bot comment per `--report`** (Pat SF6): the raw `/replay` comment is how the repro tool
  reaches Halley (no webhooks); dropping it needs another channel. Not simple, so left.
- **[SCOPE?] or not this round:** folding Help's own lines in the live watch view; the full Help tab
  tucking on two pages; the watch strip closing the finished goal card; Skip's tick and "I'm not
  sure" on the watch card; the stub drawn four ways; retiring absence tests; `evidence.requests`
  index; two "last good" times; "(likely)" on board cells; the outage issue's severity wording; step
  names in titles; "The lights said" under a headline (needs more than one condition); capture
  tasks for the next walkthrough (Margaret's issue reaching Sam, an office log joining a real
  outage).
- A closed issue keeps its "Comment `/fixed-message ok`" footer (Ken SF6, the body is history).

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`1ba6dab`) | After (`2e870e5`) |
|---|---|---|
| Code | +29646 / −3602 (223 files) | +29783 / −3602 (223 files) |
| Docs | +5036 / −173 | +5053 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +12712 / −1375 (82 files) | +12811 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged |

Code grew by 137 lines net (the watch's verdict and its card, the "nothing failed" test and the
case's own goal, the ending reply, the gate and paste text for a nothing-failed case, the
storyboard rule), tests by 99 (six unit tests and the watch e2e's checks).

### Checks

On `2e870e5`:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 62, astro-dev-edit 347 with 5 skipped, web 457, control-plane 479, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 97 of 97 passed on the first run (the watch journey now checks decision 94's card, the Tried line and Sam's view).
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/pw-webkit pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Fix round 9 (walkthrough review round 8) and owner decisions 95 and 96

Ruth, Tomás, Imani, Blackout, Expander and Pat were satisfied; Developer, Joy and Ken were not. Their
Blocking and Should-fix items were merged into themes A to J in `wt-review-8/FIX-8.md`, which marks
what would add a part ([SCOPE?], not built). Decisions 95 and 96 (recorded in CONCEPT.md in
`4edad3b`) settle the "I've told Sam anyway" wording and undo fix round 8's extra replay-check skip.
Every fix is a condition, a reuse, a deletion, a string or a test; no route, table, setting, job or
build was added.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| A Decision 95 (Joy SF5) | `4edad3b` | The repair-worked and watch-worked cards say *… I'll let Sam know anyway.* The case goes on its usual schedule. Tests changed by design (two unit, one dom, two e2e). |
| B Decision 96 (Pat Q1, SF2) | `c028581` | `nothingFailedOn` and its gate skip go; the drafted-message wording, the footer variant and the panel's gray line for a nothing-failed case go. Such a case waits for the replay check like any other, and **Can't be replayed, send anyway** sends it. *No replay check (nothing failed on this device)* stays as its reason (no Reproduce section, no invented failure). One test. |
| C An office-log estimate in a real outage (Developer B2, Ken B1, Blackout SF2, Pat SF4) | `5875f65` | "Seen" ignores estimated sources (office log, email) as the window does, and a last is never before the first. Only cases with a device count as "traces" for the cause (fold and case page). A raised confidence changes the triage line, the Cause heading and line, the paste block and the JSON bundle together; a +1 that raised it no longer also says "No new evidence". The real-outage unit test covers both. |
| D A lone office-log case (Developer B1, Ken B2, Imani SF1, Pat SF1 SF3, Joy SF2) | `6fecfdc` | One condition, `noDeviceOf()`: Reporter *the office log (they emailed)*; no Steps, Replay or Device notes; no "This phone…" or "will be added when Halley is back"; Severity *for them, by the office's account*; no Expected or "the step above" without a step; its own paste text; Seen *(an estimate)*. Sam's answering-again box says "in front of Halley" only when the server's reason is that. Empty Steps, Evidence and trace boxes aren't drawn; no "What this device noticed" without a device; a replay with nothing to draw isn't shown (Ken's case). Tested on the office-log unit test. |
| E/G The helper's side (Joy B1 SF3 SF4, Tomás SF4, Pat SF5, Imani SF6, Developer SF3) | `6e2e8fe` | A case with nobody in Halley gets a reply with the reference only (no My help, no "press Help"). An ended case's line stops at "Tried: …". *couldn't publish their changes.* Tests on Ken's case, the real outage and the goal. |
| G3 The office log's waiting entry (Joy SF1, Blackout SF1, Expander SF1) | `b27084d` | *Sent. For Bea Lindqvist (HLP-…) is in Halley.* when it leaves the tray. One dom test. |
| H The person's pages (Ruth SF1 SF2 SF3, Tomás SF3, Imani SF3 SF5, Expander SF2 SF3 SF4, Blackout SF4, Pat SF6) | `166b31d` | The tuck rule also checks the tab's top and bottom edges and counts spans (the replay's bars), so the tab tucks on s3-14 and s6-06. "The lights said:" drops "… didn't go through." under the headline. Storyboard: "Help was open" only on Help's own step; a thumbnail label only where it fits; the help page's box gets its step's words (*Halley didn't answer*). The offline tray item shows only its time while the card says offline. A tuck unit test. |
| I The watch (Tomás SF1 SF2, Imani SF4, Expander SF5, Developer SF2) | `cb1ae06` | Skip has the arrow icon, not a tick. A goal strip whose goal is done closes when the watch starts. Sam's live view folds Help's own lines into *+N Help lines*. |
| J Developer leftovers (Developer SF1 SF4, Ken SF1 SF2 SF5) | `e32566e` | Severity keeps the brief's sentence when there is no goal or step (the outage reads *Blocks: everyone using Halley while it lasted.*). "From the phones" says *on this phone* and what the went-dark time is. `pnpm repro`'s half says *Failed here: …, as in the case.*; the triage reads *failed before, passes after (on …)*. A unit test for an outage ending by its own 10-minute quiet spell (faked clock, the background pass). |
| Docs | `afa3ca0` | `halley-help`, `help-feedback`, `help-step-by-step` and `broken-days` updated and re-stamped; the `help-board` screenshot retaken; generated files rebuilt. |

Tests changed by design: the "I'll let … know anyway" lines (decision 95).

### Not done, and why

- **[SCOPE?] / not this round:** replacing the shared `inFrontOfHalley()` classifier for the box's
  visibility (Pat SF1: the sentence now comes from the server; the box's condition is unchanged);
  the ending said twice on one page (Ruth SF4, Imani SF2; Pat accepts three copies); the office's
  line breaks in "What they did and said" (Joy SF6); Sam's copy of the person's card showing the
  offer's buttons during a watch; "(likely)" on board cells; `evidence.requests` without an index;
  step names in titles; the "the step that stopped ✓" tick on a nothing-failed case (Ken SF3);
  "recorded" in the flaky pair's comment; the stub drawn four ways; retiring absence tests; the
  watch verdict's type written inline.
- **"I'm not sure" on the watch offer** stays (the concept: it is a real answer on every card);
  only Skip's tick changed.
- The triage of an office-log case still reads *no replay check (nothing failed on this device)*
  (decision 96 keeps that reason; a new reason was not added).
- The help page's storyboard caption and "Help was open" rule have no dom test of their own (they
  need a replay fixture); the next walkthrough should show them.

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`fd404b9`) | After (`afa3ca0`) |
|---|---|---|
| Code | +29783 / −3602 (223 files) | +29842 / −3602 (223 files) |
| Docs | +5119 / −173 | +5135 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +12811 / −1375 (82 files) | +12917 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged |

Code grew by 59 lines net (decision 96 removed its skip; the office-log conditions, the helper's
reply, the office log's sent line, the tuck edges and the storyboard conditions added), tests by
106 (seven unit-test extensions or new cases, one dom test, one tuck test).

### Checks

On `afa3ca0` (code), with this section added after:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 62, astro-dev-edit 347 with 5 skipped, web 458, control-plane 481, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 97 of 97 passed on the first run.
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/pw-webkit pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Fix round 10 (walkthrough review round 9)

Ruth, Tomás and Pat were satisfied; Imani, Joy, Ken, Blackout, Developer and Expander were each held
back by one of two bugs: the open office log never sent its waiting entry, and the export gate held
back Margaret's office-log issue header and bundle. Their Blocking and Should-fix items were merged
in `wt-review-9/FIX-9.md` (A and B blocking, C to L should-fix; [SCOPE?] not built). Every fix is a
condition, a reuse, a deletion, a string or a test; no route, table, setting, job or build was added.
The office log gained one 30-second retry on the help page's rhythm (blocker A); there was no
existing loop on that page to reuse, since the office log returns before the help page's check
starts.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| A The open office log sends (Imani B1, Joy B1, Blackout B1, Expander B1, Pat SF5) | `9c9d1af` | While its tray holds an entry, the open office log retries every 30 seconds, so a computer that stays online through a server outage sends it with the page open. *Sent. For … (HLP-…) is in Halley.* takes its label from the tray item, so an entry that goes when the log is opened again is told too. Two dom tests (no reload, no `online` event; and sent at load), both failing on the old code. No e2e (one would wait 30 s). |
| B The gate and Halley's office wording (Ken B1, Developer B1, Imani SF2, Joy SF2, Blackout SF1, Pat SF2) | `49c1b77` | The office form's labels and reporter words (*office*, *reached*, *trying*, *name*, *email(ed)*, *rang*, *texted*, *came*, *call*, *text*, *message*, *account*, *estimate*) join the gate's common words, so Joy's *Emailed at 9:20* no longer makes *the office log (they emailed)* a phrase from inside the church. The office-log unit test uses the walkthrough's real words and asserts Triage, Reporter, Seen and the bundle (and that her words don't leave). |
| C Decision 96 leftover (Pat SF1) | `00ea190`, `35bbd23` | For decision 96's reasons only (nothing failed on the device, or no device: `noReplayLine`), Sam's panel and the drafted-message, waits and sent-anyway comments say *No replay check (nothing failed on this device).*, never *Run pnpm repro …*; the issue's footer keeps only the `/fixed-message ok anyway` clause. `35bbd23` narrowed the first version, which also covered failures in front of Halley: the full e2e showed those are still replayed by the developer. |
| D *The rest went.* before anything went (six reviewers) | `df730fa` | The person's kept-in-Halley line shows only once the case went. One dom test. |
| E/F One answer to step, device and replay (Imani SF3, Ken SF1 SF3 SF4, Developer SF1, Pat SF3) | `c263f42` | The brief has no *Expected* without a step (the issue's rule); the triage's fallback evidence is *the office's account* with no device. A case with no device gives *no replay check (no device came with it)*, never *nothing failed on this device*. A replay with nothing to draw (the case page's rule, now `replayDraws`) is not offered by the issue's Replay section, its `help:replay-attached` label or the receipt's line (Ken). A no-device case with nothing in Halley's logs has no empty Evidence or trace section; the Cause line drops *evidence: -*. An outage or a decision-96 case has no `pnpm repro` command in its JSON (a failure in front of Halley keeps it, `35bbd23`). With B fixed, *around the time the office gave* and *the developer gets the time window* are true again (Seen is on the issue). |
| G The office's words on Sam's view (Developer SF2, Expander SF3, Joy SF3) | `d7bfee0` | *The office wrote:* in "What they did and said", line breaks kept. |
| H Outbox row (Ken SF2, Developer SF4) | `7651ba8` | Every row names its case (an issue's own update takes its first case's code). |
| I The ending said once (Ruth SF1, Tomás SF2, Imani SF4) | `56b4c7f` | Halley's own conversation message that repeats the case's headline is left out (with it the second *What changed* and *Your report helped*). |
| J The same sitting (Tomás SF3, Imani SF5, Developer SF6, Expander SF4) | `239b9e9` | *Opened Help again in the same sitting.* is not added twice in a row. |
| K Bea's storyboard (Ruth SF3, Imani SF6, Expander SF1) | `f48785f` | A step with only Halley's state is the small drawn box (screen name, its label), not a heading block; the failing box's second line names what was pressed (*New edit*), else the screen. |
| L The watch strip and the chat (Tomás SF1, Imani SF5) | `05218e3` | On a phone with the chat card open at the bottom, the strip sits just above it (measured on its own one-second tick). |
| Docs | `78296c3`, `abdc5e7` | `broken-days`, `help-feedback`, `help-step-by-step` updated, `halley-help` re-stamped; generated files rebuilt. No screenshot showed a changed screen. |

Each theme has a test that fails on the code before it (checked by running the new test against the
old source for A, B, C, D, E/F, H, J, K; G, I and L are a label, a filter and a placement, each with
its own assertion).

### Not done, and why

- **[SCOPE?]:** replacing the shared `inFrontOfHalley()` classifier with a code from the server (Pat SF6); the watch verdict's two wordings and inline type (Pat SF7); retiring absence tests (Pat SF8); the ticket stub drawn four ways (Pat SF9).
- **Not this round:** Sam's copy of the person's card showing the offer's buttons during a watch; "(likely)" on board cells; `evidence.requests` without an index; step names in titles; "the step that stopped ✓" on a nothing-failed case; "/replay fails recorded" on the flaky issue.
- **The late `help:replay-attached` label** now also needs a replay that draws; the label added at open uses the same rule.
- **For the next walkthrough (no code):** a frame of decision 96's gate on a nothing-failed case (Developer SF5, Pat SF1); the office log left open through an outage, sending by itself; an entry arriving after the outage settled (Blackout B1); a hard-refused outage (Blackout SF3).

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`048d97b`) | After (`abdc5e7`) |
|---|---|---|
| Code | +29842 / −3602 (223 files) | +29945 / −3602 (223 files) |
| Docs | +5205 / −173 | +5211 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +12917 / −1375 (82 files) | +13078 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged |

Code grew by 103 lines: the office log's retry and sent line from the tray (A), the gate's word list
(B), `noReplayLine` and its callers (C), `replayDraws` and the no-device conditions (E/F), the
conversation filter (I), the storyboard's drawn box and caption (K), the watch strip's placement
(L). Tests grew by 161 (two dom tests for the office log, one each for D, I, K and L, a new office-log
unit test, and extensions of seven existing tests).

### Checks

On `abdc5e7`, with this section added after:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 62, astro-dev-edit 347 with 5 skipped, web 464, control-plane 482, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 97 of 97 passed. The first full run (before `35bbd23`) failed three: two because the JSON's `pnpm repro` command had been dropped for a failure in front of Halley (fixed by `35bbd23`), and the real stop, whose reload never reached `/help` (it passed on the rerun of its file and in the final full run).
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/pw-webkit pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Fix round 11 (walkthrough review round 10) and owner decisions 97 and 98

Ruth, Tomás, Imani, Blackout, Developer, Expander and Pat were satisfied; Joy and Ken were each held
back by one blocker: decision 95's words were not used everywhere ("told anyway"), and a repair was
called "fixed it" when the part was already working before it ran. Their Blocking and Should-fix
items were merged in `wt-review-10/FIX-10.md` (A and B blocking, C to K should-fix; [SCOPE?] not
built). Every fix is a condition, a reuse, a deletion or a string; no route, table, setting, job,
outcome value or build was added. Owner decisions 97 (a nothing-failed case a repair made work keeps
its Try again button) and 98 (a late office or email report stays a lone report) are recorded in
CONCEPT.md; both describe what was already built, and `broken-days` now says 98.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| 97, 98 | `da1e4bb` | Recorded; `broken-days` says a report arriving after its outage ended stays an ordinary report waiting for *Halley is answering again*. |
| A Decision 95 everywhere (Joy B1, Pat SF2, Developer SF5) | `af01c04` | What Help noted says *(it worked; I'll let Sam know anyway)* and the conversation *It worked; I'll let Sam know anyway.* No "told … anyway" is left in code, tests or help documents. |
| B "Fixed it" only when it was broken (Ken B1) | `aa3d129` | A server repair whose before-check was already ok is `not_fixed` (retrying GitHub keeps its own answer); a device repair reported `fixed` with an ok before-check likewise. The line says *it was already working, so that changed nothing Halley can see.*, the card *That part was already working. I'll send what I saw.*, Joy's card *(it was already working)*. So no *a repair fixed it*, no `severity:low`, and the bundle's outcome agrees with its checks. The repair e2e (a running preview) now expects the honest line; the "fixed it" path stays covered by the unit tests. |
| C The conversation after an ending (Ruth SF1-3, Tomás SF2, Imani SF1-2, Joy SF2-3, Developer SF4, Expander SF1-2, Pat SF1) | `f5129f7` | Halley no longer posts *The change is in Halley now. Sam is checking the message to send you.* (the tracker's stage says it). The filter leaves out only the case's ending (its own, or decision 72's once told), so Sam's stuck view hides nothing else; *No messages yet.* only when there were none. Decision 43's sentence is one constant, *Halley is answering again. Please try once more.* |
| D Decision 96's gate (Ken SF3, Tomás SF3, Imani SF3, Developer SF1, Pat SF3) | `79da84b` | Under the no-check reason the panel says *Nothing to replay, so send it with "Can't be replayed, send anyway".* in place of the waiting line; the fixed-waits comment *Not sent yet. No replay check (…). Reply `/fixed-message ok anyway` to send it.*; the issue's footer gives the reason, not *see Reproduced above*. |
| E Triage evidence and the bundle's replay (Ken SF1-2, Developer SF2, Imani SF3, Pat SF4) | `70cc017` | The issue's Triage line uses `evidenceFallback` (*the office's account* / *the step strip*), never a bare `stepStrip`; the bundle's `replay.strip` and link follow `replayDraws`. |
| G The office's words on the person's page (Joy SF1, Imani SF5, Pat SF5 in part) | `3e36ad3` | The person's receipt says *You emailed the office. What you were trying to do: "…".* and quotes only the notes as *The office wrote:*. Display only. |
| J Nothing-failed and unsent pages (Tomás SF1, Imani SF4-5, Joy SF1, Ken SF5) | `9a2215e` | No *the step that stopped* item where nothing failed; the receipt box says *What will be sent* until the case went; an office-log or email case shows no list of what came from a device (Expander SF4). |
| H Office log sent line (Joy SF4, Blackout SF3, Expander SF3) | `546a8f1` | *Sent: Bea Lindqvist's report (HLP-…) is in Halley.* |
| I One rhythm (Pat SF7) | `6c7576d` | `HELP_PAGE_RHYTHM_MS` for the page's check and the office log's retry. |
| K The office's time (Joy SF5, Developer SF3) | `1154a43` | What Help noted on an office-log case: *The office gave the time as about 02:40 (an estimate).* |
| Docs | `57c78e5` | `broken-days`, `help-feedback`, `help-step-by-step` updated with the themes; `halley-help` re-stamped (its examples still hold); generated files rebuilt. No screenshot shows a changed screen. |

Each theme has a test that fails on the code before it (run against the old source for B and E;
the others assert a changed string or condition the old code did not produce).

### Not done, and why

- **F, a code beside "why no replay" (Pat SF6):** not a small refactor. The reason travels to the web as the developer API's `noReplay` string and is compared there, in the shared `noReplayLine` and in the shared `inFrontOfHalley()` classifier, which reads the issue's hypothesis (no code exists there); about 32 sites across the schema, server, panel and tests. Left as [SCOPE?].
- **G, labels out of the stored words (Pat SF5):** not simple. The server reads how the person reached the office back from the stored words (the issue's Reporter line); keeping it elsewhere needs a new case field. Only the person's display changed, so the gate's office words stay as fix round 10 left them.
- **"Phone call" after clearing (Expander SF3):** the form is reset; *Phone call* is the select's first choice and default (Joy: "just the form's default, not a leftover"). A blank choice would add a state.
- **The Replay section and `help:replay-attached` on a nothing-failed case (Imani SF3):** kept where the person's replay draws something (the case's storyboard is evidence even with no replay check); where it draws nothing they were already gone (fix round 10). Only the footer changed.
- **[SCOPE?]:** the office's estimate on an outage's fold line and the ±30 minute join (Ken SF4); the watch verdict's two wordings (Pat SF8); retiring absence tests (Pat SF9); the ticket stub drawn four ways (Pat SF10).
- **Not this round:** Sam's copy of the card's watch buttons (Expander SF5); "(likely)" on board cells, `evidence.requests` without an index, step names in titles, the stitched trace's Help lines (Developer SF5); "/replay fails recorded".
- **For the next walkthrough (no code):** an office entry after an outage settled and a hard-refused outage (Blackout SF1-2).

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`5444c32`) | After (`57c78e5`) |
|---|---|---|
| Code | +29945 / −3602 (223 files) | +30006 / −3602 (223 files) |
| Docs | +5279 / −173 | +5298 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +13078 / −1375 (82 files) | +13170 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged |

Code grew by 61 lines: the repair's before-check condition and its wording (B), the ending-only
filter (C), the no-replay send line (D), the person's office sentences (G), the receipt's title and
no-device condition (J), the office estimate line (K) and two small helpers (`repairNoted`,
`officeTimeNoted`) so the case page's lines are unit-tested. Tests grew by 92.

### Checks

On `57c78e5`, with this section added after:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 62, astro-dev-edit 347 with 5 skipped, web 468, control-plane 483, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 97 of 97 passed, first run.
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/pw-webkit pnpm test:e2e:webkit`): the two offline `/help` journeys passed.

## Fix round 12 (walkthrough review round 11) and owner decisions 99 and 100

Ruth, Tomás, Imani, Joy, Blackout, Expander and Pat were satisfied; the Developer and Ken were held
back by one shared blocker: Tomás's case, which went through while Help watched and whose preview was
already working, was filed `severity:high` "Blocks: Ask the assistant for a change.". Their Blocking
and Should-fix items were merged in `wt-review-11/FIX-11.md` (A blocking, B to L should-fix;
[SCOPE?] not built). Every fix is a condition, a reuse, a deletion or a string; no route, table,
setting, job, outcome value, stored field or build was added. Owner decisions 99 (Help keeps
offering *Restart my draft* after a repair found the part already working) and 100 (an office or
email report within ±30 minutes still joins the outage, and both times stay) are recorded in
CONCEPT.md; both describe what was already built, so those panel items were not built.

### Themes

| Theme | Commits | What changed |
|---|---|---|
| 99, 100 | `fde6f27` | Recorded (as built). |
| A Severity follows the case's evidence (Developer B1, Ken B1, Imani SF2, Pat SF9) | `8171819` | One condition in `severityOf`: a broken case whose watched try went through, or where nothing failed and every repair found the part already working, is `low`, *Blocks nothing now: it went through while Help watched.* / *…: it was already working.* Tests: the issue's label and Severity, and the brief's severity after an ok/ok repair. |
| B One `/fixed-message ok anyway` wording (Developer SF1, Ken SF2, Imani SF5, Expander SF5, Pat SF3) | `60362a2` | `NO_REPLAY_SEND`, *Reply `/fixed-message ok anyway` to send it.*, in the drafted-message comment (no more *if it can't be replayed*), the fixed-waits comment and the issue footer. |
| C A lone report's severity (Developer SF2, Ken SF3, Blackout SF1) | `ec05f6b` | *…; nothing in this case shows Halley was down.* |
| K No step where nothing failed (Ken SF1, Developer SF6) | `02af789` | `stoppedStep`: a broken case where nothing failed names no step in the issue's title or *Expected* (Tomás's read *during draft.sync* / *`draft.sync` completes.* though the sync answered 200). |
| G A repair said once (Pat SF8, Tomás SF2, Imani SF6) | `f974900` | The repair's *Already tried: …* conversation message is no longer posted; What Help noted lists it. A deletion. |
| J Decision 96's panel (Pat SF7) | `8cb53af` | The second line under the no-check reason goes (`HELP_NO_REPLAY_SEND_LINE` deleted); the reason and the button speak, as on the stuck panel. |
| D, L Helper views (Joy SF2, Developer SF3, Imani SF3, Expander SF3/SF5, Pat SF4) | `8ffc5d4` | No Conversation card on a helper's view when it has nothing to show (they write in *For the helper*); the person's last card's buttons read *Choices: …*, not live-looking pills. |
| D, E, F, H, I The receipt (Joy SF1/SF3/SF4, Developer SF4/SF5, Expander SF2/SF4, Imani SF3, Pat SF1) | `0e91582` | On a helper's view the receipt names the person (*Bea rang the office.*, *What Ken was trying to do*) and the tracker line promises nothing (*Sent to Sam.*); *Help tried* includes the watched try; it and Joy's *Tried:* line list the watch and repairs in the order they happened; *In your words* quotes only what was typed in the box. The form's labels and the office's four *how* choices live once (shared `HELP_FORM_LINES`, `HELP_OFFICE_HOW`) with one parser (`caseFormOf`) for the receipt, the Reporter line and Joy's card; `OFFICE_HOW_FOR_PERSON`, `OFFICE_HOW_WORDS` and the two regexes are gone. |
| Docs | `eff005e` | `help-feedback`, `halley-help` updated; `broken-days`, `help-step-by-step` re-stamped; generated files rebuilt. No screenshot shows a changed screen. |

Each theme has a test that fails on the code before it (run against the old source for A, K and the
helper-view DOM test; the others assert a changed string or condition the old code did not produce).

### Not done, and why

- **Decisions 99 and 100:** the panel's *Restart my draft* after *already working* (Tomás SF1, Imani
  SF1, Expander SF1, Ken SF5, Pat SF2) and the two times on an outage page (Ken Q1, Joy SF5, Imani
  SF4, Blackout SF2, Pat SF5) stay as built.
- **[SCOPE?]:** one shared `noDeviceOf` for the two web copies (Pat SF6); storing the office form's
  fields as fields (Pat SF1, second half); carried over from round 11 (display-string reason
  compares, the watch verdict's two wordings, absence tests, the ticket stub drawn four ways, the
  office log's outbox row and sent line naming one entry two ways).
- **Not this round:** "(likely)" on board cells, `evidence.requests` without an index, the stitched
  trace's Help lines on GitHub, "Since last good: Not known" on office-log briefs, "answer walk" in the
  masked recording.
- **For the next walkthrough (no code):** a refused-connection real outage, Harold's case answered,
  an outage settling by its quiet spell, one WebKit frame of `/help` (Blackout SF3).

### Size

Measured as before (`git diff --numstat e903458 <rev>`, grouped with `wt-review-4/group.awk`):

| | Before (`bba4e7c`) | After (`eff005e`) |
|---|---|---|
| Code | +30006 / −3602 (223 files) | +30053 / −3602 (223 files) |
| Docs | +5367 / −173 | +5381 / −173 (before this section) |
| Generated | +120 / −16 | +120 / −16 |
| Tests | +13170 / −1375 (82 files) | +13240 / −1375 (82 files) |
| Routes, tables, settings keys, jobs, builds | unchanged | unchanged |

Code grew by 47 lines: the severity condition (A), `NO_REPLAY_SEND` (B), `stoppedStep` (K), the
receipt's voice for a helper, `caseFormOf`, `firstNameOf` and `triedInOrder` (D, E, F, H, I), the
helper-view conditions (D, L); less the repair message (G), the panel's second line (J) and the two
office maps and regexes (I). Tests grew by 70.

### Checks

On `eff005e`, with this section added after:

- `pnpm build` and `pnpm typecheck` pass.
- `node scripts/check-no-silent-catch.mjs` and `node scripts/check-log-codes.mjs` pass.
- `pnpm help:stale` lists nothing. `pnpm help:labels`, `pnpm help:build` and the app-help skill test (7) pass.
- `pnpm test`: all pass (shared 62, astro-dev-edit 347 with 5 skipped, web 469, control-plane 484, workspace-runner 209).
- Full e2e (`pnpm test:e2e`, all 12 files, `HALLEY_E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`): 97 of 97 passed, first run.
- WebKit (`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/pw-webkit pnpm test:e2e:webkit`): the two offline `/help` journeys passed.
