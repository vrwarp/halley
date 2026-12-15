---
topic: halley-help
title: Getting help with Halley itself
summary: The Help button, what Help asks and checks, the "That didn't work" card and its code, greyed-out buttons, My help and its stages, and Help cases for editors and admins.
reviewed: 73c9d55
sources:
  - packages/web/src/help/HelpProvider.tsx
  - packages/web/src/help/sheet/HelpSheet.tsx
  - packages/web/src/help/sheet/LightsView.tsx
  - packages/web/src/help/lights/lights.ts
  - packages/web/src/help/brain/cards.ts
  - packages/web/src/help/brain/situations.ts
  - packages/web/src/help/brain/disabled.ts
  - packages/web/src/help/error-card/ErrorCard.tsx
  - packages/web/src/help/ThatDidntWork.tsx
  - packages/web/src/help/pages/HelpPages.tsx
  - packages/web/src/help/nudge.ts
  - packages/web/src/help/tray.ts
  - packages/web/src/help/gestures/struggle.ts
  - packages/web/src/help/gestures/press.ts
  - packages/web/src/components/ErrorBoundary.tsx
  - packages/web/src/components/AccountMenu.tsx
  - packages/web/src/pages/AdminPage.tsx
  - packages/shared/src/help-api.ts
  - packages/control-plane/src/routes/help.ts
---

# Getting help with Halley itself

![The Help sheet open over the dashboard: the question "What were you hoping to do?" with four big answers, I'm not sure, Send now and Tell me more, and the green Help tab on the left edge](images/help-sheet.jpg)

Halley Help is for when Halley itself gets in your way: something didn't work, a button is greyed
out, or you can't find how to do something. It is about the Halley app, not about the church
website. To change the website, ask in a draft as usual. Help never changes the website.

## The Help button

**Help** is a small green tab on the left edge of every screen: the dashboard, the editor, the
sign-in screen and the screens that appear when something fails. It is always in the same place.
Tap it and Help slides up from the bottom of the screen. Your screen stays where it was underneath;
close Help (the cross, top right, **Close Help**) and you are back where you were.

The account menu (your initials) also has **Get help**, and in a draft it is under the three dots
(**More draft actions**) on a computer and in the draft menu on a phone.

## How Help asks

Help asks one thing at a time, on a big card with two to four big answers to tap. It starts from
what it already knows, so the first card is often a guess, with **No, something else** next to it.
Every card also has:

- **I'm not sure**: a real answer. Help carries on without it.
- **More**: the detail behind a one-line card.
- **Send now** and **Tell me more**: send what Help has so far, or go on. On the first card these
  read **Send it** and **Walk me through it**.
- **Skip, just send it**: stop answering and send.
- **Type or say it instead** on question cards: write (or say, where the phone allows it) a few
  words, then **Use these words**. Help reads them back as a card ("So: … Right?") for you to
  confirm. It never turns into a chat.

The line at the top shows where you are: Gathering, Understanding, Helping, Sending.
**What I know so far** lists what Halley already saw (which screen you were on, your device, what
failed and when). Tap **Not right** next to anything that is wrong.

When Help knows the problem (for example a publish that stopped, or a picture that didn't upload)
it takes the short way: **That didn't work. I've told …** (the developer), then
**Here's what you can do now.** with things to try. Otherwise it walks through what you were
hoping to do, what happened, a quick check, what it found, and something to try.

Admins can set how messages name the developer (see "For admins" below); by default they say
"the developer".

## The quick check

![Help's quick check after "Publishing didn't finish": one sentence first, then the chain behind Show me with each part's state and timing, and the notes from the device underneath](images/help-lights.jpg)

Help checks your phone, Halley's server, your draft, its preview, the assistant, email and GitHub,
each for at most 2 seconds. It says what it found in one sentence first, for example *Your phone
and the server are fine; your draft's preview stopped.* **Show me** opens the whole chain with each
part's state and how long it took; **Check again** runs it again. A part that didn't answer within
2 seconds is shown as **no answer in 2 seconds**, which is not the same as not working. When
Halley's server isn't answering, Help says so and tells you what your device saw: when Halley last
answered, recent failures, when the connection dropped. It also says if it can't keep notes on your
device (for example in a private browsing window).

If the assistant has done its work for today, Help says when it comes back, for example
*The assistant has done its work for today; it comes back at 7pm.*

## When something fails: the "That didn't work" card

When a screen fails, Halley shows a calm card instead of an error:
**That didn't work.** **You didn't break anything.** and what is safe (**Your work is saved.**
only when Halley knows it is; otherwise **Everything Halley had already saved is safe.**). It has:

- **Try again**: tries once more. If it fails twice, **Get help** becomes the big button.
- **Get help**: opens Help, already knowing what failed.
- **Carry on** (or **Carry on from my drafts**, **Back to dashboard**): leave it and go on.
- **Your reference code**, for example *HLP-7K2Q-M4XA*.

When Halley could not load at all, the card also says it will try again by itself and when.

## Your reference code

Every problem gets one short code, made on your device the moment it happened, so it works even
without a connection. Read it out to whoever helps you; they can find the same case in Halley. The
code avoids letters and numbers that are easy to mix up (there is no O, 0, I or 1), and Halley
notices if a character was misheard.

## Sending, and what is sent

When Help opened from something that failed, the case is filed straight away; when you are stuck,
after your first answer. Later answers are added to it. **Send now** (or **Skip, just send it**)
shows **Sent. Your code is …** with the code, and **Open My help**.

What is sent stays inside your church's Halley: your answers and words, what your device noticed in
the last minutes (screens, which buttons were tapped, which requests failed, not what you typed into
pages), and the result of the quick check. Halley adds its own server notes for the same moment.

If Halley's server can't be reached, Help says *Halley's server didn't answer. I'll send this when
it's back.* and keeps it on your device until it can.

## Greyed-out buttons explain themselves

Tap (or press and hold) a greyed-out button and Help opens with a one-line answer taken from these
help pages, before any question. For example, **Publish to Live Site** with nothing to publish:
*There are no changes to publish yet. Make a change and it will light up.* Tap **Thanks, that's it**
to close, or **It still seems wrong** to go on. This works for **Publish to Live Site**, **New edit**,
**Get latest**, **Undo**, **Add**, **Create page**, **Retry writing content** and **Start editing**.

## "This isn't working" and "That didn't work"

- Press and hold any button for a moment: **This isn't working** appears. Tap it and Help opens
  about that button (it notes which one).
- A small **That didn't work** button sits in the publish window next to **Publish to Live Site**,
  at the bottom of the **Add** menu (for uploads), next to the send button on a computer, and on
  Halley's red notices in the editor. It marks the moment and opens Help.

## When things look fiddly

If you tap the same thing again and again, undo several times in a row, go back and forth between
two screens, tap a greyed-out button twice, or ask the assistant the same thing three times, the
**Help** tab pulses gently and says **Looks fiddly. Want a hand?** Nothing pops up; tap it if you
like. Halley also keeps a quiet, anonymous count of where people get stuck, so the screens can be
made clearer.

When you come back to the dashboard and one of your drafts has changes that were never published,
Help may ask once: *You were working on "…". Pick up where you left off?* with **Open it** and
**Not now**. It asks once per draft.

## My help

**My help** in the account menu lists everything you asked Help about, newest first, each with its
code and where it is: **Received**, **Understood**, **Sent to the developer**, **Being worked on**,
**Fixed**, **You've been told**. A new case shows **Received**. Open one to see what was sent and
its conversation; **Send message** adds to it.

## For editors and admins: Help cases

Editors and admins have **Help cases** in the account menu: everyone's cases, **Where people get
stuck** (the quiet counts), and **File help for someone**, for a person who phoned or emailed in
(with **The email it came in with (optional)** to attach their email). It gets its own code.

Admins also find **Halley Help** on the **Admin** screen, with **Open help cases** and two settings:
Help's own small daily AI allowance (separate from the editing allowance) and the name messages
use for the developer. **Save Help settings** keeps them.

## Common questions

**Where is the Help button?** On the left edge of every screen, a green tab that says Help. On the
sign-in screen too.

**Is what I send public?** No. It stays on your church's own Halley. You, and the editors and
admins there, can read it.

**Did I break something?** Almost never. When Help can tell, it says so: "You didn't break
anything."

**What is the code for?** It names the problem. Read it out if you phone someone about it; they can
find it in Halley.

**Why does it say "no answer in 2 seconds"?** That part of Halley was slow to answer the check. It
may still be working; try **Check again** in a moment.

**I closed Help by mistake. Is it lost?** No. What Help filed is under **My help**.

**Can Help fix the website for me?** No. Help is the help desk, not the editor. It tells you what
to try and where.

**Where did "Report a problem" and "My reports" go?** Halley Help replaced them. Earlier reports
are under **My help**, each with a code.

## Technical notes (only for users who ask)

- Help cases are written to a file on the server first, then to Halley's database.
- The quick check uses one read-only check per part, each limited to 2 seconds.
- The "people get stuck here" notes hold only the kind of struggle, the screen and the button's
  name, never what you typed.
