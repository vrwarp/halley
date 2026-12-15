# Plan: Halley support (tech support for the app, then good feedback)

Status: proposal for review. Nothing here is built yet.

## Why

The self-improvement feature (`docs/self-improvement.md`, level `full`) runs an AI developer and a
second copy of Halley beside the normal one. A real install showed what that costs: two more
containers, model catalogs and subscription quotas to understand, draft moves between versions,
watchdogs, and failures that were hard to see from the app. The valuable part was never the AI
writing code. It was that the people who use Halley can say what gets in their way, and that what
they say reaches a developer in a form that can be acted on.

Most "reports" from church volunteers will be "I could not work out how to…", not bugs. So the
companion is **tech support for Halley itself**: the person a volunteer would otherwise phone. It
is not another website assistant. The draft's assistant builds and edits the site; the support
companion never touches site content. What it has that the draft's assistant does not is a view of
**Halley's own state** for that person: their drafts and where each stands, their publishes and
deploys and how they ended, the errors they ran into, their budget and access. For admins it also
sees the server's health, settings and logs. It can explain, diagnose, and do what the person
could do themselves.

When support cannot solve it, the point where the person got stuck becomes the most precise
feedback a developer can get.

## What it can see and do

It sees and does no more than the person could in the app themselves. It just knows where to look
and reads it for them.

| | Everyone (about their own things) | Editors | Admins |
|---|---|---|---|
| **Sees** | Their drafts: state (awake, sleeping, needs attention, expired), last checkpoint, whether it is behind the live site. Their publishes: each step, CI and deploy results, the plain error. Their daily AI budget and what used it. Their reports. Errors the app showed them recently (the step trail). | Also: other people's drafts and publishes, as the app shows editors. | Also: `/api/health/doctor`, the configuration problems Halley knows of (for example a model that cannot be used), the recent server and developer log lines (`GET /api/admin/logs`), the activity log, models and settings. |
| **Can do (after asking "Shall I…?")** | What their own buttons do: **Try again** on a draft that will not start, **Get latest**, **Try publishing again**, **Retry deploy** (where set up), wake a sleeping draft, open the right screen, hand a site-content request to the draft's assistant. | The same on other people's drafts where the app allows editors to. | Admin actions the admin screens offer (restart the improved version, pause, move someone's draft), always with the same confirmation the screen asks for. |
| **Never** | Edit site content, change settings, read other people's drafts' content, see keys or tokens, act without asking. | | Change `.env`, keys or GitHub access (it can say what to change and where). |

Under the hood every look and every action is an ordinary call to Halley's API **as the person**,
so the permissions are exactly the app's. Nothing is reachable that the person's own buttons cannot
reach.

## What the person sees

A **Help me with Halley** panel, opened from the account menu (where **Report a problem or
suggest an improvement** is now) or from a "Stuck? Ask Halley" link on any screen. It works on
every screen: dashboard, editor, publish, admin.

1. **Goal first.** "What are you trying to do?" or "What went wrong?" (for example: "add the
   Easter photos to the services page", "my publish failed", "I can't open my draft"). It looks
   at what it can see before asking: often it already knows ("Your last publish stopped at the
   site checks: a link to /volunteer goes nowhere. Want me to open that draft?").
2. **Guidance.** The companion answers from Halley's help documents (`docs/help/`, the same ones
   the draft's assistant uses through `halley_help`), one step at a time: "Open the draft, click
   the photo, choose **Replace image**…". It can show the help screenshots.
3. **Walking along ("Show me", phase 2).** With the person's agreement, and a bar that stays on
   screen saying "Halley is following your steps" with **Stop**, the companion sees what happens in
   the app while they try (see "The step trail"). It notices where they get lost, and when the app
   does something unexpected it says so: "That error is not you; it looks like a problem in
   Halley."
4. **Either it worked, or there is a clear gap.** Done: nothing is filed. The conversation may
   still leave an anonymous note for the maintainer ("help about X was unclear"). Stuck because of
   a bug, a missing feature or something confusing: "I can write this up for the people who
   maintain Halley. Here is what I would send." The person sees the write-up, can correct it, and
   agrees to send it.
5. **Following up.** The report keeps its page in **My reports**, as now. When the developer
   closes the issue, the person is told in plain words ("fixed in the next update", "not planned,
   and here is why").

Website content is not Halley's business. "Change the service times" is handed to the draft's
assistant, as the report page already does (`siteAgentSuggestion`).

## What the developer gets

A GitHub issue per real gap, in one repository (`HALLEY_FEEDBACK_REPO`), written from a template:

- **Title** in the developer's terms.
- **Goal**: what the person was trying to achieve, in one sentence.
- **Steps to reproduce**, taken from the step trail where there is one, else from the
  conversation.
- **Expected** and **actual** behaviour.
- **Evidence**: the screenshot, the error messages and failed requests from the trail, the
  Halley version (`HALLEY_DEPLOYED_COMMIT` or the image's build SHA), browser and device.
- **Done when**: acceptance criteria the companion proposes and the reviewer may edit.
- Labels: `bug`, `feature`, `confusing` (works as designed, but people get lost), plus
  `from-companion`.
- A report number, never a person's name. The privacy scan that already guards pull requests
  (`improvements/privacy-scan.ts`) runs on the issue text: names, email addresses and text from
  the person's site or drafts are kept out.

**Duplicates.** Before writing, the companion searches the open issues with the `from-companion`
label. When one matches, the new report is added to it ("one more person hit this", with the new
evidence) instead of opening another one. More people on one issue is itself useful to the
developer.

**Review before anything is public.** An editor or admin sees the proposed issue under
Improvements → Reports and clicks **Open issue** (or edits it first, or declines with a note to the
reporter). A setting can make this automatic later, once the write-ups are trusted.

**Tracking.** Halley checks the issues it opened (the existing pull-request reconcile pass shows
how, five minutes apart): closed as completed → "fixed"; closed as not planned → "not planned",
with the closing comment's first paragraph as the reason. A comment on the issue that asks the
reporter something can be passed to them as a question in the report's conversation, which
already supports questions and answer links by email (phase 3).

## The step trail (phase 2)

Recorded only while the panel says it is following, and only in the person's own browser until
they agree to send. Then it goes to Halley's server with the report.

Recorded:

- Screens and routes opened (`/?view=…`, the draft id, the preview's page path).
- Buttons and menu items pressed, by their label (the text the help documents use).
- Messages, toasts and errors the app showed, and dialogs opened.
- Requests to Halley's server that failed: method, path, status, the server's plain error
  sentence. Not request or response bodies.
- Uncaught errors in the browser (message and the first lines of the stack).
- Inside a draft: the editor's existing diagnostics (**Diagnostics (for support)**) and the
  assistant's flight recorder, summarised, when the person agrees to add them.

Never recorded: what the person types, the content of their pages or drafts, other tabs, anything
outside Halley.

The panel shows the trail in plain words before it is sent ("You opened the Easter draft, pressed
**Replace image**, and saw 'The image could not be uploaded'"), so the person knows what goes with
their report.

## Examples

- "My publish didn't work." It reads the run: CI failed on a broken link. It names the page and
  link, offers to open the draft there, and offers **Try publishing again** once it is fixed.
- "I can't open my draft." It sees the draft is asleep and its workspace is starting slowly. It
  says how long that usually takes; if it fails, it offers **Try again**. If that fails too, it is
  a Halley problem, and it writes it up with the error.
- "Why can't I edit this?" The draft is a teammate's (read-only). It explains, and offers
  **Make a copy…**.
- An admin: "Reports aren't being worked on." It reads the overview and the logs, finds the
  model that cannot be used, and says where to choose another one.

## How it is built

- **Where the companion runs:** in the control plane, as a short conversation per report. It calls
  the chat model already configured for Halley (Admin → Models) through the existing model proxy.
  That model reads images, so it can look at screenshots. No developer container, no improved
  version, no second subscription. Its spend is counted like the chat's, per person, with a
  daily cap in Settings.
- **Its tools**, all calling Halley's API as the person:
  - Knowing: `halley_help` (the help documents; the control plane gets the generated documents
    too, today they are built only into the workspace runner).
  - Looking: `my_drafts`, `draft_status`, `publish_runs`, `budget`, `read_trail`; for admins
    also `health`, `config_problems`, `server_logs`.
  - Doing, each after the person's yes: `retry_draft`, `get_latest`, `retry_publish`,
    `retry_deploy`, `wake_draft`, `open_screen`, `hand_to_site_assistant`.
  - Reporting: `ask`, `request_screenshot`, `search_issues`, `draft_issue`.
- **What is reused from the improvements feature:** reports and their conversation, screenshots
  and uploads, answer links by email, the privacy scan, the activity log, spend tracking, the
  admin screens (Reports, Activity log, Spend), the switch and pause. Level `reports` is the
  starting point.
- **New:**
  - the panel and its conversation in the web app;
  - the companion's prompt and tools;
  - the issue template, the review step (**Open issue**) and issue tracking;
  - the step trail (phase 2);
  - settings: feedback repository, review on or off, daily cap.
- **GitHub access:** the GitHub credential Halley already has, with **Issues: read and write**
  on the feedback repository. For a repository the install's account does not own (for example
  `vrwarp/halley` from a church account), a classic token with `public_repo` can open issues in a
  public repository. That still needs to be tried for real, like the upstream pull request was.

## Phases

1. **Support and issues:**
   - the panel, goal-first guidance from the help documents;
   - the looking tools (drafts, publishes, budget; health, config problems and logs for admins);
   - the doing tools for the person's own buttons;
   - clarifying questions and screenshots, the write-up, review, **Open issue**, duplicates,
     tracking.

   Useful on its own and replaces the AI developer for this install.
2. **Walking along:** the step trail with the consent bar, and the editor diagnostics.
3. **Two-way:** questions from the issue passed to the reporter; reporters told when a fix ships
   (the next deployed version contains the closing commit).
4. **Maybe:** letting the companion read Halley's code to point at the likely place. Only if the
   issues turn out to need it.

## What happens to level `full`

It stays in the code, off by default, while phase 1 proves itself; nothing in this plan needs it.
After that, the choice is to keep it as an option for installs that want an AI developer, or to
remove it (a large deletion: the developer package, the canary launcher, draft moves, the routing
driver and their tests). A separate decision, later.

For this install, the step now is `HALLEY_IMPROVEMENTS=reports` without
`COMPOSE_PROFILES=improvements`: the developer and improved-version containers go away, reports
keep working.

## Open questions

1. Feedback repository: `vrwarp/halley` directly, or the church's fork? (Recommendation:
   `vrwarp/halley`, so the developer sees everything in one place, if the church token can open
   issues there.)
2. Review before an issue opens: yes at first? (Recommendation: yes.)
3. Who may use the panel: everyone signed in, or editors and admins only at first?
   (Recommendation: everyone. Helping contributors along is the point.)
4. Daily cap for the companion, and whether its cost counts against each person's own daily AI
   budget or a separate one. (Recommendation: a separate small cap, so asking for help never
   takes from someone's editing budget.)
5. Should conversations that ended in success leave anything for the maintainer, for example "help
   about X was unclear", and if so anonymously? (Recommendation: yes, anonymous, editors and admins
   only.)
