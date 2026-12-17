---
topic: halley-help
title: Getting help with Halley itself
summary: The Help button, goals and step-by-step help, what Help checks and tries, asking a person, the "That didn't work" card and its code, greyed-out buttons, My help, and Help cases.
reviewed: 0e91582
sources:
  - packages/web/src/help/TicketStub.tsx
  - packages/web/src/help/sheet/undo.ts
  - packages/web/src/help/sheet/status-line.ts
  - packages/web/src/help/ThatDidntWork.tsx
  - packages/web/src/help/replay/OwnReplay.tsx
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
  - packages/web/src/help/sheet/TellSomeone.tsx
  - packages/web/src/help/help-fallback.ts
  - packages/control-plane/src/help/repairs.ts
  - packages/control-plane/src/help/agent.ts
  - packages/shared/src/help-goals.ts
  - packages/web/src/help/Alongside.tsx
  - packages/web/src/help/brain/alongside.ts
  - packages/web/src/help/brain/clarify.ts
  - packages/web/src/help/agent/agent-brain.ts
  - packages/web/src/help/ghost/GhostHand.tsx
  - packages/web/src/help/ghost/narrate.ts
  - packages/web/src/help/rescue.ts
  - packages/web/src/help/cache.ts
  - packages/web/src/help/prepare.ts
  - packages/web/src/components/MobileChatCard.tsx
---

# Getting help with Halley itself

![The Help sheet open over the dashboard, its top line saying "Looking at: what you were doing": a guess at the goal ("It looks like you're trying to start a new draft. Right?") with small pictures of three goals, No, something else, I'm not sure, then one quiet row (Ask a person, I'll do it myself, What I know so far) and Show me how to do something; nothing has gone wrong yet, so there is nothing to send. The green Help tab is on the left edge](images/help-sheet.jpg)

Halley Help is for when Halley itself gets in your way: something didn't work, a button is greyed
out, or you can't find how to do something. It is about the Halley app, not about the church
website. To change the website, ask in a draft as usual. Help never changes the website.

## The Help button

**Help** is a small green tab on the left edge of every screen: the dashboard, the editor, the
sign-in screen and the screens that appear when something fails. It is always in the same place.
When the tab sits over something on the page, it tucks away to a small *?* on the edge, so it
doesn't cover what you are reading; it is still the Help tab, and it grows back when you point at
it or when nothing is underneath.
Tap it and Help slides up from the bottom of the screen. Your screen stays where it was underneath;
close Help (the cross, top right, **Close Help**) and you are back where you were.

The account menu (your initials) also has **Get help**, and in a draft it is under the three dots
(**More draft actions**) on a computer and in the draft menu on a phone.

## How Help asks

Help asks one thing at a time, on a big card with two to four big answers to tap. It starts from
what it already knows, so the first card is often a guess, with **No, something else** next to it.
The card's own answers come first. Under them, only what fits the moment:

- **I'm not sure**: a real answer on every card that asks you something. Help carries on without
  it. Cards that only tell you something (for example *That fixed it.* or *Let's try this.*) don't
  have it; where you could go on past them, they have **Skip this** instead (with an arrow, not a
  tick: skipping isn't something you tried). A card that offers to ask a person itself doesn't
  repeat **Ask … now** in its bottom row, and neither does a card whose waiting box already offers
  **Email … now**.
- **More**: the detail behind a one-line card.
- **Send it**: only when something went wrong and nothing has been sent yet. On the first card it
  sits beside **Walk me through it**, which goes on with Help instead. When Help is showing you how
  to do something, or answering about a greyed-out button, there is nothing to send, so there is no
  **Send it**.
- Once your problem has gone to the developer, the card says **Sent to …** (the developer) with a
  tick, and **See what I sent** shows **Here's what I sent.**, what the developer got, and *Anything to
add?* with **That's all** and **Add something**.
- One small row at the bottom: **Ask … now** (for example *Ask Joy now*;
  **Ask a person (on the Help board)** when nobody is set up), **I'll do it myself** (closes Help; the next step stays on the screen) and
  **What I know so far** (see below).
- **Type or say it instead** on question cards: write (or say, where the phone allows it) a few
  words, then **Use these words**. Help reads your own words back as a card ("So: “…”. Right?"),
  sometimes with a quiet line under them saying how it will look at it. It never turns into a chat.
- **Show me how to do something** on the first card when nothing has gone wrong.

Cards that end something (*That fixed it.*, *It's on Joy's Help board.*, the receipt after sending, a greyed-out
button's answer, *Restart your draft's preview?*) show only their own answers.

The line at the top says what Help is looking at and where your report is, for example *Looking at:
publishing*, *Trying: your draft's preview*, *One question first*, *Ready to send*, *Sending to the
developer in 8 s*, *Told the developer about publishing*, just the topic for a "hard to find" note
(its card already says *Noted. This stays in Halley…*) or *Taken back: nothing was sent*. It never says a report went before it has, once
something worked (*That fixed it.*) it no longer says *Trying*, and under *It's on Joy's Help
board.* it says nothing more.
**What I know so far** lists what Halley already saw (which screen you were on, your device, what
failed and when), with your code underneath. Tap **Not right** next to anything that is wrong.

When Help knows the problem (for example a publish that stopped, or a picture that didn't upload)
it takes the short way: **That didn't work. I've told …** (the developer), then
**Here's what you can do now.** with things to try, or **Walk me through it** for the whole walk.
If Help can't tell what you were hoping to do, it asks that one question first (*One thing first,
so the report is complete: what were you hoping to do?*); nothing is sent until you answer (or tap
**I'm not sure**), and meanwhile the card says *I'll tell … once you've answered*. After
When you are stuck and tap **Send it** without having said what you were hoping to do, the card shows
only that question; *Noted* and your code come after you answer (or tap **I'm not sure**). After
**Didn't work** beside the assistant, the quick card asks what didn't work (**It changed the wrong
thing**, **It changed nothing**, **It said it couldn't**). It asks only while the 10-second countdown runs;
your answer goes with the report when the countdown ends (answering doesn't send it sooner).
On a phone, Help always starts this way after something failed. Otherwise it walks through what you
were hoping to do, what happened, a quick check, what it found, and something to try.

Admins can set how messages name the developer (see "For admins" below); by default they say
"the developer".

Help has a small AI of its own, with its own small daily allowance (separate from the
assistant's). It runs on whichever AI service your Halley is set up with; admins can choose its
model. It only ever answers with cards like these. When it is not available, or has used
today's allowance, Help carries on with its own set questions: the cards may be less specific, but
Help keeps working. Help never changes the website.

Help also walks alongside you: it can guess your goal, show you the next button, try safe fixes
and hand you to a person. See the help topic on Help step by step.

## The quick check

![Help's quick check after "Publishing didn't finish": You didn't break anything, one sentence first (it couldn't see why yet; the goal card waits while a failure shows), then the chain behind Show me with each part's state and timing (parts with nothing to check are grey), and the notes from the device underneath](images/help-lights.jpg)

Help checks your phone, Halley's server, your draft, its preview, the assistant, email and GitHub,
each for at most 2 seconds. It says what it found in one sentence first, for example *Your phone
and the server are fine; your draft's preview stopped.* **Show me** opens the whole chain with each
part's state and how long it took; **Check again** runs it again.

When Help opened because something just failed, or you told it something stopped, the sentence names
that first, for example *Publishing didn't go through.* (unless the card's own first line already
says what failed). If everything Help can check answers now, it says
so honestly: *Your phone is fine, and everything I can check answers now, so I couldn't see why
yet.* When something stopped without a request failing (a screen that crashed), it says *Your phone
and Halley's server answer now, so I couldn't see why yet.*, never that everything is fine. On a
computer it says *This computer* (on a tablet *Your tablet*) instead of *Your phone*. It
mentions other people's trouble in the last hour only when they had the same kind of problem. It
never shows only green next to something that failed: **Show me** lists the step that
failed at the top, with the time. A part that didn't answer within
2 seconds is shown as **no answer in 2 seconds**, which is not the same as not working. When
Halley's server isn't answering, Help says so and tells you what your device saw: when Halley last
answered, recent failures, when the connection dropped. It also says if it can't keep notes on your
device (for example in a private browsing window, or when the device's storage is full), and if the
device cleared its earlier notes; your case then says the trail is partial. Help's notes can't be switched off; if Help stops
keeping them to keep your device quick, it says *I stopped keeping notes to keep this device quick,
so I only know about the last few minutes.*

If the assistant has done its work for today, Help says when it comes back, for example
*The assistant has done its work for today; it comes back at 7pm.*

## When something fails: the "That didn't work" card

When a screen fails, Halley shows a calm card instead of an error:
**That didn't work.** **You didn't break anything.** and what is safe (**Your work is saved.**
only when Halley knows it is; otherwise **Everything Halley had already saved is safe.**). It has:

- **Try again**: tries once more. If it fails twice, **Get help** becomes the big button.
- **Get help**: opens Help, already knowing what failed.
- **Carry on** (or **Carry on from my drafts**, **Back to dashboard**): leave it and go on.
- **Your code**, for example *HLP-7K2Q-M4XA*, on Help's ticket stub (the same green stub
  as on the receipt, in My help and on the help page).

When Halley could not load at all, the card also says it will try again by itself and when.

## Your reference code

Every problem gets one short code, made on your device the moment it happened, so it works even
without a connection. Read it out to whoever helps you; they can find the same case in Halley. The
code avoids letters and numbers that are easy to mix up (there is no O, 0, I or 1), and Halley
notices if a character was misheard.

## Sending, and what is sent

When Help opened from something that failed, the case is filed straight away; when you are stuck,
after your first answer. Later answers are added to it. Before sending, Help shows
**Here's what I'll send** in plain words for you to check (**Send it** or **Change something**).
**Send it** shows **Thank you. That's really helpful.**, *Sent. The developer has it.* (or the
name an admin set), your code once on Help's ticket stub (a small ticket with *Halley Help* on
one side and your code on the other), *You'll see it move in My help.*, and **Open My help**. The
same ticket stub, smaller, sits on **Here's what I'll send**, on each case in **My help** and at the
top of a case's page.

Your case keeps your answers and words, what your device noticed in the last minutes (screens,
which buttons were tapped, which requests failed, not what you typed into pages), a replay of what
was on your screen, and the result of the quick check. Halley adds its own server notes for the same moment. All of that stays in your
church's Halley. The developer gets a careful, nameless version on GitHub: no names, email
addresses or words. The help topic "After you send" explains what is sent, the steps up to
**Changed, try again**, and the Help board.

When Help says what it found, **Want to see what happened?** under the card shows up to five small
pictures of your last steps, each in words (*You pressed Publish.*), with a big red arrow and
*This is where Halley stopped. Not you.* at the step that failed. Help's own steps are left out.
It is made on your device, so it works even when Halley's server doesn't answer. Once the case is
filed, **See the full replay** opens the case in **My help** at its replay.

If Halley's server can't be reached, Help says *Halley's server didn't answer. I'll send this when
it's back.* and keeps it on your device until it can, with **Tell someone now** (**Email …**,
**Copy report**, which also shows the text it copied) and a note of what is waiting and
when it goes. Once a report that waited has gone, a note at the bottom of the screen (clear of the
page's buttons; tap it to close it) says where it went, for example *Sent. Your report from 23:59 (HLP-…) reached the developer.*, or for a note that
stays in Halley *Saved. Your note from 23:59 (HLP-…) is in Halley for Joy. It didn't go to the
developer.* It goes by itself after a few seconds. A report that waited on your phone because
Halley itself was failing always goes to the developer. When Help's AI is
really away, the top of the sheet says **Simple mode: the assistant is resting. I can still help and send this.**
If Help itself stops on a screen, it says **Help stopped on this screen.** with your code,
**Reload the page** and **Open the help page** (Halley's help page, with the same code), and notes on
your report where Help stopped. Help is built so that it can't make Halley's own screens fail: if one of its parts goes
wrong, that part is skipped quietly and the **Help** tab stays. The help topic "When Halley is down" explains the help page you see when Halley won't
open at all, the waiting tray, the office log and the practice switch.

## Greyed-out buttons explain themselves

Tap (or press and hold) a greyed-out button and Help opens with a one-line answer taken from these
help pages, before any question. For example, **Publish to Live Site** with nothing to publish:
*There are no changes to publish yet. Make a change and it will light up.* Tap **Thanks, that's it**
to close, **Show me where** to close Help and see a green outline round the thing to use (for
**New edit**, the box for the title), or **It still seems wrong** to go on. Nothing is sent and
nothing is kept: a greyed-out button isn't a problem to report, so it doesn't appear in **My help**
or on the Help board unless you tap **It still seems wrong**. This works for **Publish to Live Site**, **New edit**,
**Get latest**, **Undo**, **Add**, **Create page**, **Retry writing content** and **Start editing**.

## "This isn't working" and "That didn't work"

- Press and hold any button for a moment: **This isn't working** appears. Tap it and Help opens
  about that button (it notes which one).
- A small **That didn't work** button sits in the publish window next to **Publish to Live Site**,
  at the bottom of the **Add** menu (for uploads), by the assistant's box (on a phone it is shorter,
  **Didn't work**, and sits on the far side of **Add**, away from the send button), and on Halley's
  red notices in the editor. It marks the moment and opens Help (with the same code the publish
  window's card showed, if it showed one). For about ten seconds Help shows *Sending to … in … s.
  Tapped it by mistake?* with **Undo**, and the card says *I'll tell … in … s*; nothing leaves your
  phone until then.
  **Undo** shows **Taken back. Nothing was sent.**: Halley keeps only a quiet note that it happened
  (on the Help board under **Where people get stuck**), and **Carry on** closes Help.
- When something you just did fails (for example publishing), the **Help** tab and the
  **That didn't work** button beside it pulse gently (with reduced motion, a still ring instead).
  Nothing opens by itself; tap one if you want help. When the tab sits over the page it stays a
  small **?**, pulsing too, so it never covers a button. Something new in **My help** shows as a
  small dot on the tab, and the first Help card says *Something new in My help.* with **Open My help**.

## When things look fiddly

If you tap the same thing again and again, undo several times in a row, go back and forth between
two screens, tap a greyed-out button twice, or ask the assistant the same thing three times, the
**Help** tab pulses gently and says **Looks fiddly. Want a hand?** Nothing pops up; tap it if you
like. Halley also keeps a quiet, anonymous count of where people get stuck, so the screens can be
made clearer. Stepping through a replay, and working on the Help board, case pages and the admin
screens, never count as struggling.

When you come back to the dashboard and one of your drafts has changes that were never published,
Help may ask once: *You were working on "…". Pick up where you left off?* with **Open it** and
**Not now**. It asks once per draft.

## My help

**My help** in the account menu lists everything you asked Help about, newest first, each with its
code and where it is, in one line of words (for example *Sent to the developer. You'll see here when
it moves.*) with seven dots under it. The steps are **Received**, **Understood**,
**Sent to the developer**, **Being worked on**, **Changed**, **Changed, try again** and
**You've been told**. When the developer wrote one sentence about what changed, it sits under that
line once you have been told. A case with news shows **Something new**. A case from a rehearsal (an admin
was breaking Halley on purpose) is marked *Practice: a rehearsal, nothing was really down*.

If you open Help again in the same sitting (within half an hour), what you tell it joins the case
you already have, so it keeps one code. Open one to see what was sent, where it is and its conversation;
**Send message** adds to it. **What happened (replay)** on the case shows the pictures of your steps
(a case the office logged or an email made has no device, so it has no replay, nor does a case
whose device sent no steps); **What Help noted** is left out when Help noted nothing;
**Watch it** steps through the whole replay (the help topic "After you send" explains it).

## For editors and admins: Help cases

Editors and admins have **Help cases** in the account menu. It opens the **Help board** (see the
help topic "After you send"), then everyone's cases and **Where people get stuck** (the quiet
counts, including stuck moments still open and steps people took a long time to find while Help
showed them how). To file for a person who phoned or emailed in, use the office log
(**Open the office log** on the board). It gets its own code.

Cases where someone asked for a person come first, marked **Asked for a person · …** with the
person's name. Opening someone else's case shows **What they saw in Help** (the goal card and the
last card, its buttons listed as words after *Choices:*; only helpers see it, the person's own case doesn't show Help's old cards), what Help already tried, and, when it asked, what the person thinks happened beside what
the evidence shows. With the person on the phone, **Help them now** gives the next thing to say, one
line at a time; ask them to say when each step is done. Steps their device already sent are ticked. When Help didn't know their goal,
it starts with *Ask them which of these they were trying to do:* and the same choices Help shows
them.

Admins also find **Halley Help** on the **Admin** screen, with **Open the Help board** and the
settings: Help's own small daily AI allowance (separate from the editing allowance), the name
messages use for the developer, where help issues go on GitHub, and the people **Ask … now** hands
problems to (**Add a person**, with who they are and their **Email**; they are shown in the order
you list them). Help's notes on people's devices are always on. **Save Help settings** keeps
them. The same section has the office card
and **Practice: break it on purpose** (see "When Halley is down"). On a case, admins
see Halley's notes arrive while someone tries it while Help watches (Help's own requests counted
on one *+N Help lines* line), and then what Help saw
(*Watched: it went through.* or *Watched: it failed again.*).

## Common questions

**Where is the Help button?** On the left edge of every screen, a green tab that says Help (or a
small *?* when it has tucked away over the page). On the sign-in screen too.

**Is what I send public?** No. It stays on your church's own Halley; you, and the editors and
admins there, can read it. The developer gets a nameless version on GitHub, without your name,
email address or words.

**Did I break something?** Almost never. When Help can tell, it says so: "You didn't break
anything."

**What is the code for?** It names the problem. Read it out if you phone someone about it; they can
find it in Halley.

**Why does it say "no answer in 2 seconds"?** That part of Halley was slow to answer the check. It
may still be working; try **Check again** in a moment.

**I closed Help by mistake. Is it lost?** No. What Help filed is under **My help**.

**Can Help fix the website for me?** No. Help is the help desk, not the editor. It shows you the
button to press, and can put a request in the assistant box for you to send.

**I stopped half way. Can I carry on later?** Yes. Tap **Not now** on the goal card; the goal waits
as a badge next to Help while this page stays open (not on another device, and not after you close
it). Pressing **Help** then offers
**Carry on with: …** or **Something new**.

**Can I talk to a person?** Yes, **Ask … now** is on every card (or **Email … now**, when something
is waiting to send).

**Where did "Report a problem" and "My reports" go?** Halley Help replaced them. Earlier reports
are under **My help**, each with a code.

## Technical notes (only for users who ask)

- Help cases are written to a file on the server first, then to Halley's database.
- The quick check uses one read-only check per part, each limited to 2 seconds.
- The "people get stuck here" notes hold only the kind of struggle, the screen and the button's
  name, never what you typed.
