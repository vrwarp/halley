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
  `screen`, `intent`, `tap`, `request`, `live_message`, `live_connection`, `assistant_run`,
  `error`, `freeze`, `console_error`, `service_worker`, `network`, `device`, `recorder`, `repeat`.
- **Two zones by construction.** Top-level fields only accept ids, codes, enums, numbers, route
  templates, fixed labels and normalised stack frames (patterns and enums, objects are strict).
  Free text may only live in the optional `inside` object (`message`, `stack`, `path`, `detail`).
  `toExportableEvent(ev)` drops `inside` and re-checks against `ExportableHelpEventSchema`
  (strict, no `inside` allowed); it returns `null` if anything would not pass. The export gate
  (a later slice) should use it.
- Helpers: `parseHelpEvent`, `routeTemplate(path)` (literal words only from `HALLEY_ROUTE_WORDS`,
  everything else `:x`; `/p/<id>/…` becomes `/p/:x/*`; query dropped), `normalizeStack(stack)`
  (Halley's own frames as `{file, line, col, fn}`, e.g. `assets/index-Ab12.js` or
  `control-plane/dist/routes/publish.js`; anything else one `<external>` frame).
  `control-plane/test/help-route-words.test.ts` fails when a new route word is missing.
- `FrozenCaseSchema` / `FrozenCase`: `{v, code, createdAt, expiresAt, deviceId, trigger, events}`.
  Trigger kinds: `http_5xx`, `network_error`, `request_hanging`, `error_boundary`,
  `unhandled_rejection`, `window_error`, `manual`; with `requestId`, `route`, `method`, `status`,
  `name`, `action` (the intent in progress).

### Reference codes (`packages/shared/src/reference-code.ts`)

Format `HLP-DDDN-NRRC`, e.g. `HLP-7K2Q-M4XA`: `DDD` the UTC day since 2025-01-01 (base 24, good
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
- Control plane: honours a well-formed incoming `X-Request-Id` (`resolveRequestId`), echoes it,
  and sends `X-Halley-Time` on every response (`control-plane/test/help-trace.test.ts`).

### Flight recorder (`packages/web/src/help/`)

- `recorder.ts`: `FlightRecorder`; `instance.ts`: `getRecorder()` (the page's one recorder; a
  never-started memory one before installation); `instrument.ts`: `installHelpRecorder()` (called
  in `main.tsx`), `recordError(err, source)`, `recordScreen(screen, routeTemplate)`.
- Storage (`recorder-store.ts`): IndexedDB database `halley-help` (stores `events` with index
  `t`, `cases` keyed by code, `meta`), or `MemoryRecorderStore`.
- Limits (`RECORDER_LIMITS`, overridable per instance): window 10 min, ~5 MB, frozen cases 7 days
  (max 30, each up to 512 KB of the newest events, one per failure kind/route/status a minute), hanging 30 s, freeze 2 s, overhead budget
  2 % of wall time per 10 s, 5 own errors, 5 freezes a minute, heap 90 %, flush every 1 s, a
  repeated failure summarised after 30 s quiet.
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
- Docker: both Compose files mount a `halley-logs` volume at `/logs` in **both** containers and
  set `HALLEY_LOG_DIR=/logs`; the entrypoints create and own it. The collector in the control
  plane therefore reads the supervisor's and runners' files too.

### Structured log codes

- Every server error line has a `code` (written right after `level`), e.g.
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
