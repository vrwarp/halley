---
topic: chat-and-editor
title: The editor screen and chatting with Halley
summary: Editor layout, top-bar buttons, attachments and Google links, queueing or stopping Halley, undo, Browse & Ask, renaming, loading and budget messages.
reviewed: 4f277dc
sources:
  - packages/web/src/pages/AdminPage.tsx
  - packages/web/src/pages/EditorPage.tsx
  - packages/web/src/components/PreviewToolbar.tsx
  - packages/web/src/components/PreviewErrorCover.tsx
  - packages/web/src/hooks/usePreviewBridge.ts
  - packages/astro-dev-edit/src/hot-client.ts
  - packages/web/src/components/DebugTraceDrawer.tsx
  - packages/web/src/components/DesktopComposer.tsx
  - packages/web/src/components/CapturePrimerModal.tsx
  - packages/web/src/components/MobileChatCard.tsx
  - packages/web/src/components/GoogleResourceChips.tsx
  - packages/web/src/components/QueuedMessagesShelf.tsx
  - packages/web/src/components/WorkingStatusBar.tsx
  - packages/web/src/components/PromoteToEditModal.tsx
  - packages/web/src/components/EditProposalCard.tsx
  - packages/web/src/components/EditorStatusOverlays.tsx
  - packages/web/src/components/WorkspaceLoadingScreen.tsx
  - packages/web/src/components/OpenHelpCard.tsx
  - packages/web/src/components/TranscriptBlocks.tsx
  - packages/workspace-runner/src/user-frustrated-skill.ts
  - packages/web/src/hooks/useComposer.ts
  - packages/workspace-runner/src/routes/uploads.ts
  - packages/web/src/lib/copy.ts
  - packages/shared/src/google-url.ts
---

# The editor screen and chatting with Halley

![The editor on a computer before the first message: chat on the left with the two ways to change a page, live preview on the right with Edit this page above it, draft buttons along the top](images/editor-overview.jpg)

![The "More draft actions" menu (the three dots beside Publish) open](images/draft-actions-menu.jpg)

## Layout

On a computer the screen has a **top bar**, the **chat** on the left, and the **preview** of your draft website on the right with its own small bar. On a phone the preview fills the screen and the chat is a card floating over it, open when you enter the draft (see "On a phone"). Nothing here changes the live website until the draft is published.

## Top bar (computer)

Left side:

- Back arrow (**Back to edits**): returns to your list of edits.
- The **title** of this edit; click it to rename.
- A badge when the draft is not fully editable: **Read-only** (a Browse & Ask chat), **Read-only (owner's name)** (someone else's draft) or **Published archive**. A published edit whose live website is still being updated says **Updating live site…** instead: as a badge on its **What changed** screen, and as a button at the right of the top bar after **Browse this version**. Your own proposal has no badge beside its title while it waits for review; **Submitted for review** is shown instead.

Right side, in a draft you can edit:

- **Get latest** (tooltip **Bring in the latest live website updates**): brings in what others have published since you started. Disabled while Halley is working. In a window narrower than about 770 pixels it is the first item in the **…** menu.
- **Undo last change** (shortened to **Undo** in a narrower window) and the clock icon **Version history** (see "Undoing changes").
- **…** (**More draft actions**): **Make a copy…** (**Start a new draft from this one**), and **Help** (**With Halley itself, not the website**), which opens Halley Help (the topic `halley-help` covers it). Contributors do not get **Make a copy…** in this menu on a computer; they copy from the draft's card on the dashboard.
- **Review notes**, only when the draft has review comments.
- **Publish**, or **Review & send…** for people whose changes need approval. A number, as in **Publish · 3**, counts the changes waiting in the draft.

Otherwise: a Browse & Ask chat shows **Start editing**; a published edit shows **What changed**, **Continue editing**, **Undo publication** and sometimes **Schedule follow-up**; someone else's draft shows **Duplicate into my edit** and, if you are allowed, **Take over**; an editor looking at a contributor's proposal has **What changed** (back to the comparison), **Request changes** and **Review & publish**.

The bar above the preview holds **Page** (new page; a plus sign alone in a narrow window), page visibility, the page switcher, **Rename URL**, **Reload preview**, the **Edit this page** button (it reads **Done editing** while Edit is on; the `editing-in-preview` topic covers it) and, at the far right, the **Desktop view** / **Tablet view** / **Mobile view** buttons. In a window narrower than about 820 pixels those three are left out, because the preview is already about as narrow as a phone; it then fills its space, and a width chosen earlier comes back when the window is wider again.

Before the first message in a draft you can edit, the chat shows **Two ways to change this page**: **Ask Halley** (**Describe the change in the box below.**) and the button **Edit it yourself** (**Click any text or picture on the page and change it.**), which turns Edit on in the preview. Under them are a few ready-made requests such as **Add a new page**. All of this makes way for the conversation once a message is sent. A Browse & Ask chat shows one line instead: *Ask Halley about this site. To change something, press Start editing.*

The preview follows the draft by itself: when Halley (or anything else) changes the page you are looking at, the change appears within a second or two, without clicking **Reload preview**. It waits while you are typing in the page, and a change to a different page does not disturb the one on screen.

## Writing a message

Type in the box at the bottom of the chat and press **Enter** or **Send**; Shift+Enter starts a new line. On a phone Enter only starts a new line, so tap **Send** (or **Queue** while Halley is working). **Send** is grey until there is something to send. Whenever the button reads **Send**, grey or not, Halley is idle; while Halley works it is replaced by **Redirect** and **Send next** on a computer, or by **Queue** on a phone. Halley is told which page you are viewing, so "this page" works.

Text you picked in the preview appears above the box as numbered selections (*2 selections attached*; each has its own ×, and **Clear all** appears from two) with shortcuts **Rewrite clearer**, **Explain this** and **Remove this**.

Under the box (on a phone: **…** at the top right, then **Editor wording**), **Wording:** Everyday switches Halley's replies between **Everyday** (**Plain language, no code jargon**) and **Developer** (**Include file paths, code, & CSS details**). These are the only two choices (there is no "Friendly", "Formal", "Brief", "Plain" or other option; neither is a cheaper mode, and the daily limit is the same for both), and the setting is your own: a colleague cannot change it for you. It is saved with your account and does not reset by itself. **Everyday** already keeps Halley's replies to you short (a few sentences) and free of technical terms; **Developer** adds technical detail such as file names and code. Neither is a "brief" or "long" switch, and neither changes what Halley costs against your budget. The setting is about how Halley talks to you. It does not set the tone of the text Halley writes for your website; ask for that in your message. On a computer, this menu also includes **Diagnostics (for support)**. It opens **Agent Debug Trace**, the full record of the chat for whoever supports Halley. **.zip** there downloads that record together with the pictures Halley was shown (your attachments and its own screenshots), so check you are happy to share those before sending the file to someone.

## Attaching things: the Add button

**Add**, bottom left of the message box, opens a menu. On a phone it shows as a plus sign, and it is the only plus on the screen: it attaches things to your message, and is neither "add block" (that is **Add block below** in the preview's **⋯** menu) nor "new page" (that is **New page…** in the **…** menu at the top right).

**Photo or file**: images, PDFs, Word .docx files and font files (.woff2, .woff, .ttf, .otf). You can also drag files onto the chat.

- Each attachment shows as a thumbnail or file name with an X to remove it. The button reads **Uploading…** meanwhile.
- Other file types are left out, and a red note names them: **This file type can't be attached**. Older formats such as .doc, .odt, .rtf and .pages cannot be read; save them as .docx or PDF.
- The limit is 25 MB per file unless your administrator changed it. This is for files attached to a chat message. A photo swapped straight into the page with **Replace** in the preview has its own fixed 20 MB limit and is resized on upload; the `editing-in-preview` topic covers that.
- An attached photo or file is for Halley to look at. It is added to the website only if you ask Halley to put it on a page; otherwise nothing is added to the site.
- An attached file that was not put on a page is deleted from Halley after 14 days (unless your administrator changed the number). Until then it stays with that chat, and anyone who can open the chat can see it. A file put on a page is kept as part of the site.
- While a file is uploading or a screenshot is being taken, **Add** is greyed out for a moment. That is the only time it is greyed out; it has nothing to do with which page you are on. **Add** attaches things to your message; it does not add headings or blocks to the page.
- Photos are turned upright and hidden location data is removed. Halley sees images, sees the first 3 pages of a PDF (and can open more if you ask), and reads Word text. In a sent message an attachment shows as a small tag with the file's name; the tag records that the file was attached, and cannot be removed after sending. There is no limit on how many files one message can carry: Halley receives every one of them, not just the first.

**Screenshot preview** (**Capture & mark up the page**): computer only, in browsers that can capture a tab. Its icon is a camera; the same camera on a dashed tile beside an attached screenshot takes another one. There is no other camera or screenshot button in the editor.

- Unless you are already sharing the tab, Halley's own window **Take a preview screenshot** opens in the middle of the screen and explains **Next, Chrome will ask to share this tab so Halley can capture your preview. You can stop sharing anytime.** Choose **Continue** or **Not now**; after **Continue**, Halley's window closes and the browser shows its own window asking to share the tab. Picking another tab brings Halley's window back with **Please select this Halley tab so we can capture the preview.** While sharing stays on, further screenshots are taken straight away; after you stop sharing, reload the page or open another draft, both windows appear again.
- The preview freezes and a large white toolbar appears at the bottom middle of the picture. It fades while you draw. Draw by pressing and dragging across the picture; a single click draws nothing. The arrow is selected to begin with. The toolbar has: **Draw arrow**, **Draw circle**, **Draw box**, **Undo** (Ctrl/Cmd+Z), **Clear**, **Cancel** (Esc) and **Attach** (Enter), which adds the marked-up picture to your message.
- While site checks have paused the preview, the item reads **Resume preview to capture** and is disabled.

**Google link** (**Docs, Sheets, Slides, or Drive**): see below.

**Earlier edit** (**A published edit, for context**): opens **Attach an earlier edit**. Search, click an edit to see **What was asked** and **What Halley did**, then **Attach**. Halley receives that as background only; nothing is undone or copied.

## Google links

Paste a Google Docs, Sheets, Slides, Forms or single Drive file link into the message box, or use **Add**, then **Google link**. A pasted link becomes a chip wherever you can chat, including **Browse & Ask**. A link you type letter by letter stays plain text; use **Add**, then **Google link** for that. Halley checks whether website visitors could open it. The check opens the link the way a stranger who is not signed in to Google would. **Private** therefore means such a visitor was turned away. For a Doc, Sheet, Slides or Drive file: in Google, sharing must be set to *Anyone with the link* as a *Viewer*. A Google Form is different: use the link people fill it in with (not the link you edit it with), and in the form's Settings, under Responses, turn off the restriction to your organisation and the one-response limit. The chip's panel lists the right steps for the file in question, and you press **Re-check access** yourself afterwards; Halley cannot re-check for you. Sharing the file with teammates one by one does not help and is not needed.

- Halley never signs in to your Google account. It checks a pasted link the way a stranger without an account would, so it can see that one file only if it is shared publicly, and never anything else in your Drive.
- Folders are refused: **Google Drive folders aren't supported**, with **Paste a link to a single file instead.** A link typed into **Attach a Google link** gets the message beside the field; a pasted one gets a notice above the message box.
- A chip is only attached to the message you are writing; nothing is added to the page until you send the message. Each public chip already has a suggested use selected (for a form, **Embed form**), and Halley acts on that when you send unless you pick another.
- Click a chip for its status: **Public**, **Private**, **Closed** (a closed form), **Not found** or **Unverified**.
- Public files show **How should Halley use this?** with up to three choices:
  - Embed (**Embed doc**, **Embed live** for a sheet, **Embed slides**, **Embed form**, **Embed viewer**): the Google file is shown inside your page.
  - Import (**Import text** for a doc or for slides, which brings in the words only and not the layout; **Import table**, **Add to site** for a Drive image, **Host file**): the content is copied into your website.
  - **Link button**: a button that opens the file in Google.
- **Embed code** with **Copy code** may also be offered.
- Private files (chip reads **Fix sharing to use**) show **How to make it visible on your website:** with steps, **Open in Google**, and **Re-check access** to press after changing sharing in Google. Or pick **Keep private and add a sign-in link button instead**. Halley will not embed a file visitors cannot open, so a private file never ends up as a blank box on the page; the most it becomes is a button that asks the visitor to sign in to Google.
- **Re-check access** also appears for Not found, Closed and Unverified links.

## While Halley is working

- An amber bar shows what Halley is doing (**Sending…**, **Thinking…** or the current action), a count such as **3 steps**, and **Stop**, which halts the current request. On a phone **Stop** is on the same amber bar, apart from **Queue**. On a computer the bar, and **Stop** with it, is hidden for the moments when Halley is only writing its reply and not changing anything; it returns when Halley starts the next step. Stopping keeps whatever Halley had already changed (saved as a restore point named *Partial edit (stopped)*); use **Undo** if you do not want it.
- Editing directly in the preview is paused only for the moments when Halley is actually changing the site's files, not for the whole time it is replying. A click during such a moment shows **Halley is updating files — you can still ask about this**; a text edit you had open at that moment is dropped (**Halley is editing this page…**) and has to be typed again. A direct edit made at any other time is saved normally. Nothing locks it, though: a later request to Halley that covers the same part of the page can change it again. If you want your own wording kept, say so in the request ("leave the heading as it is"), and use **Undo** or **Version history** if it was changed.
- **Publish** does not depend on the editor's connection: with **Reconnecting…** or **Editor offline** showing, it still opens **Review & Publish Changes** and publishes what is saved in the draft. Nothing is held back to be sent later. Text still in the message box, or a text edit still open in the preview, is not in the draft yet.
- You can keep typing in the chat: the message box stays usable and reads **Type a correction or your next request…**. **Send** becomes two buttons: **Redirect** (**Redirect Halley right now**) and **Send next** (**Run this after Halley finishes**). Both are grey until you type something (**Type a message to send next**). Enter queues. The message box empties as soon as a message is sent or queued; that is normal, and the message is then on the shelf described next or already with Halley. If sending fails you are told (**Couldn't send to Halley:** and the reason) and your text is kept in the box.
- Waiting messages sit on a shelf above the message box, labelled **Next** or **Redirect**. Collapsed, it shows only the first waiting message and a count of the rest such as **+2**; clicking that expands it (**Up next (3)**, **Collapse**) with every message listed in order. Each queued message runs as its own request, one after another. The X (**Remove queued message**) cancels one before it runs.
- Closing the browser tab, or losing your connection, does not stop Halley: it carries on and finishes the request, and the result is in the draft when you open it again. Only **Stop** halts it.
- Ticks beside the steps in Halley's reply mean that step is done in the draft. They never mean the change is live; that takes a publish.
- If a request fails: **Couldn't complete request:** with the reason and a **Continue** button.
- If the reason is **The AI service didn't accept Halley's key, so the assistant can't answer.**, **Continue** and trying again don't help: an admin has to put in a working key on Halley's server. The draft and the message are kept, and **Continue** works again after that.

## Notices about other people's work

These appear at the top of the chat while you edit. None of them means your work was lost or changed.

- **Heads up: … also edited a file you're changing** (or **… also has an unpublished draft**), naming a colleague and their draft: someone else has an unpublished draft touching the same page. It is only a warning; whoever publishes second will be asked to combine. It can also be your own second draft, for example one you started on your phone.
- **The live site has … newer update**: someone published since you started. **Get latest** brings it into your draft.
- **An update from the live site overlaps your edits on … page**, with **Combine now**: the published update touches something you also changed. **Combine now** merges them in your draft; if Halley cannot decide, you get the **Your choice needed** cards described in the `publishing` topic.

## Undoing changes

Halley saves one restore point each time it finishes a request you sent in the chat (one for the whole request, however many things it changed), and one for each change you make yourself in the preview. **Undo** and **Restore** are free: they do not use any of your daily AI allowance. Asking Halley in the chat to put something back does.

- **Undo last change** (shortened to **Undo** in a narrower window) takes back the most recent one. It is greyed out when there are no restore points; **Nothing to undo.** means the draft is back where it began. If it does not bring back what you want, open **Version history** beside it (a change you made yourself in the preview is listed as *Direct edit to the Homepage*, with the page's own name) and pick the moment to return to.
- **Version history** lists restore points, each with a short description and the time it was saved. It does not show what the pages looked like at that point. **Restore** returns the whole draft to that moment straight away, without asking first; everything changed after it is taken out of the draft. Nothing is lost for good: the restore is itself added to the list, the later versions stay in it, and you can restore one of them again. To only look at earlier wording, ask Halley what a page said before instead of restoring. The newest entry, at the top, has no **Restore** button because the draft is already at that point; only older entries have one, so a list with a single entry has none. Entries named *Auto-save before …* are restore points Halley made by itself just before an undo, a restore or a similar step, to keep work that was not yet saved; there is no separate "saved by hand" kind, and any entry in the list is safe to restore. **No earlier versions yet.** means nothing has changed. So in a draft that is not published yet, earlier wording is still kept: every restore point stays in **Version history**.
- On a phone, **Undo last change** and **Version history** are in the **…** menu at the top right, not in the top bar.
- To reverse something already published, open that edit and use **Undo publication**.

## Schedule follow-up

Shown on published edits (computer only) to people allowed to steer that edit. In **Schedule a follow-up**, set **When** and **What Halley should do** (pre-filled **Take down the temporary notice or banner this change added.**) and click **Schedule**. **At this time Halley prepares a draft from the live site and emails you. Nothing goes live until someone publishes it.** Scheduled items can be cancelled with **Cancel** up to the moment they run; cancelling touches neither the published page nor any draft. Finished ones offer **Open draft**, and that draft can simply be discarded if it is not wanted.

## Browse & Ask versus editing

A **Browse & Ask** chat is read-only: Halley can inspect the site, answer questions and plan, but cannot change anything.

- **Start editing** turns the chat into a draft. The dialog **Start a website edit** says **Give this edit a name. Nothing goes live until you publish.** and **Moves this chat into Active Drafts with your full conversation preserved.** (a contributor reads **Give this proposal a name. Nothing goes live until an editor reviews and publishes it.** and **Moves this chat into Your Proposals with your full conversation preserved.**). Fill in **Edit title** and confirm. The preview stays in Browse afterwards; click **Edit this page** above the preview (or press E) to change things by hand.
- When you ask for a change, Halley posts a card headed **Edit plan**. **Start editing & apply** opens a dialog titled **Name this edit** with a suggested title; confirming starts the draft and Halley carries out the plan. The card then reads **Edit started — full conversation carried over**.
- **Start editing** is disabled while Halley is answering (**Wait for Halley to finish**). Only the chat's owner can start the edit.
- **Edit this page**, **Page**, visibility and **Rename URL** ask you to start an edit first.
- If the live site changes meanwhile: **Live site was updated**, with **Refresh preview**.

## Renaming

A draft has one name. The title in the top bar, the name on its dashboard card and the chat's name (**Draft title** on a phone) are all the same name, so renaming it in one place renames it everywhere. It is only a label: the app has no version numbers, so something like "v2" in a name was typed by a person. Click the title (tooltip **Rename draft**), type, and press Enter or click away; Esc cancels. Up to 200 characters. Halley may also give a chat a descriptive title itself. In drafts you cannot chat in, the title is not clickable. A failed save restores the old title and shows **Couldn't rename this draft:** with the reason.

## On a phone

The phone layout is used on narrow screens. Most tablets, and a phone turned sideways, are wide enough to get the computer layout described above.

- Top bar: grid icon (**All edits**), the page path (tap for **Switch Page**), **Browse** / **Edit**, the main action, and **…**, which opens **Draft menu** with the rest: **Draft title**, **Undo last change**, **Version history**, **Get latest from live site**, **New page…**, **Make a copy…**, **Editor wording**, **Reload preview**, **Diagnostics (for support)**, and **Help** (Halley Help). On someone else's draft, staff editors and admins also get **Take over draft** there, and an editor looking at a contributor's proposal gets **What changed**.
- The chat card is open when you enter a draft you can chat in. Tap the X at its top right, or anywhere on the preview, to close it and see the whole page; the round button opens it again. In a draft you cannot chat in, the card starts closed. **Show history** opens **Conversation History**.
- While Halley works you get **Queue** and **Stop** but no **Redirect**.
- **Add** has **Photo or file**, **Google link** and **Earlier edit**; no **Screenshot preview**.

## Loading, connection and errors

- **Opening your draft…** or **Waking up your draft…** with **Usually takes a few seconds.**
- **Preview paused** with **Your draft is saved and your live website is unaffected.**: the draft could not start. Try **Reload preview** or **Back to drafts**; **Get help** opens Halley Help about it; **Technical details** is for support.
- Opening or waking a draft normally takes seconds. If it is still loading after a minute or two, something is wrong: reload the browser page, or go back to the dashboard and open the draft again. Nothing in the draft is lost by doing that.
- **Checking your pages…** over the preview is normal: **Your preview is paused for a moment while Halley checks your pages. It will come right back.**
- **Loading the page…** over the preview: the preview was restarting, for example to add the latest changes from the live website. The page appears by itself in a moment.
- **This page can’t be shown yet** over the preview: the page has an error while Halley is working. (**Halley is working at the moment. If the page is only half-finished, it will come back here by itself.**) Wait until Halley has finished.
- **This page has an error right now** over the preview: the page cannot be shown because something in it is broken, and Halley is not working at the moment. In a draft it also says **Your live website is not affected.** Click **Ask Halley to fix it** to send Halley the error; what you have typed in the message box stays there. The button is missing if you cannot edit this draft or the daily AI budget is used up. **Show technical details** shows the error itself, for a developer; **Hide technical details** closes it. Other pages keep working, so you can switch to one with the page switcher. The message goes away by itself once the page works again.
- **Live refresh off** above the preview (computer only; an amber dot alone in a narrow window; tooltip **Changes still appear in the preview, a little later than usual. Click to reload it now.**): the preview's instant updates are not getting through, so it checks for changes every few seconds instead. Your work is not affected. Click it to reload the preview. It disappears by itself once instant updates work again.
- Bottom-left **Reconnecting…** (with **Retry**): a short connection drop that mends itself. **Editor offline** (no **Retry**): the editor for this draft has stopped and will not come back by itself; copy any unsent text, then reload the page or reopen the draft from the dashboard. For both: **Your work is saved.** **Only your connection to the editor paused — your live site is unaffected.** Text you have typed in the message box but not sent stays in the box while it reconnects; unsent text is also remembered per chat in that browser if you leave and come back.
- Other errors appear in a red banner at the top; dismiss with the X.
- If you tell Halley in the chat that the app itself let you down (an error, something not loading or not saving), Halley may add a card under its reply: **Want to tell the developer? Help will collect what happened.** with **Open Help**. That opens Halley Help, already holding Halley's one-line summary of what went wrong; the topic `halley-help` covers Help. A calm question about how something works is simply answered in the chat.
- A new page that shows a boxed notice reading **Unfinished Page** and **Halley is writing this page…** is not broken: it is the starter page waiting for Halley to write it. The `pages` topic says what to do if it stays that way.
- **This draft isn't available**: it was removed, or it is an unpublished draft you cannot see.

## Daily AI budget

The allowance is a cap in US dollars on what Halley's AI work really costs, and your organisation pays that cost; you are never billed personally, and reaching the cap costs nothing extra. Each person has their own daily allowance for Halley's work (an admin sets the amount, and can give one person extra for today, from the **Admin** page, on the **AI & budget** tab under **Daily AI Spend & Budget**), counted across everything that person does with Halley, **Browse & Ask** chats included. One person reaching their limit does not stop anyone else. Below 75% used, the editor shows nothing about it; the figure is at the top right of the dashboard (on a phone, inside the account menu there). From 75% used, a line above the message box reads **Daily AI budget 80% used ($8.00 / $10.00)** with your own figures. At the limit the box is replaced by **Daily AI budget reached** and **Ask an admin to grant extra allowance to keep sending requests.** The allowance starts again the next day. The budget only stops new requests to Halley. The live website is unaffected, nothing in the draft is lost, and you can still edit directly in the preview and publish.

## What the app does not have

People coming from other website tools often look for these. None of them exists as a button or screen in Halley, so do not send anyone looking for one:

- Dragging things around the page, section templates, or a layout designer. Blocks move with **Move up** / **Move down** in Edit mode, and anything bigger is a request to Halley in the chat.
- Publishing at a set date and time (see **Schedule follow-up** for the nearest thing).
- Password-protected or members-only pages.
- A way to delete one message from a chat. Everything typed in a draft's chat is kept with the draft and can be read by anyone who can open it, so do not type passwords or private details there.
- Visitor statistics, visitor comments, or a search-engine settings screen (page visibility is the only such control).
- A media library screen, plugins, or a trash to restore discarded drafts from.
- A preview link to send to someone who is not signed in to Halley.

Some of these can be had another way by asking Halley in the chat (for example embedding a Google Form as a sign-up or contact form; whether its answers are emailed to you is a setting in Google Forms, not in Halley).

## Common questions

**Can I send another message while Halley is busy?**
Yes. On a computer, **Send next** runs it after the current task and **Redirect** redirects Halley now; on a phone, **Queue** runs it after the current task.

**How do I stop Halley?**
Click **Stop** on the amber status bar. If something was already changed that you don't want, use **Undo** (on a phone: **…** at the top right, then **Undo last change**).

**Can I see what the page said before, without changing anything?**
Not from **Version history**: it only lists restore points, and **Restore** rolls the whole draft back at once. Ask Halley what the page said earlier, or compare with the live site in the **Review & Publish Changes** window.

**Can I email something into the draft I have open?**
No. Paste the text into the chat, or attach it with **Add**, then **Photo or file**. An email sent to you or a colleague personally never reaches Halley and changes nothing. Where email requests are switched on, a new email to Halley starts a new draft of its own; it does not go into a draft you already have open. The `dashboard-and-drafts` topic covers email requests.

**Why can't Halley change anything in this chat?**
It is a **Browse & Ask** chat. Click **Start editing**, or **Start editing & apply** on Halley's plan.

**My Google Doc shows "Fix sharing to use".**
Visitors can't open it. Follow the steps on the chip, change sharing in Google, then click **Re-check access**; or use the sign-in link button option.

**I don't have "Screenshot preview".**
It needs a computer and a browser that can capture a tab, such as Chrome. Attach an ordinary screenshot with **Photo or file** instead.

**Can I point at or circle something for Halley?**
Yes, two ways. On a computer, **Add**, then **Screenshot preview** lets you draw arrows, circles and boxes on a picture of the preview and attach it. On any device, turn Edit on above the preview (**Edit this page** on a computer, **Edit** on a phone), select the thing and press **Ask AI**. Or simply click the thing while in Browse and press **Ask AI** on the small bar that appears. The `editing-in-preview` topic covers both.

**Can I schedule a change for a later date?**
Nothing publishes by itself on a date. The nearest thing is **Schedule follow-up** on an edit that is already published (see above): at the time you set, Halley prepares a draft and emails you, and someone still has to publish it.

**Does "Earlier edit" bring back an old version?**
No. It only gives Halley the earlier request and summary. Use **Undo**, **Version history** or **Undo publication** to go back.

**It says "Reconnecting…". Have I lost work?**
No. The draft is saved; only the connection paused. Wait, or click **Retry**.

## Technical notes (only for users who ask)

- The budget is counted in US dollars of AI usage per person per UTC calendar day.
- Each restore point is a commit on the draft's branch.
- Uploaded HEIC, AVIF and TIFF photos are converted to WebP.
- Pages are `.astro` files. Whatever is asked for in chat (a link, an embed) is written into them as ordinary HTML/Astro markup, never stored as Markdown or as the chat text; a Google link chip is only input to Halley.
