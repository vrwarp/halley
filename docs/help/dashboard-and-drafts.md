---
topic: dashboard-and-drafts
title: The dashboard, drafts, and your account
summary: Signing in, dashboard tabs/cards/filter, draft statuses, copy/discard/rename, sleeping and expiry, team drafts, email requests, account menu, installing the app.
reviewed: a798230
sources:
  - packages/web/src/pages/AdminPage.tsx
  - packages/web/src/help/error-card/words.ts
  - packages/web/src/pages/DashboardPage.tsx
  - packages/web/src/pages/SignInPage.tsx
  - packages/web/src/App.tsx
  - packages/web/src/components/ErrorBoundary.tsx
  - packages/web/src/components/AccountMenu.tsx
  - packages/web/src/components/EmailDashboardCard.tsx
  - packages/web/src/email/HeldMail.tsx
  - packages/web/src/email/EmailAdminTab.tsx
  - packages/web/src/email/EmailSummary.tsx
  - packages/web/src/email/MailSection.tsx
  - packages/web/src/email/SettingsSection.tsx
  - packages/web/src/email/ConnectionSection.tsx
  - packages/web/src/email/SetupSection.tsx
  - packages/web/src/components/EmailReview.tsx
  - packages/web/src/components/UserMessageBadges.tsx
  - packages/web/src/components/PendingDeploysCard.tsx
  - packages/web/src/components/ArchiveChangesView.tsx
  - packages/web/src/components/ExpiredDraftView.tsx
  - packages/control-plane/src/draft-expiry.ts
  - packages/web/src/components/MakeCopyModal.tsx
  - packages/web/src/components/InstallAppBanner.tsx
  - packages/web/src/pwa/usePwaInstall.ts
  - packages/web/src/pwa/install-guide.ts
  - packages/control-plane/src/reaper.ts
  - packages/control-plane/src/config.ts
  - packages/control-plane/src/auth/google.ts
  - packages/control-plane/src/routes/auth.ts
  - packages/control-plane/src/db.ts
  - packages/control-plane/src/email/service.ts
  - packages/web/src/components/UndoPublicationDialog.tsx
  - packages/web/src/components/PromoteToEditModal.tsx
---

# The dashboard, drafts, and your account

![The dashboard: Browse & Ask and new edit at the top, then the filter box, tabs, and draft cards](images/dashboard.jpg)

## Signing in

- The only way in is **Continue with Google**. Only people whose email address (or email domain) an admin has allowed can sign in.
- **"<your email> doesn't have access yet. Please ask your site administrator to add your email."**: Google recognized you, but that address is not allowed. The message names the address that was refused, so compare it with the one that was added for you. It does not mean Halley is closed or switched off for your organization: ask an admin to add that address, or click **Continue with Google** again and choose the account that was added (you were never signed in, so there is nothing to sign out of). Google will ask which of your accounts to use, so pick the allowed one there (for example, your church address rather than a personal Gmail). To change accounts later, use **Sign out** in the account menu and sign in again.
- **"Sign-in was canceled. Please try again."** or **"Sign-in didn't complete. Please try again."**: the Google step was canceled or did not finish. Click **Continue with Google** again.
- Trying to sign in again, however many times, does not lock your account in Halley. If one Google account is refused, choose the account your administrator added (often your church or work address, not a personal one).
- Signing out does not delete anything. Text you typed in a chat's message box but did not send is kept in that browser for that chat, and is still there when you sign in again on the same browser.
- You stay signed in for 14 days per device. If an admin removes your access you are signed out at once.
- A card saying **That didn't work.** with *Halley didn't load.*, or a red bar saying *Something didn't load. Halley will try again by itself.* with **Try again** and **Get help**, means Halley could not be reached; it tries again by itself (the card counts down: **Trying again automatically in … seconds.**). The technical message (for example, an error code from the server) is folded under **Technical details** on the card, for whoever helps you. **Try again** tries at once, and **Get help** opens Halley Help (the `halley-help` topic covers it). A red bar saying *Signing out didn't work.* is about signing out only: **Try again** on it signs you out.

## Drafts and access levels

A draft (or "edit") is a private working copy of the website with its own preview and chat. Nothing reaches the live site until it is published.

- *Editors* start edits and publish them.
- *Contributors*: their drafts are *proposals* that an editor reviews and publishes; the dashboard says "proposal" where editors see "draft" or "edit".
- *Staff editors and admins* can also edit, take over, and discard anyone's draft.

Who can see what:

- A draft belongs to the Google account that started it. Signing in with a different account does not move it: the other account sees it only as a teammate would (read-only under **Team drafts (read-only)**, or not at all for a contributor). Sign in with the first account again to continue with it.
- Website visitors see nothing of a draft until it is published.
- Editors, staff editors, and admins can open any teammate's unfinished draft read-only, and that includes its chat with Halley. They see the draft as it is at that moment.
- Contributors see only their own proposals and published edits. A contributor's own drafts, sent for review or not, can be opened by every editor, staff editor, and admin, not just the person who reviews them.
- **Browse & Ask** chats are private to the person who started them; not even admins can open them.
- Nothing records or shows who has looked at a draft.

## Top of the dashboard

- Top right: **Daily AI budget** with the amount used and the limit, an **Admin** button for admins, and the account menu (your initials). On a narrow screen such as a phone, the budget and **Admin** are inside the account menu instead. **Admin** opens on **Overview**, with a card for each area that leads to its tab: **People & access** (who can sign in and what each person may do), **AI & budget** (the daily allowance, today's spend, an email to admins when the month's AI cost gets high, and the AI models), **Drafts** (everyone's drafts and chats), **Email requests**, **Help** (the Help board and Help's settings), and **Site & server** (the readiness check and the server logs).
- **Browse & Ask** card: **Start a chat** opens a private chat to explore the live site and ask Halley questions "without starting a draft". Nothing is changed.
- **Start a new website edit** (contributors: **Propose a website change**): type a title, click **New edit** (contributors: **New proposal**). The button is grayed out until you type a title. If Halley can't start the draft, a card under the box says **That didn't work.**, **You didn't break anything.**, and **Everything Halley had already saved is safe.** — with **Try again**, **Get help**, **Keep working** (hides the card), and **Your code**.

Two more cards appear only when relevant:

- **Waiting for your website to update**: a publish was saved but Halley has not yet confirmed it on the live site. "Your changes are saved. Halley is confirming they appear on your live website." It disappears when the update is confirmed. **Check again** forces a check and reads **Checking…** while it runs; the edit's title opens the edit; **Update details** shows an **Update ID**, any error, and **View on GitHub**.
- **Email requests · <address>**: only when an admin has switched email requests on (see below).

## Filter box and the three tabs

Below the filter box are three tabs side by side: **Active drafts**, **Browse & Ask**, and **Published history** (shortened to **Drafts**, **Browse**, and **History** on narrow screens; contributors see **Your proposals** or **Proposals**). Each is its own tab; none is inside another.

The box **Filter by title, person, date, page, or what was asked** narrows every tab as you type. It does not search the wording on your pages: *page* means the pages an edit changed. A date finds only published edits, by the day they were published; an unpublished draft cannot be found by the day it was started, so search for it by title, person, or page. If the match is not in the title, a note shows where: **Asked by**, **Published**, **Pages**, **Summary**, or **Request**.

### Active drafts (contributors: Your proposals)

For contributors this tab is labeled **Your proposals**; their own work is under **Your active proposals** and they never see teammates' drafts.

- **Proposals to review** (editors, when any exist): submitted proposals, opened with **Review proposal →** or, after a contributor's answer (**New reply**), **Reply to question →**. While you are on another tab, this tab shows **N to review**.
- **Your active drafts**: your unfinished drafts, with pages changed (or **No changes yet**), date, and status. Tags: **Continued**, **Undo draft**, **Copied from …**. Open with **Open draft →**, **View proposal →**, or **Revise & resubmit →**. A card of your own has just these buttons: the open button, **Make a copy**, and the trash can (discard). There is no three-dots menu on dashboard cards.
- The small gray line on each draft's card reads, for example, *3 page changes · 12/15/2026* (or **No changes yet**). The date is the day the draft was last worked on, not the day it was made; a proposal that has been sent shows *Submitted* and the date it was sent.
- A draft stays under **Active drafts** only until its publish has finished; then it moves to the **Published history** tab. So a draft still listed under **Active drafts** has not been published yet (or its publish is still running or stopped; a badge appears when something needs attention or is in progress). There is no "Shared with me" section; teammates' drafts are under **Team drafts (read-only)**.
- A copy is named after the original with "(Copy)" on the end unless you typed another name; "(Copy)" only means it was made with **Make a copy**. The app adds no number to a name.
- **Team drafts (read-only)** (not for contributors): teammates' drafts. **View →** to look, **Copy to my drafts** to get your own copy.

| Status badge | Meaning |
|---|---|
| *(no badge)* | Open and ready (or paused while idle; opening wakes it). |
| **Starting…** | Preview is being prepared. |
| **Didn't start** | Preview could not start; open the draft to try again. |
| **Pending review** / **Changes requested** | Proposal waiting for an editor / sent back to its author. Cards under **Proposals to review** leave **Pending review** out, because the heading already says it. |
| **Publishing…** | Publish in progress. |
| **Needs attention** | A publish of this draft stopped (a failed check, an overlap, or a problem on GitHub's side); open the draft and click the publish button to see why and try again. It has nothing to do with a new page Halley could not finish writing; that shows as a card in the chat. |
| **Published** | Live. |

**Needs attention** has a second, unrelated use inside the editor: the notice **Page "…" needs attention** means Halley could not finish writing a new page (the `pages` topic covers it). Neither use means waiting for approval; that is **Pending review**. No badge, whatever its color, means a draft was deleted or thrown away: a discarded draft is simply no longer listed. Badges in amber or orange (**Starting…**, **Publishing…**, **Needs attention**, **Changes requested**) mean something is underway or waiting for a person. An edit that is published but not yet confirmed on the live site has no card here; it is in the **Waiting for your website to update** card at the top. No badge shows whether someone is looking at a draft right now.

### Browse & Ask

**Your private chats**: "Only visible to you · Expires after 30 days of inactivity" (the number shown is your site's setting; 30 unless your administrator changed it). Not even admins can see them.

- **Open** reopens a chat; **Delete** removes it, after asking (**Delete chat**).
- **Start editing** turns the chat into a draft: enter an **Edit title**; it "Moves this chat into Active Drafts with your full conversation preserved." (for a contributor, "into Your Proposals").
- In its last 10 days (the warning period is also a server setting; 10 unless your administrator changed it) a chat shows **Expiring soon · … days left** (or **Expiring soon · 1 day left** / **Expires today**) and **Open to reset …-day timer** (for example *Open to reset 30-day timer*); opening it restarts the countdown.
- A chat you never typed in is not listed and is removed after about 30 minutes.

### Published history

"Live updates made in Halley and outside Halley." Each entry names the person whose edit it was and when it went live, plus **Published by** and a name when someone else published it, so this tab (with a person's name in the filter box) is where to find out who changed something on the live site. **Version history** inside a draft does not show names. Tags: **Updated outside Halley**, **Continued**, **Undo**, **Undone by <name>**.

- **What changed** opens a published edit. It shows **Before** / **After** screenshots, with **Browse this version** (opens the website exactly as it was published then, read-only, so you can read the wording of any page), **Continue editing**, **Undo publication**, and **Review notes · N** if there were any. Older edits may say **"No before/after screenshots for this edit"** but can still be browsed.
- **Continue editing** starts a new draft from the current live site, named "Continued: <title>", carrying a summary of the earlier conversation.
- **Undo publication** asks for a **Reason for undoing (required)**; **Review & undo** opens a draft that reverses the update for you to check and publish. On an entry that is itself an undo, the button is **Put it back**, and it asks for a **Reason for putting it back (required)** before **Review & put back**. When undo is unavailable, a short gray reason replaces the button.

## Rename, copy, discard

- *Rename*: inside the draft, click its title in the top bar (tooltip **Rename draft**); Enter saves, Esc cancels. Read-only drafts cannot be renamed. Nothing can be renamed from the dashboard. On a phone, renaming (**Draft title** in the **…** menu) is offered for drafts only, so rename a **Browse & Ask** chat on a computer.
- *Make a copy*: click **Make a copy** on the draft card, or **Make a copy…** in the draft's **More actions** menu, and choose a **New draft title**. It "Copies all page edits, images, and the chat summary." and "Leaves the original draft and live site unchanged."
- *Discard*: click the trash can icon on your draft's card on the dashboard (**Discard draft** / **Discard proposal**; there is no discard button inside an open draft). It warns "This permanently removes the unpublished draft. Your live site isn't affected." (for a contributor it says "unpublished proposal"). Discarding cannot be undone, and a discarded draft is gone for everyone, not just for you.
  - The trash can icon appears only on your own drafts' cards, so from the dashboard you can discard only your own. A teammate's card under **Team drafts (read-only)** has no trash can, only **View →** and **Copy to my drafts**; to remove a teammate's draft, ask them or an admin (admins can do it from the **Admin** page).
  - A published update has no trash can; it stays under **Published history**. Only a publish running at that moment blocks discarding: **"Cannot delete a draft while publishing is in progress."** A draft marked **Needs attention** can be discarded right away.
  - Discarding is not the only way a draft ends: one left untouched for 420 days (unless your administrator changed the number) expires as described under "Sleeping, limits, and cleanup". Opening a draft counts as using it and never loses work.
- There is no manual "archive": published edits are kept automatically under **Published history**.
- **Withdraw to edit** (on a contributor's submitted proposal) takes it out of review so it can be changed.

## Teammates' drafts and handing off

- Editors see everyone's unfinished drafts read-only; contributors see only their own plus published edits.
- To build on someone's draft, use **Copy to my drafts** (on the dashboard card, at the top right inside the draft on a computer, or **Copy to my drafts…** in the **…** menu on a phone). From the dashboard or phone menu it asks you to name the copy; from the computer top bar it makes the copy right away with a default name you can change afterward.
- Staff editors and admins get **Take over** inside the draft (on a phone, **Take over draft** in the **…** menu): "it becomes yours to finish and publish". The first owner is not notified, and none of their work is removed. The first owner can still edit, but the draft now belongs to the person who took it over: on the first owner's dashboard it moves from **Your active drafts** down to **Team drafts (read-only)**.
- A draft title is a normal link; copy it to share. The other person must be signed in and allowed to see it.

## Sleeping, limits, and cleanup

- A draft untouched for about 20 minutes pauses automatically. Changes and chat are kept; opening it shows **Waking up your draft…** briefly.
- Only a limited number of drafts (5 by default, team-wide) are awake at once. When another needs to start, the longest-idle one is put to sleep. Drafts that are publishing are not put to sleep.
- Files of unfinished drafts and published edits are kept 420 days unless your administrator changed it.
  - *An unfinished draft* that nobody used for that long expires: its unpublished changes are deleted for good and its card says **Expired**. Halley saves the chat first, and keeps the draft if it cannot. Opening it shows **This draft has expired** and the saved chat, or **No chat was saved for this draft.** (drafts that expired before Halley saved chats, or that never had one). **Continue editing** starts a new draft from the live site with a summary of the chat; the deleted changes are not in it.
  - *A published edit* stays under **Published history** and says **This draft's preview expired after … days, but your conversation history is still here.** **Continue editing** and **Undo publication** still work.
- **Browse & Ask** chats are deleted after 30 days idle (or the number of days your administrator set; the dashboard shows it).

## Email requests (when switched on)

Only email sent to the Halley address itself does anything. A draft started by email is named after the email's subject line ("Website update" if the subject was empty); the app never names a draft "Untitled" by itself. The first such email from a person Halley recognizes as staff or an editor starts a draft by itself, owned by the person who sent it (so everyone else finds it under **Team drafts (read-only)**, not among their own), and Halley writes back by email; nobody has to add it by hand.

Talk with Halley by replying to its email to answer its question, ask for a change, or ask something. This works for the draft's owner, staff editors, and admins, as long as the Halley address is in To. Halley's emails go to the person who wrote, with a copy to the draft's owner and to other people on the email who use Halley; nobody else gets them.

When the draft changed, Halley's email includes a card with a picture of the change (as it looks on a phone, or on a computer if it only shows there), "Not live yet", and a button. **Review and publish** opens the draft with the publish window already up, for people who can publish that draft (if nobody on the email can, the button is **Open in Halley**). Nothing goes live until someone clicks publish there—Halley cannot publish from an email, even when asked to.

If nothing had to change (for example, it is already on the site), Halley explains why without a card, and usually no draft is left on the dashboard. Halley does not answer a "thank you" or people on the email talking to each other. Replying after the draft is published starts a new follow-up draft.

Emails in the thread from anyone else wait to be added. Email that had the Halley address only in Cc, or that came from someone Halley does not recognize, is not turned into a draft; it is held, and staff editors and admins find it under **Held emails** on this card. If an emailed request seems lost, that is the place to ask a staff editor to look. An ordinary email that someone sent to you is not seen by Halley and changes nothing; paste its text into the chat or forward it to the Halley address. Email never publishes.

An admin can also have Halley read a mailing list, such as the group a weekly events email goes to. Each new conversation there starts a draft, owned by the person the admin chose to look after the list, and replies in that conversation update the draft by themselves (after a few quiet minutes, so several corrections become one update). Only the draft's owner is emailed, and only when Halley changed something, has a question, or ran into a problem; the list never hears from Halley. The owner can reply to that email to tell Halley what to do with the draft. Messages on the list are treated as information, not as instructions, so anyone else who wants something from Halley should email the Halley address directly.

Expand the card: "Email <address> (in the To field, not Cc) to start a draft. Halley answers by email with a link to the draft; reply to keep going. Emails from other people in the thread wait here for you to add them. Nothing goes live until someone publishes it in Halley."

- The card is not an inbox. A first email does not appear in it, because it has already become a draft under **Active drafts**. The card lists only emails waiting to be added and, for staff, held emails.
- **N waiting** / **Emails waiting for review**: click **Open** (or **N new emails · Review** inside the draft) for **Review new emails**. Check the emails Halley should act on and click **Add N emails**; unchecked ones are dismissed (**Dismiss all** when none are checked). Senders are labeled **Staff**, **Editor**, **Outsider**, **Outsider · not verified**, or **Sender not verified**. If the draft is already live, adding "starts a follow-up draft from the live site".
- *Reading the emails.* In the draft's chat, the tag above an emailed request, **Email from <name>** (one tag, **Emails from … and …**, when several people's emails came in together), opens the email: the sender's own words, then the email they forwarded, if any (also when it was forwarded as an attachment). **N earlier messages** beside it opens the older messages in that thread. In **Review new emails**, **Show earlier messages** opens what is beneath an email, including a forwarded one; it is already open when the sender wrote nothing themselves.
- **My other email addresses**: **Add address** for another address you write from; Halley emails a confirmation link, and the address shows **Pending confirmation** until the link is used. If an admin added one, you see **Confirm address** and **Yes, this is my address** / **No**.
- **Held emails (N)** (staff editors and admins): mail Halley did not act on, with the reason (for example **Halley doesn't know this address.**). **Start a draft for** lets you choose **Me** or someone else, then **Start draft** opens the new draft. **Delete** asks first, because it removes the email from Halley and from the mailbox for good. Mail that uses a colleague's address but could not be confirmed is marked "This may be a fake": ask that person before doing anything with it. **It's real. Start a draft as me** is there if it turns out to be genuine.

### The email screen (admins only)

On the **Admin** page, the **Email requests** card on **Overview** says whether email is on, how many emails need someone, and whether something needs attention. Click it, or the **Email requests** tab, for the email screen. The menu at its top right switches email **On**, to a **Dry run** (Halley reads mail and notes what it would do; nothing is sent), or **Off** (mail waits in the mailbox). It has three parts.

- **Mail**. **Needs you** lists held mail and drafts with emails waiting to be added; it is not there when nothing waits. **All mail** lists every email with what Halley did about it; filter with **All**, **Worked on**, **Held**, and **Ignored**, or search. Click an email for **What happened**, **Open draft**, and **Delete this email**.
- **Settings**. Each part saves by itself; there is no button that saves the whole page.
  - **Instructions**: what Halley should follow for every email. **Save instructions** appears once you change the text.
  - **Mailing lists**: **Add a mailing list** opens a form; fill in **Mailing list address** and **Who looks after it**, then click **Save mailing list**. The mailing list is not added until you do. Halley's address must also be made a member in Google Groups. To change or remove one, click **Edit**; **Stop reading it** removes it, and its drafts stay.
  - **Other addresses**: another address a person writes from, such as a personal Gmail. The person has to confirm it before Halley accepts mail from it.
  - **Held mail**: who can handle held mail. It is changed in **Team access levels**, on the **People & access** tab; **Change this in Team access levels** takes you there.
  - **Time and limits**: **Church time zone** (Los Angeles unless you choose another one; **Use this device's time zone** picks the one your phone or computer is set to), **Send the daily summary at**, and **New drafts per person per day**. These save as soon as you change them.
- **Connection**. Whether each part works, with **Check now** and **Send a self-test** (Halley emails itself, and the result appears here). **Renew** replaces the certificate that lets Halley open the mailbox; admins get an email 30 days before it runs out. **Change setup** goes through the Microsoft 365 steps again. **Activity** lists problems, and **Download for the developer** saves a file to send to whoever helps you.

Until email is connected, the screen shows **Set up email requests** instead: four steps, about 30 minutes, for someone with a Microsoft 365 admin account.

## Account menu

Your initials, your name, and the small arrow at the top right of the dashboard are one button. The name shown is simply the name on the Google account you signed in with, not a role or a kind of account, and clicking any of them opens the same menu:

- Your name and email address.
- On a narrow screen such as a phone, **Daily AI budget** and, for admins, **Admin** (on a wide screen both sit in the header beside the menu, so the menu leaves them out).
- **Help** and **My help** (the `halley-help` topic covers these; an amber dot on your initials, and beside **My help**, means a report you sent to Help has something new to read).
- **Install Halley app**, only if your browser can install it and it is not yet installed. The installed app still needs an internet connection; without one, it shows "Halley needs an internet connection to talk to your live preview and save edits." with **Try again**.
- **Sign out**, always the last item. There is no settings page and no password to change here: sign-in is through Google. **Sign out** signs you out of Halley only—not out of Google—so on a shared computer also sign out of your Google account in the browser.

## Installing the app and updates

- An **Install Halley** card ("Open Halley from your home screen.") sits at the bottom of the dashboard when installing is possible. **Install** starts it; X hides the card permanently on that device.
- In Chrome or Edge on a computer or an Android device, **Install** opens the browser's own install prompt.
- Some browsers can install Halley but have no prompt of their own: any browser on an iPhone or iPad, Safari 17 or later on a Mac with macOS Sonoma or later, and Firefox on an Android phone held upright. There, **Install** opens a panel with the steps for that browser. On an iPhone or iPad the steps lead to *Add to Home Screen* in the Share menu; in Safari on a Mac they lead to *Add to Dock*. The panel only shows the steps; the person does them in the browser's own menus. It follows the browser's language, so it may not be in English. On an iPhone, iPad, or Mac, X closes it. On Android, tap **Install** once more in the panel to see the steps, and drag the small gray handle at its top down to the bottom of the screen to close it.
- Inside another app's built-in browser (for example a link opened in Instagram) on an iPhone or iPad, the panel says to open Halley in a regular browser first and has a button that copies the link.
- If the steps cannot load, Halley shows "Couldn't load the install steps. Check your connection, then reload the page and try again."
- If there is no card and no **Install Halley app** in the account menu, the browser cannot install Halley (for example Firefox on a computer), or it is already installed.
- The browser's own menu entry (for example *Add to Home screen* or *Install app* in Chrome) installs the same app and works just as well.
- The installed app is the same website in its own window, with the same sign-in and the same drafts; it is not a second copy. A draft open in two windows (app and browser, or two devices) is one draft: changes made in either land in the same place.
- The installed icon opens Halley at the dashboard, never at one particular draft; open the draft from there. There is one icon for the whole app, not one per draft.
- **New version of Halley available**: click **Reload** to update, or X to do it later. It never reloads by itself.

## Common questions

**Where did my draft go?** Type part of its title, or a page it changed, in the filter box (or clear the box if something is left in it) and check **Active drafts**. That tab has your own drafts under **Your active drafts** and, below them, teammates' under **Team drafts (read-only)** (your own drafts are never listed there). A draft that a staff editor took over is listed there too. A draft that has been published leaves this tab; published ones are under **Published history**, chats under **Browse & Ask**. Discarded drafts cannot be recovered.

**My draft was paused. Did I lose work?** No. Idle drafts are paused after about 20 minutes, or earlier when too many are open. Open it to wake it. Waking normally takes seconds; if it takes minutes, reload the page or reopen the draft from the dashboard.

**Why can't I change a teammate's draft?** Team drafts are read-only unless you are a staff editor or admin. If you see a **Read-only** badge you are not one of those, so **Take over** is not offered to you: use **Copy to my drafts**, or ask a staff editor to **Take over**.

**Why don't I see Admin or other people's drafts?** **Admin** is for admins only; contributors see only their own proposals and published edits.

**My Browse & Ask chat vanished.** Chats expire after 30 idle days (unless your administrator changed the number; the **Browse & Ask** tab shows it), and empty ones after about 30 minutes.

**What is "Waiting for your website to update"?** The publish was saved and Halley is confirming it on the live site. It clears by itself; try **Check again** if it lingers.

**Can I forward an email to add it to a draft I already have?** No. A new email (or a forward) to the Halley address starts a new draft. Only replies in a thread that Halley already made a draft for go to that draft. For a draft you have open, paste the text into the chat or attach the file.

**I replied to Halley's email and nothing happened.** Check that the Halley address was in To, not Cc, and that you wrote from an address Halley knows. Replies from someone who is not the draft's owner, a staff editor, or an admin wait under **Emails waiting for review** until one of them adds them. Halley also stays quiet when an email only says thanks. Otherwise, open the draft: the conversation is in its chat.

**Halley's email says "I couldn't start on this".** Halley could not start working on the draft (for example, because the server was having trouble), so it never read your email. The email is not lost: reply "Try again" and Halley reads both. Or open the draft, open **Review new emails**, check it, and click **Add N emails** (with one email checked it says "Add 1 email"). If it fails again, ask whoever runs Halley to check the server.

**Can I undo a published change?** Yes: **Published history** → **Undo publication**, give a reason, review, then publish.

## Technical notes (only for users who ask)

- Sign-in is a 14-day cookie; the allow list is rechecked on every request. When an admin takes someone off it, any draft that person has open is disconnected right away.
- Server defaults: 20-minute idle sleep, 5 awake workspaces, 420-day retention, 30-day Browse & Ask retention with a warning in the last 10 days, 30-minute empty-chat cleanup. The retention numbers shown on screen follow the server's settings. Installed dependencies are removed from sleeping and published workspaces after 7 days.
- "Continue editing" starts from the current live branch; "Make a copy" branches from the draft's current state.
- Retention removes a draft's workspace files on the Halley server, not anything on GitHub. Published changes stay in the site repository's history, each publish as its own squash-merged commit, so publishing twice in a day loses nothing.
- "Merged" means merged on GitHub with the site deploy not yet verified.
