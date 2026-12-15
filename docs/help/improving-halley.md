---
topic: improving-halley
title: Reporting problems and ideas about Halley
summary: Reporting a problem or idea about Halley itself, attaching a picture, My reports, a report's conversation and closing it, and the editors' Reports and Activity log.
reviewed: 1332fdb
sources:
  - packages/web/src/improvements/ReportDialog.tsx
  - packages/web/src/improvements/ReportsPage.tsx
  - packages/web/src/improvements/ReportPage.tsx
  - packages/web/src/improvements/ReportThisButton.tsx
  - packages/web/src/improvements/wording.ts
  - packages/web/src/improvements/ImprovementScreens.tsx
  - packages/web/src/improvements/admin/ImprovementsAdminPage.tsx
  - packages/web/src/improvements/admin/ReportsSection.tsx
  - packages/web/src/improvements/admin/AdminImprovementsPanel.tsx
  - packages/web/src/improvements/admin/LogSection.tsx
  - packages/web/src/pages/AdminPage.tsx
  - packages/web/src/components/AccountMenu.tsx
  - packages/web/src/pages/EditorPage.tsx
---

# Reporting problems and ideas about Halley

This part of Halley is for telling the people who look after Halley that something in the app
itself is broken or could be better. It is about the Halley app, not about the church website. To
change the website, ask in a draft as usual.

*It may not be there.* Whoever installed Halley decides whether reporting is switched on. When it
is off, none of the things on this page appear anywhere. If you cannot find something described
here, it is most likely not switched on.

A report is read by people, not worked on by Halley's assistant: editors and admins read it and can
answer in its conversation. Nothing in the app changes by itself because of a report.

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
  the bin beside it (**Remove the picture**), and no picture is sent.
- Editors and admins also see **On behalf of (optional)**, for a report on behalf of someone who
  does not sign in to Halley. The report is then listed under the editor's name, with the other
  person's name on it. If that person's request came in as an email to Halley, pick it under
  **The email it came in with (optional)** and it is attached to the report.

The report stays on your church's own Halley; it is not posted anywhere else. If Halley is set up
to send email, the admins get a short email saying a new report arrived (without its text).
**Send report** sends it. **Cancel** closes the window without sending.

After sending you see **Thank you, we have your report** with the number of your report, for
example *Report 12*. **Follow this report** opens it; **Done** closes the window.

## Following your reports

**My reports** in the account menu lists everything you reported, newest first, each with its
number, whether it is a **Problem** or an **Idea**, and where it stands: **Received** while it is
open, **Closed** once someone closed it. **New report** on that screen opens the report window.
With nothing reported yet the screen says **You have not reported anything yet.**

Editors and admins have a second tab, **All reports**, with everyone's reports.

## A report's page

Click a report to open it. You see what you wrote, anything attached (a picture opens full size
when you click it; a draft opens in the editor), and under **Conversation** every message and
update, oldest first.

- **Add a message** with **Send message** adds to the conversation at any time, also after the
  report was closed. Editors and admins answer here too.
- **Close this report** asks **Close Report …?** and closes it after you confirm;
  **Keep it open** leaves it as it was. The conversation then says who closed it. You can still
  read a closed report. The person who reported it and any editor or admin can close a report.

## For editors and admins: Improvements

Editors and admins have **Improvements** in the account menu. It has two tabs:

- **Reports**: everyone's reports. **Show** narrows the list to **Open** or **Closed** ones,
  **Kind** to problems or ideas, and **Search** finds a title, a person or a report number.
  **File a report for someone** opens the report window, with **On behalf of (optional)**.
- **Activity log**: who did what about reports, newest first (a report filed or closed, an email
  that was sent or could not be sent).

Admins also find a short summary with **Open improvements** on the **Admin** screen.

On the **Admin** screen, **Server logs** has **Download logs**: a text file with the most recent
technical messages of Halley's server, for when someone helping you asks for the logs. Keys and
tokens are blanked out, but names, email addresses and report text can be in it, so share it with
care.

## Common questions

**I do not see "Report a problem or suggest an improvement" in my menu.** Then it is not switched
on for your Halley. Tell the person who looks after Halley for your church in the usual way.

**Is my report public?** No. It stays on your church's own Halley. You, and the editors and admins
there, can read it.

**Does a report change the church website?** No. Reports are about the Halley app. For the
website, ask in a draft.

**Will Halley fix what I reported by itself?** No. The editors and admins read the report and may
answer in its conversation; changes to Halley come with an update of Halley.

**Where do I see an answer to my report?** Open it under **My reports** in the account menu. The
answer is under **Conversation**.

**Can I take a picture of the screen on my phone?** Phones generally cannot capture the screen
from inside the app. Take a screenshot the way your phone does it and attach it with
**Choose a picture**.

**I closed a report by mistake.** You can still add a message to it; an editor or admin will see
it there. Or send a new report.

**What happened to the improved version and "What changed"?** They were removed from Halley.
Reports are what is left of that part of the app.

## Technical notes (only for users who ask)

- Reporting is switched on by the installer with `HALLEY_IMPROVEMENTS=reports` (default `off`).
- The app asks whether reporting is on about every 45 seconds while the tab is visible, and again
  when you return to it.
