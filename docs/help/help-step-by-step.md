---
topic: help-step-by-step
title: Help step by step: goals, fixes and a person
summary: How Help guesses your goal and shows the next button, Not now and the goal badge, known problems, workarounds, safe fixes like restarting the preview, watching you try, and asking a person.
reviewed: 2b86deb
sources:
  - packages/shared/src/contact-hours.ts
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
done it says so: *Done: your changes are on their way to the website. Thanks for sticking with it.*

- **Not now** on the goal card closes Help and keeps the goal as a small badge next to the **Help**
  tab. Tap the badge later, on this device or another one where you are signed in, to carry on.
  Pressing **Help** itself while a goal waits asks first: **Carry on with: …** (the goal) or
  **Something new**. Only one goal shows at a time: starting a new one puts the waiting goal aside,
  and the badge hides while Help is showing you steps.
- When the developer decided not to change Halley for a problem you reported about this goal, the
  goal card has **Here's an easier way:** under it, with the simpler way round.
- **Show me where** (or **Show me how to do something** on the first card, for when nothing is
  wrong) puts a soft green outline round the real button to press next and shows a slim strip with
  the step. The outline never covers the button; on a small screen the strip moves to the other end
  of the screen, and it never sits on the round chat button. This works on a phone too: the outline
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

## Known problems, workarounds and things Help can try

- When other people have the same problem right now, Help says
  **This is a known problem.** and how many have it, for example *I've added you; you're the 5th.*
  It never says who.
- Help offers a way round the problem first where there is one, for example
  **Post it now, add the photo later**. It still tells the developer.
- Help can try some safe fixes, each at most once per problem: **Restart my draft's preview**,
  **Restart my draft**, **Try saving again**, **Check Halley's email again** and
  **Clear this phone's copy of Halley**. **Restart my draft** (the whole draft) is offered only
  after **Restart my draft's preview** was tried and didn't help. A restart asks first (**Restart it** or **Not now**) and says
  **This won't lose your words.** Help checks before and after, and tells you what happened, for
  example *Restart my draft's preview: fixed it, ready in 1.2 s.* It tells the developer even when it
  worked. If the part that runs previews is down, Help says restarting won't help instead of
  trying. Clearing this phone's copy of Halley keeps Help's own notes and your kept words, and only
  happens after Help has saved what it needs.
- Before sending, Help may ask up to three quick questions, such as
  *Did it happen on another draft too?* Your answers go with what Halley saw.
- **Try it while I watch** is among the first things Help offers when something went wrong. It asks
  **Would you try it once more while I watch?** and is always optional. Help takes closer notes for
  two minutes and tells you what it sees (*You tapped Publish… It's working on publishing…*).
  **Yes, I'll try it now** and **Next time** are equal choices: **Next time** offers it again on your
  next visit; **Skip** goes straight on. While it
  watches, **That's it** finishes and **Stop watching** stops.

## Asking a person

**Ask … now** is in the small row at the bottom of every card that asks you something. It hands
your problem to the person your church set (for example Joy in the office). Help then says, for
example, *Joy has it. Joy usually replies within a day.* It goes to them at any hour. When your
church wrote their hours (for example *Mon to Fri, 9 to 1*) and it is outside them, Help says when
they'll see it, for example *Joy has it. Joy isn't in just now and will see it tomorrow from 9:00.*
They see the same goal card and the card you were looking at.

When nobody is set up, the button says **Ask a person**, and Help says honestly where it goes:
*It's on Halley's Help board. Nobody is set up to answer straight away; the developer or an admin
will see it there.*

## Common questions

**How does Help know what I was doing?** From what you did in Halley in the last few minutes (which
screens, which buttons) and what you asked the assistant in this draft. If its guess is wrong, tap
**No, something else**.

**Will Help press the button for me?** No. It outlines the button to press, or puts a request in the
assistant box; you press it yourself.

**Can I stop and carry on tomorrow on my phone?** Yes. Tap **Not now** on the goal card; the goal
waits as a badge next to **Help** on any device where you sign in.

**Does restarting the preview lose my work?** No. Your draft and its changes are kept on the server
while the preview starts again.

**Why didn't Help try the restart?** Each fix runs at most once per problem, and Help doesn't
restart when the part that runs previews is down, because it wouldn't help.

**Who is "the office"?** When your church hasn't set a person to ask, Help hands your problem to the
office. Admins set the names on the Admin screen.

**Do I have to try it again while Help watches?** No. It is always optional; **Skip** goes straight
on, and **Next time** asks again on your next visit.
