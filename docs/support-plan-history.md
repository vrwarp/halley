# Support plan: review history

How each round's conditions were resolved. These tables are a record, not the design: many rows
describe designs that later rounds replaced. The current design is `docs/support-plan.md`.

## Round 11 (confirmation)

Sam and Helen: ready to build. All nine reviewers are ready. Sam's last point (where the
"update finished" marker lives, since going back replaces the database) is answered: a state
file next to the copies, and a test that makes an edit between going back and updating again.

## Round 10

Ready to build: Dana, Marcus (since round 8), Priya, Jordan, Riley, the author, the critic.
Conditions answered in revision 11:

| Condition (who) | Resolution |
|---|---|
| A repeated update after going back reuses a stale pre-update copy (Sam) | A copy for a version pair is reused only while no start on the new version has finished its migrations since; test: update, go back, update again |
| The board page must not promise Delete for good before it exists (Helen) | The statement says which version brings it, and what to do until then |
| Re-sync from GitHub does not exist (author, critic, Jordan) | A runbook procedure, not a button |
| The check would find `main`'s history in every workspace (Riley) | Objects reachable from `main`'s history are excluded and reported as history; test |
| Backups sentence; board wording (Riley, Helen) | Chat records only; "which can be months" on the board page too |
| Six-month review written three ways (Riley) | One test, guided check exempt; drop order written before phase 2 |
| Delete for good v1 size (Riley) | Daily history check and mailbox deletion moved to a later version |
| Old tables misleading implementers (author) | Moved here |

## Gap to resolution (round 9)

| Condition (who) | Resolution |
|---|---|
| Delete for good finds Halley's own re-encoded copies (critic, Helen) | Found by where it came from (staged id, tool outputs, paths, conversation marker), not bytes; "no copy as Halley stored it" |
| Conversation store, every object store (critic) | Cleaned by marker, `VACUUM`, WAL checkpoint, old copies removed; control-plane transcripts too; every workspace searched |
| Order loses the last edit; real hold (author) | Refuse writes, final backup under lock, hold flag released in `finally`, stop, rewrite, re-create; one draft at a time; test with a checkpoint under 2 s before |
| Already on `main`: history, open drafts, references, live item (critic, Riley) | Honest: stays in history; owner-only history rewrite in the runbook, then **Re-sync from GitHub**; open drafts named, not rewritten; removal draft from the live site fixes references; **Unfinished** for the live site and for history |
| "Done" while still findable; person away (Priya, Helen) | Starts with what is true; never names someone away |
| Removal publishes other people's work (Priya, Helen) | Removal draft starts from the live site |
| Mailbox (Priya, Helen, critic) | Halley's copy only; office mailbox only when ticked, result reported |
| Backups wording (Riley) | Real lifetimes; backups contain chat records |
| Continuation input deleted with the run (author, critic) | Its own pending record, written before the run row is deleted |
| Pre-update copy in a restart loop (Sam) | First copy per version pair wins; `app_version` after success; test |
| Developer image in the first two releases (Jordan) | Three images until phase 0's compose change |
| WebKit security (Riley) | Security checks must pass to call it a Safari fix; otherwise "Safari is not yet protected" |
| P holds phase 0 (Riley) | 6-week time box |
| Delete for good size and place (Riley, author) | After phase 1 steps 3 to 9, three pull requests, may slip |
| Smaller: scheduled close, issue config, required checks, healthz wording, one backup list, edge note, kept-ref lifecycle, AI terms link (Jordan, Sam, author, Helen) | Written |

## Gap to resolution (round 8)

| Condition (who) | Resolution |
|---|---|
| Delete for good: workspaces, reflogs, stored conversation, emailed photos, concurrency (critic, author) | Backups paused; workspaces re-created from the rewritten branch; image removed from the stored conversation; raw email and mailbox copy deleted; final content search reported; test with an inline edit straight after |
| Delete for good: already live; backups (Riley, critic) | "This photo is on your live website now" first, **Remove it from the website** by publish; database and NAS backups said plainly |
| Delete for good: Continued drafts (Helen) | Found by content in every draft branch and kept ref, listed, removed |
| GitHub steps: whose account; honest clearing (Priya) | Names the account Halley uses; Halley checks daily and clears it; no "repository"; public means "anyone on the internet" |
| Calm first line; whoever pressed sees "Unfinished"; button says it doesn't change the site (Dana, Marcus) | Written |
| Continuation hook (author, critic) | One function on every path that records the merge; stored, once per run, retried; restart and failed-deploy tests; kept ref under `refs/heads/halley/kept/` |
| Pre-update copy replaced by going back; failure (Sam) | Named with both versions, two kept; if the copy fails nothing migrates, one log line |
| Release order; WebKit gate without exit (Riley, Jordan) | Three numbered releases; P's release is the final one with `full`; WebKit "no worse than today", owner decides within a week |
| Key to third parties via stylesheets (Riley) | `Referrer-Policy: same-origin` on every `/p/` response; tested in Chromium |
| Key rotation on loss of access (critic) | Dropped; **New preview link** stays |
| State-changing `GET` under `/api/*` (critic) | Listed and made `POST` in phase P |
| Settings verified, secrets deleted and rotated (Jordan) | Written, checked with `gh api` |
| Action permissions and triggers; workflow permissions; CODEOWNERS for workflows; size-check re-run (Jordan) | Written |
| "Maintainer's mailbox" (Jordan) | "Author's" |
| Requester email (Marcus, Helen, Priya) | Real day; "phone the church office" if urgent; never names someone away |
| 6-month threshold as a number (Riley) | Fewer than 5 non-admin reports in 6 months removes the reports subsystem |
| Rewrite memory (Sam) | Streams |

## Gap to resolution (round 7)

| Condition (who) | Resolution |
|---|---|
| `/__halley_p/` serves draft content at the app's origin by cookie (critic, author) | Deleted with the worker's rewrite, `clientSessions` and the `Referer` match; J28 tries it and a keyless `/p/` |
| CORS from an opaque origin (author) | `Access-Control-Allow-Origin: *` without credentials and preflight on `/p/` |
| Bridge list, WebSockets, warm pool, reload listener, internal callers (author, critic) | Full message list; every `/p/` upgrade refused; key minted with the warm slot; `e.source === parent`; callers listed |
| Key rotation restarts drafts mid-edit (author, Sam) | Only drafts the person owned or last opened, applied when the workspace next sleeps |
| Chromium only (Riley) | J28 on WebKit in CI before P's release and nightly; P waits for it |
| Window without updates; P's fallback contradicts R (Riley, Jordan) | R's first pull request and the first `v*` release on the same day; P is a tagged patch release; fallback removed |
| Rollback target lacks the fix (Riley) | Cut after P where possible, otherwise said in `upgrading.md` |
| Second origin as plan B (Riley) | Removed; the honest fallback is preview-only failure with a notice |
| Continuation mechanism, owner, failure, test (author, critic) | Built in the mirror from the merged commit plus left-out paths; original owner; kept ref and code on failure; test with `main` moving and a contributor owner |
| Continuation drafts confusing or piling up (Dana, Marcus, Priya, Helen) | Top line saying what it is and that it can be deleted; numbered titles; 30-day "not needed?" listing |
| Delete for good overclaims (Riley, critic, author, Helen, Priya, Marcus) | Removes autosave and other refs, copies in other drafts, staged originals, screenshots, build output, chat attachments; names what it cannot (AI service, chat text, GitHub); public or private said plainly; **Remove it from GitHub**; stays "Unfinished" until confirmed; owners told; two-step confirmation; own pull request |
| Docker Hub credentials (Jordan) | Only in `edge` and `release` environments |
| Branch protection vs a single author (Jordan, author) | Checks, no force-push, enforced for admins; human gate on releases; second reviewer when one exists; owner decides |
| Receiver wording (Jordan) | The author, who owns the repository |
| Requester email wording (Marcus) | "Marcus has it and will pick it up on his next working day" |
| Pre-update copy stale (Sam) | Automatic copy before migrations on the first start of a new version |
| SSH put-back, WAL files, marker file (Sam) | Written |
| How admins hear about the security fix (Sam) | GitHub release to watch, pinned issue |
| Statement: what a bundle is, who sees bills (Priya, Helen) | One sentence on bundles; the runbook table names who watches for bills |

## Gap to resolution (round 6)

| Condition (who) | Resolution |
|---|---|
| Referer from a sandboxed frame (Riley, author, critic) | Tested in Chromium: none sent. Server rewrites root-relative addresses in HTML and CSS; stylesheet `Referer` kept; JavaScript-built addresses fail in the preview only; second origin considered |
| Own-tab escape through Referer routing (critic) | Every preview-routed response sandboxed; document requests redirected to the keyed address; J28 covers `location='/x'` |
| Key lifetime (critic, author) | Stored with the draft; rotated only on loss of access or on request; internal callers use the keyed base |
| Key-only `/p/`, WebSocket, live reload facts (author, critic) | Key only under `/p/`; no WebSocket rule (`hmr: false`); reload by message |
| Bridge messages untrusted; `Origin` middleware scope (critic) | Fixed message list to fixed endpoints; middleware scoped to `/api/*` |
| P waits on R (Riley) | It does not; ships the way updates ship today if R is not ready |
| **Publish without this page** loses the change (author, critic) | Automatic continuation draft from `preExcludeSha`; test; help document changed; cap after two files |
| Remove for good (Helen) | **Delete from this draft for good**: history folded, mirror replaced and pruned, honest about copies already on GitHub |
| `latest` moves on every merge; version; tag protection; branch protection now (Jordan) | Phase R before phase 0's first merge: `edge` on main, `latest` only on `v*`; one version; tag ruleset; `release` environment; owner actions now |
| Bundles in the repository; AI tools (Jordan) | `.gitignore` pattern, CI check, fixture-only sample; honest wording about AI tools |
| Compose changes never reach installs (Sam) | `HEALTHCHECK` in images; `compose` changesets shown as lines to add |
| Status names a folder it can't confirm (Sam) | Names it only when `HALLEY_DATA_HOST_DIR` is set; otherwise says Docker volume, runbook gives SSH steps |
| Untried steps said only on Status (Priya) | Said in the email and notes themselves |
| Names, role-aware next steps, page names (Dana, Marcus, Priya) | "Tell Marcus"; next step for the person who would be told; page before file; loud warning for an existing page left at last week's version |
| Statement contradictions (Riley, Jordan, Helen) | Recipients default; **Copy** first; once a day; sent folder; receiver wording; example uses a server code |
| Emailed-in requests stuck (Helen) | One email when recipients are reminded |
| Removal note names volumes (Sam) | Named, with SSH commands |
| Pre-update copy rotated away (Sam) | Kept outside the 3 |
| Order and scale (Riley) | Repository side moved to phase 3, where it is first used |

## Gap to resolution (round 5)

| Condition (who) | Resolution |
|---|---|
| Preview design undecided: Service Worker and Referer routing, live reload, bridge, starting pages, inline edits, token vs Astro base (author, critic, Riley) | Decided now: per-draft key in the base path; Referer routing with `Referrer-Policy: same-origin`; WebSocket accepts null origin with key; message-only bridge; writes through the app; widened fallback; J28 checks `/images/x.png`, live reload and inline edit; three pull requests |
| Preview fix in parallel, `SECURITY.md` and private reporting now (Jordan, Riley) | Phase P starts now beside phase 0; `SECURITY.md` and private reporting before any code (owner's action) |
| No release process exists; changesets undefined (Jordan) | Phase R: tagged release workflow, labels, build-time settings, Docker Hub, GitHub release; `.changes/` YAML with a Zod schema; Status says "No published releases yet" until then |
| CODEOWNERS, branch protection, size limit enforced (Jordan) | In phase R; size check with `large-pr` override |
| "Leave that change out" used undo, which drops later changes (author, critic, Riley) | **Publish without this file** using publishing's existing `excludePaths`; named by change, not person; notice to whoever touched it; new-file links named |
| Backup cadence unstated (Riley, author) | Stated: after every checkpoint, 2 s debounce, as the code does today; save lines answer "can I close this?" |
| `.env` copies; retention of every backup; host path; untried rollback (Sam) | Mode 600, keep 5 in both places, `--no-env-copy`, bold warning; **Back up now** keeps 3; host path from compose; Status labels steps untried until the DSM 7.2 run, which is phase 0's release |
| Update email says back up first; email failure visible (Priya) | Email and notes start with **Back up now** and link the clicks; "Halley can't send email" on Status and dashboards |
| Statement: who receives, email retention (Helen) | Named role and single person; email kept in that inbox until deleted, deleted on request; cost line |
| Statement contradictions (Riley, critic, author, Jordan) | Any admin can send; recipients default; outbound checks listed; code spelling; example generated by a test |
| Alerts default (Riley, Marcus) | One admin: that admin; several: dashboard asks every admin until chosen |
| "Reports are off" when everyone is away (Riley, critic, Dana) | "Nobody can receive reports right now."; real **Also send a text** button; reminders go to all admins if all recipients went away |
| Reporter forgets (Dana) | One in-app notice after a working day without reply |
| Working days in churches (Priya) | Admins tick the office's days |
| Mail in the browser (Priya) | Address and text with **Copy**; `mailto:` as a link |
| Take back cannot recall email (critic) | Said on the button |
| Phase 0 keeps the branch backup (critic) | Stated |
| Usage review measure (author, Riley) | Owner's database plus asking; more than one occasion; told before removal |
| Action rules, `unknown-code`, signature search (Jordan, author) | Fixed; `sig:` field |
| Outside accounts in the church's name (Helen) | Runbook table; church email; costs go to the church |

## Gap to resolution (round 4)

| Condition (who) | Resolution |
|---|---|
| Preview fix first; CSP on `/p/`; Origin null; token rules; Referrer-Policy; expiry; automated test; SECURITY.md; advisory (author, Jordan, Riley, critic) | Phase P right after phase 0; all listed; fallback decided; advisory is the owner's call, recommended |
| Save line must cover workspace changes; where the backup is (author, critic, Riley) | Three-way comparison (backup, workspace, browser); backup is the control plane's git mirror on the server |
| Offline page still claims work is kept (Sam, Riley, critic) | Only "Last save confirmed: time" when the browser knows it; `/p/` excluded; `X-Halley` marker; auto-reload |
| Take back reveals opening (Riley, author, critic) | 10 minutes, regardless |
| Going-back promise too broad; phase 0 rollback contradiction (author, Jordan, critic, Sam) | Promise says what a database restore loses; table drop one release later; going back to `full` needs the backup |
| `update.sh` concrete; Container Manager has no backup (Sam, Priya) | Contents, places, `.env` copy, keep 5, size; **Back up now** on Status; click-by-click steps; first real run on the owner's Synology |
| New-setting warning where people update (Priya) | Email to admins on a release needing a setting; top of the release notes |
| `release.json` needs declared facts (Jordan, author, critic) | Changesets per pull request; `# required` marker; generated at release, never committed; `/releases/latest` only |
| Removal note: keys, bind mounts (Sam) | Nothing to revoke (shared key and credential); bind-mounted folders listed |
| Down-detection on real DSM; same-NAS checkers (Sam, Riley) | External uptime check is the first runbook step; DSM unhealthy notification marked unconfirmed |
| Disk caps (Sam) | Docker log caps; report retention 180 days, evidence 30 |
| A real build failure blocks the whole publish (Marcus) | Names the change and who made it; **Leave that change out** |
| Statement before building, public tickets deliberate (Helen) | `docs/support-privacy.md` written now; GitHub is a deliberate choice each time; email is the church's way |
| Forks default to the project; signature undefined; search before filing (Jordan, critic) | Build-time settings from the release workflow; image label; signature defined; search first, 👍 for repeats |
| Email the developer via the church's mail (author, Jordan, critic) | `mailto:` from the admin's own mail; no limits |
| Nobody to receive; reports off (critic, Dana) | Button replaced with "text your editor" |
| Phase 1 too wide; CI budget (author, Jordan) | Ordered pull requests of ~800 lines; +3 minutes CI budget; replay sample nightly |
| Health details public (critic) | Admin and internal only; `/healthz` "ok" |
| Alerts: default recipient, delay, recovered cap, restart loop (Helen, Priya, Sam, author) | Nobody by default; 15/30/60 min; recovered not counted; restart loop covered by the external alert |
| "Also text Marcus" names one person, fails on computers (Riley, Priya, author) | **Also send a text**; **Copy a message** without a share sheet; the link shows nothing to outsiders |
| Deletion rules for unused features (Riley) | 6-month usage review; replay deletion rule |

## Gap to resolution (round 3)

| Condition (who) | Resolution |
|---|---|
| "Don't close this page" frightening, no way out (Dana, Marcus) | The "can't check" wording says what is kept, what may not be, and what to do; no "don't close" |
| Stall help within 20 to 30 s (Dana) | Expected times in the catalog; 20 s for actions, 60 s for draft start |
| A reply, not a read receipt; deadlines; undo (Dana, Marcus, Riley) | **Reply** with one-tap answers; **needed by** date; **Take back**; no "seen by" |
| Reminders by working days and deadline; away; not to the reporter (Marcus, Riley) | Needed-by or 3 working days; **Away until**; recipients only |
| Texting stays the channel (Dana, Riley) | **Also text Marcus** with a fixed message linking the report |
| Broken link blocks the Friday publish (Marcus) | **Publish anyway** when only **Built page links** fails |
| Board statement before building; off switch; chosen recipients (Helen) | `docs/support-privacy.md` in phase 0; **Support reports on/off**, **Alerts on/off**, recipients by name |
| Simple, tested going back with a promise; warning before an update (Priya) | `update.sh --rollback` and Container Manager steps on Status, the promise in plain words, **Before you update** warnings, a migration test in CI |
| Sending without GitHub (Priya) | **Email the developer**; GitHub optional and shown as public first |
| Short blips, quiet nights; token expiry (Priya, critic) | 15 min hysteresis, recovered email, 3 per day; GitHub token expiry warning |
| Status without Docker socket (Sam, author) | Each service reports its own facts |
| Down-detection independent of Halley (Sam) | Runbook sets up a DSM rule or an uptime checker |
| Probe schedule and cost (Sam) | Listed; no model generation, no counted GitHub calls |
| `update.sh` concrete (Sam) | It exists: backups in `<project>/backups` and `/data/backups`, `--rollback`; the runbook adds the Container Manager path and retention |
| Removal note complete (Sam, Jordan) | Phase 0 list, revocation, order, prune, DSM steps, split PRs, tagged release |
| Break-glass token risks (critic, Riley, author) | Dropped; the runbook covers broken sign-in |
| Same-origin preview before phase 2 (Jordan, Riley, author, critic) | Phase 1b, its own fix with a spike; the owner decides about a public advisory |
| Saved line durable and aware of unsaved edits (author, Riley, critic) | Branch-backup time recorded per draft; unsaved edits named; "can't check" otherwise |
| Update metadata by code (author, Jordan) | `release.json` generated in CI from `.env.example`, migrations and tags |
| Catalog governance (Jordan, author, critic) | Lock file, append-only, TS unions, lint rule, two kinds of parameters, CODEOWNERS on lock and retirements |
| Upstream issues without a church token; no install id; limits (Jordan, author, critic) | Prefilled issue-form link submitted by the admin; per-bundle random id; 3 per week |
| Encryption pointless if non-personal (author) | Dropped, with the removing of parts |
| Journeys contradict the plan (all) | Journeys rewritten to revision 4 |
| Emails vs "note never leaves" (critic) | Principle 5 restated: the church's own people, including their mailboxes, are inside |
| Report routing (critic) | Recipients defined in Support settings |
| Hashed error text guessable (critic) | Error type plus the top built frame instead |
| Offline page guessing (Sam, Riley, critic) | "Can't check your work right now" |
| Replay of little value; gate it (Riley, critic, author) | Built last, one weekend, limited to the five tested journeys; measured afterwards |
| "No AI" slogan contradicted (Riley) | Principle 1 states exactly where AI is and is not |
| CI time (Jordan) | Budget; nightly if over |

