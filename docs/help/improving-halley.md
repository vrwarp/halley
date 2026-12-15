---
topic: improving-halley
title: Reporting problems and the improved version
summary: Reporting a problem or idea about Halley itself, following your reports, answering questions, the improved version and its label, What changed, turning a change off, moving a draft between versions.
reviewed: 2811ca5
sources:
  - packages/web/src/improvements/ReportDialog.tsx
  - packages/web/src/improvements/ReportsPage.tsx
  - packages/web/src/improvements/ReportPage.tsx
  - packages/web/src/improvements/AnswerLinkPage.tsx
  - packages/web/src/improvements/InvitationPrompt.tsx
  - packages/web/src/improvements/SwitchSideDialog.tsx
  - packages/web/src/improvements/ImprovedLabel.tsx
  - packages/web/src/improvements/WhatChangedPage.tsx
  - packages/web/src/improvements/DraftMove.tsx
  - packages/web/src/improvements/HandoffNotice.tsx
  - packages/web/src/improvements/ReportThisButton.tsx
  - packages/web/src/improvements/wording.ts
  - packages/web/src/improvements/ImprovementScreens.tsx
  - packages/web/src/improvements/admin/ImprovementsAdminPage.tsx
  - packages/web/src/improvements/admin/OverviewSection.tsx
  - packages/web/src/improvements/admin/SettingsSection.tsx
  - packages/web/src/improvements/admin/DeveloperModels.tsx
  - packages/web/src/improvements/admin/LogSection.tsx
  - packages/web/src/pages/AdminPage.tsx
  - packages/web/src/components/AccountMenu.tsx
  - packages/web/src/pages/DashboardPage.tsx
  - packages/web/src/pages/EditorPage.tsx
  - packages/web/src/components/PublishModal.tsx
---

# Reporting problems and the improved version

This part of Halley is for telling the people who look after Halley that something in the app
itself is broken or could be better, and for trying the changes that come out of those reports.
It is about the Halley app, not about the church website. To change the website, ask in a draft
as usual.

*It may not be there.* Whoever installed Halley decides whether this is switched on, and how far.
There are three possibilities:

- *Off.* None of the things on this page appear anywhere.
- *Reports only.* You can send reports and follow them. There is no improved version to try.
- *Everything.* Reports, plus the improved version, **What changed** and moving drafts.

If you cannot find something described here, it is most likely not switched on.

## Sending a report

Open the account menu (your initials, top right of the dashboard). Under **Help improve Halley**
choose **Report a problem or suggest an improvement**. The same entry is in the editor, under the
three dots (**More draft actions**) on a computer and in the draft menu on a phone. When a screen
fails to load, a **Report this** button on that screen opens the same window with the details
filled in.

In the window:

- Choose **A problem** (*Something is broken or confusing*) or **An idea** (*Something Halley
  could do better*).
- **In a few words** is the title of your report.
- **What happened?** (for a problem) or **What would you like?** (for an idea) is where you
  describe it in your own words.
- **Which draft is this about?** lets you point at one of your drafts. Leave it on
  **No particular draft** if it is not about one. When you open the window from inside a draft,
  that draft is already chosen.
- **A picture of the screen (optional)**: **Take a picture of this screen** asks your browser to
  capture what you see; your browser will ask which window or tab to share. **Choose a picture**
  lets you pick a picture file instead, which is the way to do it on a phone. Either way you see
  the picture before anything is sent, with a tick box **Attach this picture**. Untick it, or use
  the bin beside it, and no picture is sent.
- Editors and admins also see **On behalf of (optional)**, for a report on behalf of someone who
  does not sign in to Halley. The editor then gets the questions and updates for that person.
  If that person's request came in as an email to Halley, pick it under
  **The email it came in with (optional)** and it is attached to the report.

The report stays on your church's own Halley; it is not posted anywhere else. **Send report**
sends it. **Cancel** closes the window without sending.

After sending you see **Thank you, we have your report** with the number of your report, for
example *Report 12*. **Follow this report** opens it; **Done** closes the window.

## Following your reports

**My reports** in the account menu lists everything you reported, newest first, each with its
number, whether it is a **Problem** or an **Idea**, and where it stands. A number beside
**My reports**, and on your initials, means that many of your reports have a question waiting for
you. **New report** on that screen opens the report window. With nothing reported yet the screen
says **You have not reported anything yet.**

Editors and admins have a second tab, **All reports**, with everyone's reports.

Where a report stands is shown in plain words:

| On screen | What it means |
|---|---|
| **Received** | It arrived; nobody has looked yet |
| **Looking into it** | It is being read and sorted |
| **We have a question for you** | Work waits until you answer |
| **Waiting its turn** | Accepted; other reports are ahead of it |
| **Being worked on** | A change is being made |
| **Being checked** | The change is made and is being checked |
| **Ready to try on the improved version** | You can try the change now |
| **Waiting for the maintainer** | The person who maintains Halley has to look at it |
| **Being reworked** | Someone asked for the change to be done differently |
| **Part of Halley now** | The change is in normal Halley for everyone |
| **Taken back off** | The change was removed again |
| **Closed** | Nothing more will be done |

## A report's page

Click a report to open it. You see what you wrote, anything attached, and under **Conversation**
every question, answer and update, oldest first.

- When there is a question for you the box at the bottom is labelled **Your answer** and the
  button is **Send answer**. Otherwise it is **Add a message** and **Send message**; use it to add
  detail at any time.
- When your change is ready, a card asks **Is your problem fixed?** (for an idea:
  **Is this what you asked for?**). **Yes** records that you are happy. **Not quite** opens a box
  **What is still not right?** with **Send**; what you write goes back to be worked on.
- **Close this report** asks you to confirm and then stops work on it. You can still read a closed
  report.
- If the report turns out to be about the church website and not about the Halley app, the card
  **The site assistant can help with this** offers **Ask the site assistant**, which opens a draft
  with your request ready to send.

## Answering from an email

If Halley is set up to send email, a question about your report can arrive by email with a link.
The link opens a small page, **A question about your report**, that works without signing in.
Write in **Your answer** and click **Send answer**. You then see
**Thank you, your answer was sent**. If the question was answered in the meantime the page says
**This question is already taken care of**, and an old link shows
**This link does not work any more**. In both cases **Open Halley** takes you to the app, where
the report is under **My reports**.

## The improved version

*Only when everything is switched on.* Halley then exists twice: the *normal version* everybody
knows, and the *improved version*, which also contains the changes people here asked for. Those
changes are a trial and may still change or be taken out again.

- *When your change is ready* a small card appears in a corner: **Your change is ready to try**,
  with **Try it** and **Not now**. It waits until you are not typing and Halley is not busy
  answering you, and it never takes over the screen. On a phone it sits at the bottom of the
  screen, and **What happens when I switch?** opens the explanation. **Not now** makes it go
  away; you can still switch later. While you are reading that report under **My reports** the
  card stays away: the report itself has **Try the improved version**.
- *Switching yourself:* in the account menu, **Try the improved version**. Halley explains what
  will happen and asks you to confirm. The screen reloads. To return, use
  **Go back to the normal version** in the same menu.
- *What switching changes:* new drafts you start open on the version you are on. Drafts you
  already have stay where they are until you move them (see below). Nobody else is affected.
- *How you know where you are:* while you are on the improved version, the dashboard and the
  editor always show the label **Improved version · trial, may change**, with **What changed**
  and **Go back to the normal version** beside it.
- On the dashboard, a draft that lives on the other version than the one you are on carries a
  small tag: **On the improved version** or **On the normal version**.

## What changed

**What changed** (account menu, or beside the label) lists every change on the improved version:
what it does, who asked for it and when, and the report it came from. Changes that arrived since
you last looked are grouped under **New since your last visit**, and a number beside
**What changed** counts them until you open the list.

Every change has its own switch:

- **Turn this change off** asks **Turn this change off?** and, after **Turn it off**, the change
  stops applying on the improved version for everyone here. Anyone may do this; the list then
  shows who turned it off and when, and the change is marked **Turned off**.
- **Turn back on** is there for editors and admins only.

Turning a change off is the quick way out when one change gets in your way and the rest is fine.

## Moving a draft between the versions

*Only when everything is switched on.* You can move your own draft; editors and admins can move
anyone's. Browse & Ask sessions and published drafts cannot be moved.

- In the editor: **Move this draft to the improved version** or
  **Move back to the normal version**, under the three dots on a computer and in the draft menu on
  a phone.
- On the dashboard: the **Move** button on the draft's card.

Halley asks first (**Move this draft to the improved version?** or
**Move this draft back to the normal version?**) and shows **Moving your draft…** while it works.

- Moving *to* the improved version takes your page and the whole conversation along.
- Moving *back* to the normal version takes your page exactly as it is. The conversation starts
  fresh from a summary of the earlier one, shown as **Summary of the earlier conversation**; the
  earlier conversation stays readable above it, and **What the assistant was told** opens the
  summary itself.

## When the improved version is not available

The improved version is a trial and can be stopped for a while. Your work is not lost when that
happens.

- A draft on the improved version then shows **Your page is safe** and asks
  **Continue it on the normal version?** **Continue on the normal version** gives you a new draft
  on the normal version with your page as it was last saved. The original stays where it is.
  **Try the improved version again** checks whether it is back.
- Notes under the label tell you when the improved version is being held as it is or is not
  running.

Publishing from a draft on the improved version works as usual. The final check is always done by
the normal version, so it can take a little longer.

## For editors and admins: Improvements

Editors and admins have **Improvements** in the account menu. With reports only it has two tabs,
**Reports** (everyone's reports, with **Show**, **Kind** and **Search** to narrow the list, and
**File a report for someone**) and **Activity log** (who did what, newest first).

With everything switched on there are more tabs:

- **Overview**: the switch for everything, what the developer (the AI that works on reports) is
  doing, how the improved version is doing, and the pause. Admins see **Improvements are on** with
  **Switch improvements off**; after a confirmation (**Switch off**) the developer starts no new
  work, everyone is set to the normal version, every draft on the improved version is moved back
  to it, and nobody is offered the improved version. While it is off, editors and admins see
  **Improvements are switched off** with who did it and when, and how many drafts are still being
  moved back (a busy draft is tried again every minute). Reports can still be filed; they wait.
  **Switch improvements on again** (then **Switch on**) undoes it, but moves nobody back to the
  improved version. **Pause the developer** stops new work after the current step;
  **Resume the developer** starts it again. **Pause improvements until** with
  **Pause until this date** pauses up to a day you choose, and **End the pause** lifts it.
- **Changes**: every change the developer has made (on the improved version, still being
  prepared, waiting for the maintainer, taken back, or part of Halley now), with
  **Turn this change off**, **Ask for rework** (you write **What should be different?**) and
  **Technical details**.
- **Review**: for the person who maintains Halley, the changes waiting to be accepted, in the
  order they are best taken.
- **Spend**: what the developer has used today and this month, by report and by person.
- **Settings** (admins only): **Models**, the AI models the developer uses for **The developer**
  (the work itself), **Reading new reports** and **The reviewer**. Each is a list of the models
  Halley has a key for; **Default** follows how Halley is installed. A model that cannot be used
  says so under its list in red. Then **Dollars a day**, working hours
  (**Only start work between these hours**), how long a question waits
  (**Wait this many days**) and what happens then. **Save settings** applies them.
- **Improved version** (admins only): **Restart the improved version**,
  **Roll back to the last good build** and **Move everyone to the normal version**, each after a
  confirmation, and saved copies of conversations that can be restored.

Admins also find a short summary with **Open improvements** on the **Admin** screen, and,
under the chat models, **Developer models** with the same three choices as **Settings** and its
own **Save developer models** button.

On the **Admin** screen, **Server logs** has **Download logs**: a text file with the most recent
technical messages of Halley's server and of the developer, for when someone helping you asks for
the logs. Keys and tokens are blanked out, but names, email addresses and report text can be in
it, so share it with care.

When the developer cannot use one of its models, the **Overview** says
**The developer cannot work until this is fixed:** with the reason, and admins get
**Choose another model**.

If the developer gives up on a report, after two failed attempts, the report says
"We could not finish this. The admin has been told and the report stays open." Editors and admins then
see, on the report itself, **For editors: what went wrong** with the technical reason the
developer gave (the person who reported it does not see this part). Fix the cause first, for
example by choosing another model, then press **Try again**: the developer starts over from the
step that failed. The **Activity log** has the same reason under **Technical detail** next to
each failed attempt.

## Common questions

**I do not see "Report a problem or suggest an improvement" in my menu.** Then it is not switched
on for your Halley. Tell the person who looks after Halley for your church in the usual way.

**Is my report public?** No. It stays on your church's own Halley. Editors and admins there can
read it, as can the person who maintains it.

**Does a report change the church website?** No. Reports are about the Halley app. For the
website, ask in a draft.

**I clicked "Not now" on the card. Did I lose my chance?** No. Use **Try the improved version**
in the account menu whenever you like.

**Something on the improved version is in my way.** Open **What changed** and use
**Turn this change off** on that change, or use **Go back to the normal version** in the account
menu.

**Will my drafts move when I switch?** No. Only new drafts start on the version you are on.
Existing drafts stay until you move them yourself.

**Why did my conversation start again after I moved a draft back?** Moving back to the normal
version keeps your page and gives the conversation a fresh start from a summary. The earlier
conversation is still shown above.

**Can I take a picture of the screen on my phone?** Phones generally cannot capture the screen
from inside the app. Take a screenshot the way your phone does it and attach it with
**Choose a picture**.

**Who can turn a change back on?** Editors and admins.

**The developer could not finish my report. Is it lost?** No. The report stays open, and an
editor or admin can look at what went wrong and press **Try again** once it is fixed.

**"Try the improved version" is gone from my menu, and my draft came back to the normal
version.** An admin has switched improvements off for everyone. Your page is kept; the
conversation starts fresh with a note saying why. Your reports are kept and wait until
improvements are switched on again.

## Technical notes (only for users who ask)

- The level is set by the installer with `HALLEY_IMPROVEMENTS` (`off`, `reports`, `full`).
- The improved version is served under `/next/`; switching versions is a full page load.
- The app asks for the current state about every 45 seconds while the tab is visible, and again
  when you return to it.
