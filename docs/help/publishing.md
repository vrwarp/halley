---
topic: publishing
title: Publishing, site checks and going live
summary: What Publish does step by step, why it is blocked or slow, site checks, overlapping edits, waiting for the live site, undoing, sending for review.
reviewed: 4f277dc
sources:
  - packages/web/src/help/error-card/words.ts
  - packages/web/src/components/PublishModal.tsx
  - packages/web/src/pages/EditorPage.tsx
  - packages/control-plane/src/routes/publish.ts
  - packages/web/src/components/ConflictCards.tsx
  - packages/web/src/components/SiteChecksNotice.tsx
  - docs/background-checks.md
  - README.md
  - packages/web/src/components/PendingDeploysCard.tsx
  - packages/web/src/components/VisualReview.tsx
  - packages/web/src/components/ProposalReviewView.tsx
  - packages/workspace-runner/src/verify.ts
  - packages/control-plane/src/db.ts
  - packages/web/src/components/UndoPublicationDialog.tsx
  - packages/web/src/lib/copy.ts
---

# Publishing, site checks and going live

![The Publish window before publishing: Update title at the top, Live vs Draft with its Mobile and Desktop switch showing the draft page, and Publish to Live Site at the bottom right (What changed is further down the window)](images/publish-review.jpg)

![The Publish window while publishing, showing the five steps](images/publish-progress.jpg)

Nothing you change in Halley is visible to visitors until it is published. Until then it is a draft that only shows in the preview. Teammates who are editors can open your draft read-only from their dashboard before then (the `dashboard-and-drafts` topic says who can see what).

Publishing is per draft, not per page: one publish sends every page changed in that draft. Changes made in two different drafts need two publishes.

## The Publish button

The button is at the top right of the editor. It reads **Publish**, or **Publish · 3** when three files have changed. The number counts changed pages and files, not individual edits: two edits on one page count as 1. While a publish runs it reads **Publishing…**, then **Updating live site…**. If the last attempt hit a problem it turns amber and reads **Publish · Needs review** (on a phone that amber state reads **Review**; otherwise a phone shows the same **Publish · 3**). After success it reads **Published** (on a phone, just a green tick).

Three things near this button are easily mistaken for it:

- A grey pill with a clock reading **Submitted for review** is not a button. It means this draft is a proposal that has been sent for review and is waiting for an editor; **Withdraw to edit** beside it takes it back.
- **Publish · Needs review** has nothing to do with sending for review. It means the last publish attempt needs a look; click it to see why. Usually a check stopped it and nothing went live (**Couldn't publish just yet**). Sometimes the changes were already saved and only the live site has not been confirmed (**Waiting for Your Website to Update**, with **Check again**). The window says which. The amber state also clears by itself after **Ask Halley to fix** runs or after you make a new edit in the draft.
- An update that is already published has no **Publish** button at all. To change something in it, click **Continue editing** (which starts a new draft from the live site), make the change and publish that; or use **Undo publication**. An old published update cannot be published a second time, and there is no way to put the whole site back to how it was on a given date: **Undo publication** takes back that one update only. If the live site still shows the old version after a publish, publishing again is not the fix (with nothing changed there is nothing to publish); check in the **Review & Publish Changes** window whether the publish finished, then reload the live page.

Clicking it opens the **Review & Publish Changes** window. Nothing goes live until you click **Publish to Live Site** there.

This top button is never greyed out: it can always be clicked and only changes its wording and colour. When someone says "Publish is grey", they mean either **Publish to Live Site** inside the window (see the next section for why) or, for a contributor, **Review & send…**. To tell whether a publish happened, read the top button: **Publish** or **Publish · 3** means the changes are still only in the draft; **Publishing…** or **Updating live site…** means it is under way; **Published** means it is done.

- *Editors and admins* see **Publish**.
- **Contributors** can never publish, even their own drafts. They see **Review & send…** (**Submit** on a phone). See "Sending for review" below.
- In **Browse & Ask** mode there is nothing to publish; the button is **Start editing**.
- On someone else's draft that you cannot edit there is no Publish button. The badge reads **Read-only (owner's name)**; use **Duplicate into my edit**.

## What the review window shows

- **Update title** — a short name for this update.
- **Live vs Draft** — one picture per changed page that compares the live site with your draft. Drag across the picture to wipe between the two (**Drag to wipe**), or use **50/50** and **Highlights**; with **Mobile** / **Desktop** and **Cropped** / **Full page** switches.
- **What changed (N)** — one plain-language line per change. Words highlighted in green were added; words in red with a line through them were removed. **Discard** on a line (tooltip **Discard changes to this file**) asks **Discard these changes?** first; **Discard** then takes out everything you changed in that file, not just one word, and **Keep** leaves it. What was discarded can be brought back from **Version history**. A font you added is one line however many files it has, and has no **Discard** there; ask Halley to take it out.

To back out without publishing, click **Close** or the X. Your changes stay in the draft.

Publishing sends only what this draft changed, and nothing else on the site is touched: it never changes the site's web address (domain), and the logo, colours or menu change only if this draft changed them. Publishing sends everything in the draft; there are no tick boxes for publishing only some of it. To hold something back, take it out of the draft first: use **Discard** on its line under **What changed**, or ask Halley in the chat to put that part back as it is on the live site. **Discard** works on a whole page or file: it takes every change in it out of the draft (a restore point is saved first, so **Version history** can bring it back), so it cannot separate two changes made on the same page; for that, ask Halley. To keep the held-back work handy for later, you can first close the window and use **Make a copy…** (in the **…** menu beside **Publish**, or on the dashboard card) so the copy still has it, then remove it from the draft you publish.

**Publish to Live Site** is greyed out when there are no changes (**No file changes selected yet.**), when a **Your choice needed** card is waiting (see "When someone else changed the same thing"), or while a publish is already running. Tapping it while it is greyed out shows the reason in one line beside it.

If publishing did not do what you expected, open **Help** from the editor's **…** menu (beside **Publish** on a computer, top right on a phone); the topic `halley-help` covers Help.

If Halley's server doesn't take the publish at all (it answers with a fault, or not at all), the window says so itself, above its buttons: **That didn't work.** **You didn't break anything.** *Publishing didn't finish. Your changes are still in your draft.*, with **Try again**, **Get help** (opens Help already knowing that publishing failed), **Keep working** (hides the card) and **Your code**. After two tries that didn't work, **Get help** becomes the big button. Nothing went live, and your draft is untouched.

## What happens after you click Publish to Live Site

The window shows a progress bar, a counter such as **Step 2/5 · 14s**, and five steps:

1. **Updating with latest live site** — Halley brings in anything others published since you started, so you do not overwrite their work.
2. **Checking links & pages** — every page is checked for broken links, images and search details. You may see **Waiting for another editor's checks to finish (position 1)…**. The preview is briefly covered by **Running pre-publish checks…** and returns on its own.
3. **Running final checks** — a last automated check by GitHub, the service that stores and builds your website.
4. **Publishing to your website (~1 min)** — the live site is rebuilt.
5. **Live on your website**

The window says **Usually takes 1–2 minutes.** You do not have to wait: while a publish runs, the window's close button reads **Continue in background**; it closes the window while the publish carries on. A publish that has started cannot be cancelled. Closing the window any other way, or closing the browser, does not stop or undo a publish that has started; it keeps running and the top button shows its progress.

"Live" means the rebuild of the public website finished successfully. You know it is done when the title becomes **Published to Live Site**, a green line says **Your changes are now live on the website.**, and a **Visit website** link appears (it opens the changed page if only one page changed, otherwise the home page).

## Site checks

Publish always runs these checks itself, so nothing unchecked can go live. They look at the whole website as it would be after your publish, not only at what you changed, so a check can fail over something you did not touch (an older broken link, a missing picture file, an unfinished page, something a colleague published). A failed **Production build** or **Type & Astro check** means the site itself would not build; those too are for Halley to fix. A failed check is named as one of: **Type & Astro check**, **Production build**, **Built page links**, **Astro hygiene & assets** (links or images pointing to missing files), **No unfinished pages**, **Unlisted & hidden page integrity**.

*Background checks while you edit.* After Halley changes the site, the same checks run quietly above the message box:

- **Checking the site in the background. You can keep going.** — nothing to do. If they pass, the line disappears.
- **Found a problem with the last change. Halley will fix it in 20s.** — do nothing and Halley fixes it. **Fix it** starts now. **Not now**, typing or sending a message cancels the countdown; the fix then waits for **Fix it**.
- **Found a problem with the last change. Halley will come back to it after this.** — Halley is busy and handles it when the current reply ends.
- **Halley couldn't fix a problem with the last change on its own.** — shown after two automatic attempts, with **Try again**.

*When a check fails during Publish.* Nothing is published and your draft is untouched. The window keeps its **Review & Publish Changes** title; inside it, an amber box is headed **Couldn't publish just yet** with a box for each failed check. Each box names the check and prints what it found, which is where you read the exact page, link or file it objects to.

- **Ask Halley to fix** — closes the window and sends the failure details to Halley in the chat. Publish again when it is done.
- **Try publishing again** — runs everything again. This uses none of your daily AI budget; **Ask Halley to fix** is a request to Halley and does. While the amber box shows, this is the button that publishes; the bottom of the window has only **Close**.
- **Get help** — opens Halley Help already knowing that publishing failed.
- **The draft changed while publish checks were running. Click Publish again to check and publish the latest version.** — an edit landed mid-check; Halley will not publish something it has not checked.
- **Blocked: protected .github/\*\* files were modified** — the draft touched the website's protected automation files, which Halley will not publish.

## When someone else changed the same thing

If someone published while you were drafting, Halley combines their update with yours. Changes in different places are combined silently when the window opens. If both touched the same spot, publishing stops with a message such as **Someone just published an update to a page you edited. Please double-check Live vs Draft and click Publish again.**

An amber card appears at the top of the window: **Your draft and the live site both changed the same section. Let Halley combine them, or choose what to keep.** with **Latest live updates:** naming what was published and by whom. Its buttons:

- **Combine automatically** — let Halley merge both versions.
- **Looks good** — you checked the combined result; dismiss the notice.
- **Choose what to keep…** — have a stronger AI model redo the combine. You see a cost estimate before **Retry combining**, then pick **Keep first** or **Use second pass** and click **Apply selected results**. Unavailable when you see **Not enough daily budget remaining. Ask an admin to grant extra allowance.**
- **Undo update** — takes the other person's update back out of your draft, returning it to how it was before.

When Halley cannot decide, a **Your choice needed** card (the word "version" on it means your wording or your colleague's wording for that one spot; it is not an undo and has nothing to do with **Version history**) explains the overlap and offers up to three options (one may be marked **Recommended**), such as **Keep your version**, **Keep (name)'s version (date)** or **Combine both updates**; for a deleted file, **Keep your edited file** / **Accept removal** or **Keep (name)'s updated file** / **Remove the file**. **Something else…** lets you describe what you want. With **Developer** wording each option also shows the start of that version's source. Then click **Apply choices & combine**. Choosing your own version does not erase the other person's work: it stays in **Published History** as the update they published, and can be read or brought back from there. Nothing is live at this point, and **Undo update** on the amber card puts your draft back to how it was before their update was brought in. Until you do, you see **Resolve the overlapping changes above, then try publishing again.**

A contributor meets the same cards in **Review & Send Proposal**; what they choose goes into the proposal an editor then reviews.

Afterwards, items under **What changed** may carry **Combined automatically**, **Please double-check** or **Your choice**.

## When the live site is slow to update

When the button and the window say **Published**, Halley has already confirmed the change on the live site; there is no **Check again** in that state, and an old page still showing is a copy kept by your browser, so reload it or open the site in a private window. Sometimes your changes are saved but the rebuild of the live site is late or fails. The last steps of a publish do not sit waiting for long: if the live site has not been confirmed about 6 minutes after your changes were saved, the window stops waiting and changes to the state described here. (The one-hour wait mentioned elsewhere applies only to GitHub's checks at step 3, before anything is saved.) The title of the publish window (this wording is never on the top button) becomes **Waiting for Your Website to Update** with **Your changes are saved. Halley is confirming they appear on your live website.**

- Halley re-checks on its own after 2, 5, 10 and 15 minutes, then hourly for a day.
- **Check again** checks now. Where the site is set up for it, this also asks GitHub to run the rebuild again.
- The dashboard shows a **Waiting for your website to update** card with its own **Check again**. In the window and on the card, **Update details** holds any error and **View on GitHub**.
- On a phone, **Check website update** in the **…** menu does the same.
- On a computer, the opened update has an **Updating live site…** button while Halley is still checking, and **Check live update** once it has stopped. **Check live update** does the same as **Check again**.
- A later publish also settles it, because each rebuild publishes the whole site.

## When GitHub has problems

GitHub is sometimes slow or loses track of work, for minutes or occasionally hours. Your edits are safe throughout.

- *Its checks start late:* Halley waits up to an hour, with notes under step 3 such as **Waiting for GitHub to start its checks…** or **GitHub is slower than usual today. Halley is still waiting for its checks…** After an hour it stops and asks you to try again later.
- *Its checks never start:* after 5 minutes Halley asks again. If nothing starts within 10 more minutes it publishes on the strength of its own checks (the same ones). Websites that require GitHub's checks cannot do this; you are asked to try again in a few minutes.
- *Its checks fail for reasons unrelated to your edit:* Halley re-runs them once. If they fail again you see **Temporary publishing hiccup** with **Try publishing again** as the main button. Do that rather than asking Halley to change anything.
- *The rebuild is late or fails:* see the previous section.

## After publishing

- The update becomes a read-only **Published archive**, opening on **Before vs After** screenshots. Its chat is kept.
- There is no way to make a draft publish by itself at a set date and time. **Schedule follow-up** on a published update (computer only) has Halley prepare a new draft at a time you choose and email you; a person still publishes it. The `chat-and-editor` topic describes it.
- **Start new edit** returns you to the dashboard. **Continue editing** (phone: **Continue**) starts a new draft that follows on from this one.
- **Undo publication** asks for a **Reason for undoing (required)** and prepares an undo draft on top of the latest live site. Nothing changes for visitors until you review it and click **Publish Undo to Live Site**. Untick files you want to keep (the button becomes **Publish Selected Changes**). To undo only part of a page, click **Close** and tell Halley in the chat what to keep. A font has no tick box: the undo always takes back the font change, so to keep the font, close the window and ask Halley to leave it in. When the published update was simply wrong (a wrong time or number), publishing a corrected draft is just as quick as undoing and leaves the rest of the update in place. Either way the fix reaches visitors only when its own publish finishes, usually 1–2 minutes.

## Sending for review (contributors)

- **Review & send…** (**Submit** on a phone) opens **Review & Send Proposal**, with the same screenshots and an optional **Note for reviewers**; **Send for review** in that window sends it. While it is being sent the window's close button reads **Continue in background**; keep the draft open until its top bar says **Submitted for review**. It runs the same checks as publishing and will not send if one fails (**Couldn't send for review just yet**; use **Ask Halley to fix** or **Try again**). The button is disabled when there are no changes (**Make at least one change before submitting for review**) or Halley is working (**Wait for Halley to finish**).
- Once sent, the draft is paused: **Submitted for review … — edits are paused so editors see a stable preview.** **Withdraw to edit** (phone: **Withdraw**) unlocks it. The pause applies to the contributor only: a reviewing editor can still change the proposal (**Browse & edit**, including asking Halley). The contributor is not notified of such edits; to tell them something, use **Request changes** or **Review notes**.
- A draft only becomes **Pending review** when its own author clicks **Send for review**; nobody else can send it, and the author can take it back with **Withdraw to edit**.
- An editor finds it under **Proposals to review** on the dashboard. The three buttons are together at the top of the open proposal (not on its dashboard card). The editor can **Review & publish…** (opens the normal publish window, where **Publish to Live Site** is the step that publishes; greyed out with **No file changes to publish** when the proposal changed nothing), **Request changes** (a note is required, then **Send back for changes**; no email is sent, for this or for an approval, so the contributor has to look at their dashboard to see the outcome; the contributor sees **Changes requested** there, and for the editor the proposal moves from **Proposals to review** to **Team drafts (read-only)** marked **Waiting on … to revise**), or **Browse & edit** it themselves; **What changed** in the top bar then goes back to the comparison.
- After **Changes requested**, the contributor edits, clicks **Review & resend…** and then **Resubmit for review** in the window. Both sides can talk in **Review notes**, which are **not sent to Halley AI**. The notes are not private between two people: every editor who can open the proposal can read them.
- Editors, staff editors and admins publish their own drafts directly and never see **Pending review** on them. If one of them opens a proposal from **Proposals to review**, it is a contributor's: use **Review & publish…** or **Request changes**; **Withdraw to edit** is only for the contributor who sent it.

## Common questions

**It has been publishing for a long time. Should I click again?** No need, and nothing breaks if you do: the top button only reopens the window. The publish carries on by itself and the window says what it is waiting for. Halley gives up waiting after about an hour, and then shows an error or the **Check again** state, so nobody needs to wait for hours. Open the window to see which of the two it shows and follow what it offers (**Try publishing again**, or **Check again**). **Check again** appears in the window, and on the dashboard card, once your changes are saved and only the live site is still catching up.

**How long does publishing take?** Usually 1–2 minutes. It can take much longer when GitHub is slow; Halley keeps waiting and tells you why.

**Can I close the window while it publishes?** Yes. Click **Continue in background**; the top-right button shows **Publishing…** / **Updating live site…**.

**It says Published but I still see the old page.** **Published** means the live site was rebuilt with your changes. Reload the page in your browser (phones especially keep an old copy for a while) or open it in a private window.

**It says my changes are saved but the site looks the same. Why?** The live site's rebuild has not finished. Halley keeps checking for a day; click **Check again** to check now.

**The Publish button is grey and nothing happens. Did it publish?** The top **Publish** button is never grey, so this is **Publish to Live Site** inside the window: nothing has been published by that click. If the top button reads **Published**, an earlier publish went through.

**Why is Publish to Live Site greyed out?** There are no changes, a **Your choice needed** card is waiting, or a publish is already running.

**Why don't I have a Publish button?** Contributors send drafts for review instead, **Browse & Ask** chats have nothing to publish, and other people's drafts are read-only.

**A check failed. Did anything go live?** No. Click **Ask Halley to fix**, then publish again.

**Can I publish only some of my changes?** Not directly; everything in the draft is published together. Remove what should wait (**Undo** on that line under **What changed** if the whole page should wait, otherwise ask Halley to put that part back), after using **Make a copy…** from the **…** menu if you want to keep it for later.

**Will I overwrite a colleague's update?** No. Halley brings in the latest live site first and asks you whenever both of you changed the same spot.

**Can I undo a publish?** Yes, and not only the most recent one: any earlier published update can be undone, which is also how a page removed by a publish is brought back with its old wording and photos. Open the published update and use **Undo publication**; the undo is itself reviewed and published.

## Technical notes (only for users who ask)

- Publishing never pushes straight to the branch that deploys. It pushes the draft to its own branch, opens a pull request against the site's base branch, waits for its CI, squash-merges it, then watches the deploy workflow. If the repository requires checks or reviews that are not satisfied, the merge is refused and nothing goes live. **GitHub details** in the window shows the branch and a **View on GitHub** link.
- When GitHub ran no CI, the merge commit message records "GitHub ran no checks for this change".
- Re-running a failed deploy from Halley needs the `HALLEY_ACTIONS_GITHUB_TOKEN` setting; without it, re-run the deploy from the Actions tab on GitHub and Halley notices.
- A pending background-check failure can be lost if the workspace restarts; Publish still blocks on the same failure.
