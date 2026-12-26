# Halley app help: how to maintain it

This folder holds the help documents for the Halley app. This file is the runbook for whoever
updates them, which is usually an AI coding agent. Follow the steps in order. Do not skip the
checks at the end of each task: they catch the most common mistakes.

## What these documents are

Each file `docs/help/<topic>.md` explains one part of the Halley app in plain English: what the
screens and buttons do, and why something is grayed out or cannot be edited.

They have two readers. Write for both at once.

1. **The Halley agent (a bot).** When a user asks about the app ("why can't I edit this button?",
   "what does Publish do?"), the agent calls its `halley_help` tool with a topic. It receives that
   one document plus its screenshots and answers from them. It cannot see the code. It knows
   nothing about the app except what the document says, so a wrong sentence here becomes a wrong
   answer to a user.
2. **People.** Site editors and admins can read the same files as documentation. Most are not
   technical (church staff and volunteers).

The files in this folder:

| File | What it is | Edit by hand? |
|---|---|---|
| `<topic>.md` | A help document | Yes |
| `images/*.jpg` | Screenshots used by the documents | No, retake them (Task C) |
| `README.md` | This runbook. Not a help document; the agent never sees it | Yes |

Three more files are produced from this folder and committed. Never edit them by hand:

- `packages/workspace-runner/src/help-docs.generated.ts`
- `packages/workspace-runner/src/help-images.generated.ts`
- `packages/shared/src/help-docs.generated.ts` (the same documents, text only, for Halley Help's
  own agent, which reads them to answer and to say when the app behaved as documented)

## Rules that always apply

1. **Only write what the code does today.** Open the source file and read it before you write a
   sentence about it. If you cannot find it in the code, do not write it. Never guess, and never
   describe what the app "probably" does.
2. **Bold means "these exact words are on screen".** Copy button text, labels, tooltips, and
   messages character for character from the source and put them in `**bold**`. Do not use bold
   for anything else. For emphasis or a lead-in phrase, use `*italics*`.
3. **No developer words in the body.** No file paths, component names, function names, or terms
   such as git, PR, rebase, CI, AST. Say it in everyday words ("Halley saves a restore point").
4. **Change only what you were asked to change.** Leave correct sentences alone. Do not rewrite a
   document for style.
5. **If the code is unclear or contradicts itself, stop and report it** instead of picking one
   reading. See "When to stop and ask" at the end.

## Task A: update a document after the app changed

Do one document at a time, from start to finish.

1. Find out which documents are out of date:

   ```bash
   pnpm help:stale
   ```

   It lists each document whose source files changed since the document was last reviewed. For
   each one it prints a `git diff ...` command and the document's screenshots.

   This list can miss things: it only knows the files named under each document's `sources`.
   So also read the change you were asked to cover (for example `git show HEAD`). If it alters
   anything a user can see or experience (wording, a limit, a number of days, when something
   happens) and no document is listed for it, search the documents for the words and numbers
   involved:

   ```bash
   grep -rn -i "word or number from the change" docs/help --include=*.md
   ```

   Treat each document that mentions it as stale, and add the changed file to that document's
   `sources`. If `pnpm help:stale` lists nothing and the search finds nothing, there is nothing
   to do.

2. Pick one listed document. Run the `git diff` command printed for it. Read the whole diff.

3. Open the document and read it fully.

4. For each change in the diff, decide which case it is:

   - **Wording on screen changed** (a label, tooltip, or message): find the old wording in the
     document and replace it with the new wording, copied exactly. Other documents may mention
     the same wording even though they are not listed as stale, so search all of them and fix
     every match:

     ```bash
     grep -rn "the old wording" docs/help --include=*.md
     ```
   - **Behavior changed** (what a click does, when something is grayed out, a limit, a step):
     find the sentences that describe it and correct them. Open the full source file, not just
     the diff, to be sure you understand the new behavior.
   - **Something was removed:** delete the sentences about it. Check the `## Common questions`
     section too.
   - **Something new was added that users can see:** add a short description in the section
     where it belongs, in the same style as the text around it.
   - **Nothing a user can see changed** (refactoring, tests, internal names): change nothing for
     it.

5. Look at the document's screenshots (the image files `pnpm help:stale` printed; open each
   one). If a screenshot shows wording or a screen that this change altered, retake that
   screenshot with Task C before continuing. Look at the whole picture: changed wording can also
   sit in the grayed-out background behind a window. If you cannot open images, say so in your report
   and name the screenshots that need a look.

6. In the frontmatter, set `reviewed` to the current commit ID, which this prints:

   ```bash
   git rev-parse --short HEAD
   ```

   Do this even when you changed nothing else in the document. Update `sources` if a file was
   renamed, moved, or deleted, or if you relied on a new file.

7. Check your work. All three commands must succeed:

   ```bash
   pnpm help:labels
   ```

   This checks every document, not only the one you edited. Every bold phrase must be found in
   the app's source. If one is listed, you mistyped it, or it
   is not real on-screen wording. Fix the document (see "Bold phrases with changing parts"
   below). Do not edit the checking script to make it pass.

   ```bash
   pnpm help:build
   ```

   ```bash
   pnpm --filter @halley/workspace-runner exec vitest run test/app-help-skill.test.ts
   ```

8. Run `pnpm help:stale` again. The document must no longer be listed. Repeat from step 2 for
   the next document, then commit the documents together with the generated files (and any
   retaken screenshots).

If nothing a user can see changed, the document text stays as it is. Step 6 still applies:
setting `reviewed` is what tells `pnpm help:stale` the document has been checked.

## Task B: add a document for a new part of the app

1. Check that no existing document already covers it. Prefer adding a section to an existing
   document. Create a new one only for a whole new area (a new screen or a new flow).
2. Copy the template below into `docs/help/<topic>.md`. The topic is lowercase words joined by
   dashes and must equal the file name. Name it after the part of the app, two or three words
   (existing ones: `publishing`, `pages`, `chat-and-editor`).
3. Read the source files for that area. List the ones you relied on under `sources`, and set
   `reviewed` to the output of `git rev-parse --short HEAD`.
4. Write the document following "How to write" below.
5. Run the three checks from Task A step 7.
6. Commit. No code change is needed: the agent finds the new topic from its `summary` line.

Template:

```markdown
---
topic: my-topic
title: Short title a person would recognize
summary: One sentence, under 200 characters, listing the questions this answers. The agent picks the topic from this line alone.
reviewed: 0000000
sources:
  - packages/web/src/components/Something.tsx
---

# Short title a person would recognize

![What the picture shows and where to look](images/my-topic-overview.jpg)

One or two sentences saying what this part of the app is for.

## First section

...

## Common questions

**A question in the user's own words?** A one- to three-sentence answer.

## Technical notes (only for users who ask)

- Optional. The only place developer terms are allowed.
```

## Task C: retake or add screenshots

The agent can see images, so each document has one or two screenshots. They are taken
automatically from the real app running with a sample website. No API keys are needed.

1. To add a shot, edit `scripts/capture-help-screenshots.ts`. Each shot is a few lines: click to
   reach the screen, then `await shot(page, 'file-name')`. Copy the pattern of the shots already
   there. The selectors used in `tests/e2e.test.ts` show how to reach most screens.
2. Build the app, then take the screenshots you need by name (the name is the file name
   without `.jpg`). This takes a few minutes:

   ```bash
   pnpm build
   ```

   ```bash
   pnpm help:screenshots new-page page-visibility
   ```

   Only the named files are written. With no names, every screenshot is retaken, and every
   file changes slightly even when its picture looks the same; do that only when the whole app's
   look changed. The script finds a browser by itself. If it says no browser could be started,
   set `HALLEY_E2E_CHROMIUM_PATH` to a Chromium or Chrome binary and run it again.
3. Open each new or changed image and look at it. Confirm it shows the screen you intended, with
   nothing half-loaded.
4. Reference a new image in its document as `![caption](images/file-name.jpg)`. The caption is
   required. It must say what the picture shows and where to look, because the agent reads it.
5. Run the three checks from Task A step 7, then commit the images, the documents, and the
   generated files together.

Limits: at most three screenshots per document (the agent is sent all of a topic's pictures every
time it loads the topic), and each under 150 KB. The build refuses images that are missing, too
large, or not used by any document. Retake screenshots after any change to how a pictured screen
looks.

## How to write

### Shape

- 600 to 1,600 words. A complete list of messages (such as every "cannot edit" reason) may run
  longer.
- Short `##` sections. Bullets and tables are fine.
- End the user-facing part with `## Common questions`: 5 to 10 questions a real user would type,
  each in bold, each with a one- to three-sentence answer.
- An optional last section, `## Technical notes (only for users who ask)`, may hold a few
  developer facts.

### Content

For each thing a user can see or do, say:

- what it is called on screen (in bold) and where it is ("top right", "under the three dots");
- what happens when they use it, and what they see next;
- when it is missing, grayed out, or refused, why, with the exact message shown, and what to do
  instead.

Say who it applies to when it is not everyone: admins only, the draft's owner only, phones only,
Browse & Ask only.

Example.

Bad (guessing, developer words, no on-screen names):

> The publish button triggers a CI pipeline that merges your PR. It may be disabled if there are
> conflicts.

Good:

> **Publish** is at the top right of the editor. It opens a window listing what changed. Nothing
> goes live until you click **Publish to live site** in that window. That button is grayed out
> while there are no changes to publish.

### Bold phrases with changing parts

`pnpm help:labels` looks for every bold phrase in the app's source. Some on-screen wording
contains a part that changes (a name, a number, or a page address). Write the changing part as `…`
and keep the fixed words exact:

| On screen | Write |
|---|---|
| Expiring soon · 4 days left | `**Expiring soon · … days left**` |
| A page already exists at /about. | `**A page already exists at …**` |
| Cannot move this paragraph up. | `**Cannot move this …**` |

If the app builds the wording from several separate pieces and the checker still cannot find it,
bold only the fixed piece, or give the full wording as an example in `*italics*`. Never invent a
label to make a sentence read better.

Phrases under `## Common questions` are not checked, so questions can be bold.

## Measuring how well the documents work

`docs/help/eval/questions.json` holds 20 questions a user might ask, each with the facts a
correct answer must contain. Two are traps about features that do not exist; the right answer
there is "I'm not sure", with no invented steps. The expected facts were checked against the
app's code, so do not copy them from the help documents.

To run it, give each question to a small, cheap model acting as Halley and grade the answers:

1. Start one fresh agent per question (so answers do not leak between questions). Give it
   `docs/help/eval/simulated-halley.md` as its instructions and the question, plus the
   question's `context` when it has one, as the user's message. The instructions stand in for
   Halley's real `halley_help` tool: the agent picks a topic and reads that one document.
2. For comparison, ask the same questions once with no documents at all.
3. Grade each answer against `expected`: *correct* (every expected fact, nothing false),
   *partial* (something missing or hedged), or *wrong* (false, or invents something on screen).
   Also check any extra claim in the answer against the code; a confident wrong claim usually
   means the document is wrong.

Result on 2026-12-08, smallest Claude model, one run per question:

| | Correct | Partial | Wrong or no answer |
|---|---|---|---|
| With the help documents | 18 | 2 | 0 |
| Without | 1 | 10 | 9 |

A second, harder run used `docs/help/eval/persona-questions.json`: 40 questions written by eight
simulated personas (a nervous new volunteer, a terse administrator, an older pastor who does not
know what things are called, a developer, a frustrated user, a non-native English speaker, a
phone-only user, and a power user guessing at features). These have no answer key. Instead a
stronger model, told not to read `docs/help`, checks every claim in each answer against the
source code.

| Persona run, 2026-12-08 | Correct or rightly declined | Partial | Wrong | Invented |
|---|---|---|---|---|
| 40 questions, first pass | 28 | 10 | 2 | 0 |
| The 12 imperfect ones, re-asked after improving the documents | 8 | 3 | 1 | 0 |

What the misses had in common, worth checking first on a rerun: a question that sits between two
topics (the agent reads one and stops), precise developer questions (the simulated Halley is
told to avoid technical terms), and details from the sample-site screenshots repeated as if they
were the user's.

A third, much larger run used `docs/help/eval/persona-pool.json`: 32 personas, each with 8
situations and 4 question styles (how do I, what happens if, why can't I, and "what does this
thing on my screen mean", often with a wrong guess built in). It ran as 32 rounds of 32 questions
(1,024 in all), with the documents corrected after every round from what the graders found.
`docs/help/eval/persona-round.workflow.js` is the script for one round and
`docs/help/eval/persona-rounds.json` holds every question and verdict.

| Rounds, 2026-12-08 and 09 | Questions | Correct or rightly declined | Partial | Wrong or wrongly declined | Invented |
|---|---|---|---|---|---|
| 1 to 12 (graders also marked answers down for not knowing the user's situation) | 384 | 230 (60%) | 90 | 63 | 1 |
| 13 to 32 (graders told the situation was hidden from the assistant) | 640 | 432 (68%) | 106 | 97 | 5 |

Read these numbers with care:

- The score did not climb from round to round (rounds 13 to 22: 68%; rounds 23 to 32: 67%). Each
  round asks about different situations, so a fix made after one round is rarely tested by the
  next. The run found and fixed about 35 real mistakes and about 100 gaps in the documents; it
  does not show that the next unseen question is more likely to be answered well.
- Of the 208 imperfect answers in rounds 13 to 32, graders put 99 down to something missing from
  the documents, 74 to the assistant misreading documents that were right, and 35 to a mistake in
  the documents.
- The graders are a model reading a large codebase quickly. A few verdicts each round were wrong
  in either direction, and twice two graders contradicted each other on the same fact.
- Do not copy a grader's "missing" note into a document without finding it in the code yourself.
  Several corrections made in a hurry during this run were themselves wrong and had to be undone.
- The most common misses that the documents cannot fix: the assistant is not told the user's role
  (contributor, editor, staff editor), so it tells contributors to click **Publish**; and users
  quote labels that do not exist, which the assistant sometimes explains instead of questioning.

Add a question whenever a real user question was answered badly, and rerun after large changes
to the documents.

## What the commands do

| Command | What it does |
|---|---|
| `pnpm help:stale` | Lists documents whose sources changed since the commit in their `reviewed` line, with a `git diff` command and the screenshots for each |
| `pnpm help:labels [topic]` | Lists bold phrases that are not in the app's source. Fails if there are any |
| `pnpm help:build` | Compiles the documents and images into the three generated files (an unchanged file shows no diff). Fails on a malformed document or image |
| `pnpm help:check` | Fails if the generated files are out of date. The workspace-runner tests run this |
| `pnpm help:screenshots [names]` | Retakes the named screenshots, or all of them with no names (run `pnpm build` first) |

## When to stop and ask

Stop and report to the person you are working for, without changing the document and without
committing anything for it, when:

- two places in the code disagree about wording or behavior (for example, a message names a
  button that is labeled differently on screen);
- what the screen says no longer matches what the app does (for example, the screen says 30 days
  but the code now uses 14);
- you cannot tell from the code what the user would see;
- a change would remove a whole section or a whole document;
- `pnpm help:labels` lists a phrase and you can find no on-screen wording to replace it with;
- the change you were asked for needs anything outside `docs/help/`,
  `scripts/capture-help-screenshots.ts`, and the three generated files.

In your report, quote the code you found and say what you are unsure about. Do not set
`reviewed` on a document where you stopped: it must stay listed by `pnpm help:stale` until the
question is settled.
