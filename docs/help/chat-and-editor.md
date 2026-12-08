---
topic: chat-and-editor
title: The editor screen and chatting with Halley
summary: Editor layout and top-bar buttons, attaching files and Google links, queueing or stopping Halley, undo, Browse & Ask vs editing, renaming, loading and budget messages.
sources:
  - packages/web/src/pages/EditorPage.tsx
  - packages/web/src/components/DesktopComposer.tsx
  - packages/web/src/components/MobileChatCard.tsx
  - packages/web/src/components/GoogleResourceChips.tsx
  - packages/web/src/components/QueuedMessagesShelf.tsx
  - packages/web/src/components/WorkingStatusBar.tsx
  - packages/web/src/components/PromoteToEditModal.tsx
  - packages/web/src/components/EditProposalCard.tsx
  - packages/web/src/components/EditorStatusOverlays.tsx
  - packages/web/src/components/WorkspaceLoadingScreen.tsx
  - packages/web/src/hooks/useComposer.ts
  - packages/workspace-runner/src/routes/uploads.ts
---

# The editor screen and chatting with Halley

## Layout

On a computer the screen has three parts: a **top bar**, the **chat** on the left, and the **preview** of your draft website on the right, with its own small bar above it. On a phone the preview fills the screen and the chat opens from a floating round button (see "On a phone").

Nothing you do here changes the live website until the draft is published.

## Top bar (computer)

Left side:

- Back arrow, tooltip **Back to edits**: returns to your list of edits.
- The **title** of this edit. Click it to rename (see "Renaming").
- A badge when the draft is not fully editable: **Browse & Ask · Read-only**, **Read-only (owner's name)**, **Published archive**, or **Merged (deploy pending)**.

Right side, in a draft you can edit:

- **Get latest** (tooltip **Bring in the latest live website updates**): pulls in changes other people have published since you started. Disabled while Halley is working.
- **Undo** (tooltip **Undo last change**) and the clock icon, **Version history** (see "Undoing changes").
- **…** (**More draft actions**): **Make a copy…** (**Start a new draft from this one**) and **Diagnostics (for support)**.
- **Review notes**, only when the draft has review comments.
- **Publish** (or **Send for review** / **Resubmit for review** for people whose changes need approval). A number after it, such as **Publish · 3**, is the number of changes waiting in the draft.

Other situations:

- Browse & Ask chat: **Start editing**.
- Published edit: **What changed**, **Continue editing**, **Undo publication**, and for people allowed to steer that edit, **Schedule follow-up**.
- Someone else's draft: **Duplicate into my edit**, and **Take over** if you are allowed.

## Bar above the preview (computer)

Left to right: **Page** (create a new page), an eye icon (page visibility), the page name (click to switch pages), a pencil (**Rename URL**), **Reload preview**; then the **Browse** / **Edit** switch and **Desktop view**, **Tablet view**, **Mobile view**. **Browse** lets you click links in the preview like a visitor; **Edit** lets you click text in the preview to change it directly (the preview gets an amber outline). Keyboard: **E** switches to Edit, **Esc** back to Browse. The eye, pencil and Browse/Edit switch are hidden in drafts you cannot edit.

## Writing a message

Type in the box at the bottom of the chat and press **Enter** or **Send**. **Shift+Enter** starts a new line. **Send** is grey until there is something to send (tooltip **Type a message to send**).

Halley is told which page you are viewing, so "this page" works. Text you clicked in the preview can be attached as numbered selections above the box (**1 selection attached**, **Clear all**), with shortcuts **Rewrite clearer**, **Explain this** and **Remove this**.

Under the box, **Wording: Everyday** switches between **Everyday** (**Plain language, no code jargon**) and **Developer** (**Include file paths, code, & CSS details**).

## Attaching things: the Add button

**Add** (bottom left of the message box) opens a menu:

- **Photo or PDF**: choose images, PDFs or Word .docx files. You can also drag files onto the chat. Several can be attached at once; each shows as a thumbnail or file name with an X to remove it, and **Clear all** appears when there is more than one. The button reads **Uploading…** meanwhile.
  - Other file types are skipped. Older Word and similar formats (.doc, .odt, .rtf, .pages) cannot be read: save as .docx or PDF first.
  - The size limit is 25 MB per file unless your administrator changed it.
  - Photos are turned upright and their hidden location data is removed. Halley sees images directly, sees the first pages of a PDF and can open more, and reads a Word file's text.
  - If you send an attachment with no text, Halley receives **Please use the attached photo.**
- **Screenshot preview** (**Capture & mark up the page**): computer only, in browsers that support capturing a tab. The first time, a box titled **Take a preview screenshot** explains **Chrome will ask once to share this tab so Halley can capture your preview. You can stop anytime.** Choose **Continue** (or **Not now**). If you pick the wrong tab you see **Please select this Halley tab so we can capture the preview.** The preview then freezes and a small toolbar appears: **Draw arrow**, **Draw circle**, **Undo last stroke (Ctrl/Cmd+Z)**, **Clear**, **Cancel** (Esc) and **Attach** (Enter). **Attach** adds the marked-up picture to your message. While site checks have paused the preview, the menu item reads **Resume preview to capture** and is disabled.
- **Google link** (**Docs, Sheets, Slides, or Drive**): see next section.
- **Earlier edit** (**A published edit, for context**): opens **Attach an earlier edit**. Search published edits (**Search by title, person, date, page or what was asked**), click one to see **What was asked** and **What Halley did**, then **Attach**. Halley receives that request and summary as background; nothing is undone or copied.

## Google links

Paste a Google Docs, Sheets, Slides, Forms or single Drive file link into the message box, or use **Add → Google link** and **Attach**. The link becomes a chip and Halley checks whether website visitors could open it.

- Folders are refused: **Google Drive folders aren't supported — please paste a link to a single file instead.** Other links typed into the Google box get **Please paste a Google Docs, Sheets, Slides, Forms, or Drive file link.**
- Click a chip to see its status: **Public**, **Private**, **Closed** (a form no longer accepting answers), **Not found** or **Unverified**.
- **Public** files show **How should Halley use this?** with up to three choices:
  - Embed, shown as **Embed doc**, **Embed live** (sheet), **Embed slides**, **Embed form** or **Embed viewer**: the Google file appears inside your page and stays up to date with Google.
  - Import, shown as **Import text**, **Import table**, **Add to site** (a Drive image) or **Host file**: the content is copied into your website.
  - **Link button**: a button that opens the file in Google.
  - There may also be **Ready-to-use Embed Code** with **Copy code**.
- **Private** files (chip says **Fix sharing to use**) show **How to make it visible on your website:** with steps, **Open in Google**, and **Re-check access** to press after you change sharing in Google. Or choose **Keep private and add a sign-in link button instead**.
- **Re-check access** also appears for Not found, Closed and Unverified links.
- Shortcuts under public chips: **Embed on page**, **Import content**, **Add link button**.

## While Halley is working

- An amber bar in the chat shows what Halley is doing (**Sending…**, **Thinking…**, or the current action), a count such as **3 steps**, and a **Stop** button. **Stop** halts the current request.
- You can keep typing. With text entered, **Send** is replaced by two buttons: **Steer** (tooltip **Redirect Halley right now**) and **Queue** (tooltip **Run this after Halley finishes**). Pressing Enter queues (**Enter to queue**).
- Waiting messages sit on a shelf just above the message box, labelled **Next** or **Steer**. **+2** expands the list (**Queued (3)**, **Collapse**). The X (**Remove queued message**) cancels one before it runs.
- If a request fails you see **Couldn't complete request:** with the reason and a **Continue** button to pick up where it stopped.

## Undoing changes

Halley saves a restore point after each change (Halley's edits, your own text edits, page actions).

- **Undo** takes back the most recent change. It is greyed out when there are no restore points. **Nothing left to undo.** means you are back to where the draft began.
- **Version history** lists restore points with their time. Click **Restore** beside an earlier one to return the draft to that moment. **No earlier versions yet.** means nothing has changed. Restoring is itself recorded, so it can be undone.
- To reverse something already published, open that published edit and use **Undo publication**.

## Schedule follow-up

On a published edit (computer), **Schedule follow-up** opens **Schedule a follow-up**: pick **When** and write **What Halley should do** (pre-filled with **Take down the temporary notice or banner this change added.**), then **Schedule**. **At this time Halley prepares a draft from the live site and emails you. Nothing goes live until someone publishes it.** Scheduled items list below with **Cancel**, and later **Open draft**. The button then reads **Follow-up ·** and the date.

## Browse & Ask versus editing

A **Browse & Ask** chat is read-only: Halley can look at the site, answer questions, compare documents and plan, but cannot change anything.

- Click **Start editing** (top bar) to turn the chat into a draft. The dialog **Start a website edit** says **Give this edit a name. Nothing goes live until you publish.** and **Moves this chat into Active Drafts with your full conversation preserved.** Enter an **Edit title** and click **Start editing**.
- When you ask for a change, Halley posts a card **Ready to make this edit** marked **Proposed plan**, with a summary and the pages affected. **Start editing & apply** opens the same dialog with a suggested title; confirming starts the draft and Halley carries out the plan immediately. The card then reads **Completed** and **Edit started — full conversation carried over**.
- **Start editing** is disabled while Halley is answering (**Wait for Halley to finish**). Only the person who owns the chat can start the edit.
- Clicking **Edit**, **Page**, the eye or the pencil in Browse & Ask asks you to start an edit first.
- If the live site changes meanwhile, a strip says **Live site was updated** with **Refresh preview**.

## Renaming

Click the title in the top bar (tooltip **Rename thread**), type, and press Enter or click away to save; Esc cancels. Up to 200 characters. Halley may also give a new chat a descriptive title itself. The title is plain text and cannot be changed in drafts you cannot chat in. If saving fails, the old title returns with **Couldn't rename this thread:** and the reason.

## On a phone

- The top bar has a grid icon (**All edits**), the page path (tap for **Switch Page**), **Browse** / **Edit**, the main action (**Publish**, **Submit**, **Start editing**…) and **…** for everything else: **Thread title**, **Undo last change**, **Version history**, **Get latest from live site**, **New page…**, **Make a copy…**, **Editor wording**, **Reload preview**, **Diagnostics (for support)**.
- Tap the floating round button to open the chat card; **Show history** opens the full **Conversation History**.
- While Halley works the button is **Queue**; there is no **Steer**. **Stop** is on the status bar.
- **Add** offers **Photo or PDF**, **Google link** and **Earlier edit**. There is no **Screenshot preview** and no **Schedule follow-up**.

## Loading, connection and error messages

- **Loading workspace…**, then **Opening your draft…** or **Waking up your draft…** (a draft that had gone to sleep), with **Usually takes a few seconds.** and steps **Loading your draft** and **Starting your preview**.
- **Preview paused** with **Your draft is saved and your live website is unaffected.**: the draft's workspace could not start. Try **Reload preview**, or **Back to drafts**; **Technical details** has information for support.
- Over the preview, **Running pre-publish checks…** (**Live preview is briefly paused so the production build gets full memory. It will return automatically.**) is normal.
- Bottom-left pill **Reconnecting…** with **Retry**, or **Editor offline**: **Your work is saved. Only your connection to the editor paused — your live site is unaffected.**
- A red banner at the top carries any other error; dismiss it with the X.
- **This draft isn't available**: it was removed, or it is someone's unpublished draft you cannot see.
- **Couldn't load this workspace**: retry, or **Back to dashboard**.

## Daily AI budget

Each person has a daily allowance for Halley's work. From 75% used, a line above the message box reads **Daily AI budget 80% used ($8.00 / $10.00)** (your own figures). At the limit the message box is replaced by **Daily AI budget reached** / **Ask an admin to grant extra allowance to keep sending requests.** The allowance starts again the next day.

## Common questions

**Can I send another message while Halley is busy?**
Yes. **Queue** runs it after the current task; **Steer** redirects Halley now.

**How do I stop Halley?**
Click **Stop** on the amber status bar. If it had already changed something you don't want, use **Undo**.

**Why can't I type a message?**
Either your daily AI budget is used up, or the draft is read-only for you (someone else's draft, a published edit, or one submitted for review).

**Why can't Halley change anything in this chat?**
It is a **Browse & Ask** chat. Click **Start editing**, or **Start editing & apply** on Halley's plan.

**My Google Doc shows "Fix sharing to use".**
Visitors can't open it. Follow the steps on the chip, change sharing in Google, then **Re-check access**, or use the sign-in link button option.

**I don't have "Screenshot preview".**
It needs a computer and a browser that can capture a tab (such as Chrome). Attach an ordinary screenshot with **Photo or PDF** instead.

**Does "Earlier edit" bring back an old version?**
No. It only gives Halley the earlier request and summary as context. Use **Undo**, **Version history** or **Undo publication** to go back.

**It says "Reconnecting…". Have I lost work?**
No. Your draft is saved; only the connection paused. Wait, or click **Retry**.

## Technical notes (only for users who ask)

- The budget is tracked in US dollars of AI usage per person per calendar day in UTC.
- Each restore point is a commit on the draft's branch; **Undo** and **Restore** add a new commit rather than erasing history.
- Uploaded HEIC, AVIF and TIFF photos are converted to WebP.
