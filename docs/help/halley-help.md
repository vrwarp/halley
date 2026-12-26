---
topic: halley-help
title: Getting help with Halley itself
summary: Opening Help, how Help answers and Restart my draft, sending a report and your code, the chat's Get help card, the "That didn't work" card, grayed-out buttons, My help, and the Help board.
reviewed: 0d6a47f
sources:
  - packages/web/src/help/HelpProvider.tsx
  - packages/web/src/help/sheet/HelpSheet.tsx
  - packages/web/src/help/disabled.ts
  - packages/web/src/help/situation.ts
  - packages/web/src/help/error-card/ErrorCard.tsx
  - packages/web/src/help/error-card/words.ts
  - packages/web/src/help/pages/HelpPages.tsx
  - packages/web/src/components/OpenHelpCard.tsx
  - packages/web/src/components/TranscriptBlocks.tsx
  - packages/web/src/components/MobileChatCard.tsx
  - packages/web/src/components/ErrorBoundary.tsx
  - packages/web/src/components/AccountMenu.tsx
  - packages/web/src/pages/EditorPage.tsx
  - packages/web/src/pages/AdminPage.tsx
  - packages/shared/src/help-api.ts
  - packages/shared/src/help-agent.ts
  - packages/control-plane/src/routes/help.ts
  - packages/control-plane/src/help/repairs.ts
  - packages/control-plane/src/help/agent.ts
  - packages/workspace-runner/src/user-frustrated-skill.ts
---

# Getting help with Halley itself

Halley Help is for when Halley itself gets in your way: something didn't work, a button is grayed
out, or you can't find how to do something. It is about the Halley app, not about the church
website. To change the website, ask in a draft as usual. Help never changes the website.

## Opening Help

There are three ways in:

- **Help** in the account menu (your initials, top right of the dashboard). In a draft it is under
  the three dots (**More actions**) on a computer and in the draft menu on a phone, with the line
  **With Halley itself, not the website**.
- **Get help** on a "That didn't work" card (see below). Help then already knows what failed.
- **Get help** on a card in the chat (see "When the assistant offers Help" below).

There is no Help tab on the edge of the screen. Help slides up from the bottom of the screen and
your screen stays where it was underneath; close it (the X, top right, **Close Help**) and you
are back where you were.

Closing Help doesn't end it. When Help tells you to do something, close it, do the step, and open
**Help** from the menu again: it carries on where you left off, with the same code and what you
already said, for half an hour. **Start over** at the top of Help begins a fresh one. Help starts
fresh by itself once your report has been sent, and when you open it from an error card or from the
assistant's **Get help** card (that is a new problem).

## How Help answers

When Help opens, Halley keeps a note of what just happened on your device (which screens you were
on, which requests failed, not what you typed into pages) and Help says **Looking at what happened…**
while its AI looks. Help also knows which screen you are on (the dashboard, a draft…), so for a "how
do I…" question it starts from there: the first step or two, with each button's name and where it
is. Then it shows one card:

- one short line, sometimes with a sentence or two under it;
- up to four buttons to tap. A button can ask Help a follow-up, restart your draft (see below),
  send a report to the developer, or close Help;
- **Type a reply instead**: a box to write your answer in your own words, then **Reply**. Help reads
  it and answers with a new card. It never turns into a long chat.

![Halley Help open over the dashboard: the card's line at the top, three answer buttons (Restart my draft, Tell the developer, Not now), the reply box with Reply, and Your code at the bottom](images/help-sheet.jpg)

Help's AI has its own small daily allowance (separate from the assistant's) and runs on whichever
AI service your Halley is set up with; admins can choose its model. It only ever answers with
cards, and it can only look at Halley (its health checks, these help pages, and what you asked
the assistant), never change it.

### Restart my draft

When your draft or its preview seems stuck, Help may offer **Restart my draft**. One tap restarts
it right away; while it runs, Help says *Restart my draft…*. Then it says in one line how it
went—for example, *Restart my draft: fixed it.*, *Restart my draft: tried; it didn't help.*, or
*Restart my draft: it was already working, so that changed nothing Halley can see.*—and asks
what to do next.

Outside a draft (on the dashboard, say) there is nothing to restart, and it says
*Restart my draft: not possible here.* It runs at most once for each problem, and it is skipped when
the part of Halley that runs drafts isn't ready (restarting one draft couldn't help then). Your
saved work is kept.

### When Help's AI is not available

If you are not signed in, Halley has no AI set up, Help's allowance for today is used, or the AI
doesn't answer, Help shows a plain form instead: **What happened?**, a box for your words, and
**Send**. A report can always go.

## Sending a report

When a card offers to tell the developer, or from the plain form, **Send** files a report. Help
then says **Sent. You'll see it in My help.** with **Open My help** and **Close**. The report keeps
what Help's card said and what you answered or typed, what your device noticed in the last
minutes, and a replay of what was on your screen. Halley adds its own server notes for the same
moment. All of that stays in your church's Halley. The developer gets a nameless version on
GitHub: names, email addresses, and what you typed are left out (the `help-feedback` topic
explains it).

If Halley's server can't be reached, Help says **Halley's server didn't answer. Try again.** with a
**Try again** button that sends it again (or, when the server is out of space, *Halley's server is
out of space right now. Try again in a little while.*). Nothing is kept on your device to send
later.

If Help itself stops on a screen, it says **Help stopped on this screen.** with **Reload the page**
and **Close**.

## Your reference code

At the bottom of the Help sheet, **Your code:** shows a short code, for example *HLP-7K2Q-M4XA*,
made on your device the moment Help opened (or the moment something failed), so it works even
without a connection. Read it aloud to whoever helps you; they can find the same case in Halley. The
code avoids letters and numbers that are easy to mix up (there is no O, 0, I, or 1), and Halley
notices if a character was misheard.

## When the assistant offers Help

When you tell the assistant in a draft that Halley itself isn't working (an error, nothing
happening, changes not saving, being signed out), it may answer kindly with a next step, and a card
appears under its reply: **Want to tell the developer? Help will collect what happened.** with
**Get help**. Tapping it opens Help, which already knows what the assistant understood went wrong.
The card stays with that reply when you come back to the draft later. The assistant offers it at
most once in a conversation, and not when you are only asking how something works (then it answers
from these help pages).

## When something fails: the "That didn't work" card

When a screen fails, Halley shows a calm card instead of an error. It reads **That didn't work.**
and **You didn't break anything.**, followed by what is safe (**Everything Halley had already saved
is safe.**). It has:

- **Try again**: tries once more. If it fails twice, **Get help** becomes the big button.
- **Get help**: opens Help, already knowing what failed.
- **Keep working** (or **Back to drafts**, **Back to dashboard**): leave it and go on.
- **Your code**, for example *HLP-7K2Q-M4XA*.

When Halley could not load at all, the card also says it will try again by itself and when.

## Grayed-out buttons explain themselves

Tap a grayed-out button and a small note appears beside it with a one-line answer taken from these
help pages, and the page it comes from (*From the help page "…."*). For example, **Publish to live
site** with nothing to publish: *There are no changes to publish yet. Make a change and it will
light up.* Tap anywhere else, the X, or Esc to close it. Nothing is sent and nothing is
kept. This works for **Publish to live site**, **New edit**, **Get latest**, **Undo**, **Add**,
**Create page**, **Try writing content again**, and **Start editing**.

## My help

**My help** in the account menu lists everything you sent to Help, newest first, each with its
code and where it is, in one line (for example *Sent to the developer.*, or *This is fixed now.
Thank you for telling us.* once the developer has closed it). A case with news shows
**Something new**. While you have not opened it, an amber dot also shows on your initials at the
top right of the dashboard, and beside **My help** in the account menu (tooltip **Something new**),
so you know without going to look. Opening that case clears the mark and the dot. The **Get help**
button at the top of **My help** opens Help.

Open a case to see what happened, where it is, and **What Help noted** (what you typed or chose in
Help, and **Restart my draft** if it ran). **What happened (replay)** shows the pictures of your
steps (a case made from an email has no device, so it has no replay, nor does a case whose device
sent no steps).

## For editors and admins: the Help board

Editors and admins have a **Help board** button at the top of **My help**, beside **Get help**.
Contributors do not see it. It opens the **Help board**: one line about whether Halley is
answering, and every report, newest first, with its GitHub issue (see the `help-feedback` topic).

Admins also find the **Help board** and **Help settings** on the **Admin** screen under the
**Help** tab, with **Save Help settings** to keep changes. See the `help-feedback` topic for the
full list of settings.

## Common questions

**Where is the Help button?** In the account menu (your initials), and in a draft under the three
dots or the draft menu. There is no tab on the edge of the screen anymore.

**Is what I send public?** No. It stays on your church's own Halley; you, and the editors and
admins there, can read it. The developer gets a nameless version on GitHub, without your name,
email address, or words.

**Did I break something?** Almost never. When Halley can tell, it says so: "You didn't break
anything."

**What is the code for?** It names the problem. Read it aloud if you call someone about it; they can
find it in Halley.

**Help only shows "What happened?". Is it broken?** No. Help's AI isn't available right now (or you
are signed out), so Help shows a simple form instead. Your report still goes to the developer.

**I closed Help by mistake. Is it lost?** No. Open **Help** from the menu again within half an hour
and it carries on where you were. Reports you sent are under **My help**.

**Can Help fix the website for me?** No. Help is the help desk, not the editor. It can restart your
draft, and it tells the developer.

**Where did "Report a problem" and "My reports" go?** Halley Help replaced them. Earlier reports
are under **My help**, each with a code.

## Technical notes (only for users who ask)

- Help cases are written to a file on the server first, then to Halley's database.
- Help's AI answers through a fixed card format and only has read-only checks; anything else it
  asks for is refused.
- The assistant's chat card comes from its `user_frustrated` tool; the summary it writes goes to
  Help with the case.
