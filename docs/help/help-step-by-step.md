---
topic: help-step-by-step
title: Help step by step: goals, fixes and a person
summary: How Help guesses your goal and shows the next button, Not now and the goal badge, safe fixes like restarting the preview, watching you try, and asking a person.
reviewed: 1154a43
sources:
  - packages/shared/src/help-goals.ts
  - packages/shared/src/help-api.ts
  - packages/web/src/help/Alongside.tsx
  - packages/web/src/help/HelpProvider.tsx
  - packages/web/src/help/sheet/HelpSheet.tsx
  - packages/web/src/help/brain/alongside.ts
  - packages/web/src/help/brain/clarify.ts
  - packages/web/src/help/brain/situations.ts
  - packages/web/src/help/engine/engine.ts
  - packages/web/src/help/agent/agent-brain.ts
  - packages/web/src/help/ghost/GhostHand.tsx
  - packages/web/src/help/ghost/narrate.ts
  - packages/web/src/help/rescue.ts
  - packages/web/src/help/cache.ts
  - packages/web/src/help/prepare.ts
  - packages/control-plane/src/help/repairs.ts
  - packages/control-plane/src/help/agent.ts
  - packages/control-plane/src/help/service.ts
---

# Help step by step: goals, fixes and a person

Halley Help does more than ask questions. It works out what you are trying to do, shows you the
next button to press, tries safe fixes, and hands you to a person when you want one. This page
explains those parts. The Help button, the cards, the quick check and My help are explained in the
help topic on getting help with Halley itself.

Help never changes the website. It points at buttons and prepares things; you press the final
button.

## Your goal, step by step

When Help can tell from what you were doing, its first card is a guess at your goal, for example
*It looks like you're trying to publish your changes. Right?*, with a small picture of that part of
Halley and two other likely goals. **No, something else** opens pictures of Halley's main parts to
choose from. Once you choose, Help pins a goal card at the top, for example
*Goal: Publish your changes · Step 2 of 2*, and ticks the steps off as you do them. When the goal is
done it says so at the top of the screen, *Done: your changes are on their way to the website. Thanks
for sticking with it.*, and the strip goes by itself after a few seconds (it never covers a reply
arriving below). A *Next: …* strip goes when you move to another screen.

- **Not now** on the goal card closes Help and keeps the goal as a small badge (for example *Start a new draft · step 2 of 2*; a long goal's name may be shortened, never the step) next to the **Help**
  tab. Tap the badge later, on this page, until you close it, to carry on.
  Pressing **Help** itself while a goal waits asks first: **Carry on with: …** (the goal) or
  **Something new**. Only one goal shows at a time: starting a new one puts the waiting goal aside,
  and the badge hides while Help is showing you steps.
- **Show me where** (or **Show me how to do something** on the first card, for when nothing is
  wrong) puts a soft green outline round the real button to press next and shows a slim strip with
  the step. The outline never covers the button; on a small screen the strip moves to the other end
  of the screen, and it never sits on the round chat button. When the step is inside the preview
  (for example *Tap the words in the preview and type.*), the outline is drawn just inside the
  screen's edge and the strip stays at the bottom, clear of the words at the top. This works on a phone too: the outline
  goes round the phone's **Edit** and **Publish** at the top. When the step is in the chat and the
  chat is closed, Help outlines the round chat button and says *Open the chat with the round button,
  then: …*. Doing the step yourself ticks it off. **I'll find it myself** hides the outline; the
  step stays in the strip. Nothing is sent to anyone while Help is only showing you how.
- When a change to the website needs the assistant, Help can put the request in the assistant box
  for you. On a phone the chat opens with the request in the box. You read it and press **Send**
  yourself; Help never sends it.
- If you typed something and it didn't go through, Help may start with
  **I kept what you typed safe on this device.** with **Put it back in the box** and **Copy it**.
  These words stay on your device.

## Things Help can try

- Help can try some safe fixes, each at most once per problem: **Restart my draft's preview**,
  **Restart my draft**, **Try saving again**, **Check Halley's email again** and
  **Clear this phone's copy of Halley**. **Restart my draft** (the whole draft) is offered only
  after **Restart my draft's preview** was tried and didn't help. A restart asks first (**Restart it** or **Not now**) and says
  **This won't lose your words.** Help checks before and after, and tells you what happened, for
  example *Restart my draft's preview: fixed it, ready in 1.2 s.* It tells the developer even when it
  worked (the case goes to them by itself after a quiet spell). If the part was already working
  before the fix, Help doesn't say it fixed anything: *That part was already working. I'll send
  what I saw.* If the part that runs previews is down, Help says restarting won't help instead of
  trying. Clearing this phone's copy of Halley keeps Help's own notes and your kept words, and only
  happens after Help has saved what it needs.
- Before sending, Help may ask up to three quick questions, such as
  *Did it happen on another draft too?* Your answers go with what Halley saw.
- **Try it while I watch** is among the first things Help offers when something went wrong. It asks
  **Would you try it once more while I watch?** and is always optional. Help takes closer notes for
  two minutes and tells you what it sees (*You tapped Publish… It's working on publishing…*).
  **Yes, I'll try it now** and **Next time** are equal choices: **Next time** offers it again on your
  next visit; **Skip** goes straight on. While it
  watches, its strip sits at the bottom of the screen (on a phone, just above the chat when the chat
  is open, so you can still type there); **That's it** finishes and **Stop watching** stops. If your try went through while Help
  watched, Help finishes with *That went through while I watched. I'll let … know anyway.* (the developer)
  and **Carry on**; if it failed again, Help goes on to **Here's what I'll send**. Either way the try
  is noted with your case (for example *try it while I watch — it went through*), where the office
  and the developer see it.

## Asking a person

**Ask … now** is in the small row at the bottom of every card that asks you something. It hands
your problem to the person your church set (for example Joy in the office). Help then says, for
example, *It's on Joy's Help board.*, and your case's conversation says the same. Halley doesn't email
them: they see it next time they look at the Help board, with the same goal card and the card you
were looking at. Halley keeps no office hours. While something is waiting on your phone to send, the
card offers **Email … now** instead.

When nobody is set up, the button says **Ask a person (on the Help board)**, and Help says honestly where it goes:
*It's on Halley's Help board. Nobody is set up to answer straight away; the developer or an admin
will see it there.*

## Common questions

**How does Help know what I was doing?** From what you did in Halley in the last few minutes (which
screens, which buttons) and what you asked the assistant in this draft. If its guess is wrong, tap
**No, something else**.

**Will Help press the button for me?** No. It outlines the button to press, or puts a request in the
assistant box; you press it yourself.

**Can I stop and carry on later?** Yes, while the page stays open: tap **Not now** on the goal card
and the goal waits as a badge next to **Help**. It doesn't move to another device or last after you
close the page.

**Does restarting the preview lose my work?** No. Your draft and its changes are kept on the server
while the preview starts again.

**Why didn't Help try the restart?** Each fix runs at most once per problem, and Help doesn't
restart when the part that runs previews is down, because it wouldn't help.

**Who is "the office"?** When your church hasn't set a person to ask, Help hands your problem to the
office. Admins set the names on the Admin screen.

**Do I have to try it again while Help watches?** No. It is always optional; **Skip** goes straight
on, and **Next time** asks again on your next visit.
