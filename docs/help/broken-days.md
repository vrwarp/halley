---
topic: broken-days
title: When Halley is down: the help page, the office card and practice days
summary: When Halley won't open or its server is away: the help page at /help and its form, Leave it with Halley, emailing someone, Copy report, the office log, the office card, practice.
reviewed: 0e91582
sources:
  - packages/web/help.html
  - packages/web/index.html
  - packages/web/src/help/broken/page.ts
  - packages/web/src/help/broken/parts.ts
  - packages/web/src/help/broken/case-form.ts
  - packages/web/src/help/help-fallback.ts
  - packages/web/src/components/ErrorBoundary.tsx
  - packages/web/src/help/broken/checks.ts
  - packages/web/src/help/broken/report.ts
  - packages/web/src/help/broken/office.ts
  - packages/web/src/help/tray.ts
  - packages/web/src/help/sheet/TellSomeone.tsx
  - packages/web/src/help/sheet/HelpSheet.tsx
  - packages/web/src/help/pages/BrokenDays.tsx
  - packages/web/src/help/pages/HelpPages.tsx
  - packages/web/src/help/HelpProvider.tsx
  - packages/shared/src/help-broken.ts
  - packages/control-plane/src/routes/help-broken.ts
  - packages/control-plane/src/help/practice.ts
  - packages/control-plane/src/help/real-stop.ts
  - packages/control-plane/src/help/outage.ts
  - packages/control-plane/src/help/email-intake.ts
  - packages/control-plane/src/proxy/preview-proxy.ts
  - packages/control-plane/src/routes/health.ts
---

# When Halley is down: the help page, the office card and practice days

Halley Help keeps working when most of Halley doesn't: when its server can't be reached, answers
with an error page from the box in front of it, hangs, or when the app itself won't open on a phone.
There is one help page for all of these, at your Halley's address followed by */help*. It looks
like the same Help, says plainly what is wrong, keeps your report on your phone, and gives you a
way to tell a person straight away.

## The help page

When a page of Halley doesn't open (no answer, no answer within a few seconds, an error page from
the church's network box, or a page that isn't Halley's), your phone shows Halley's help page
instead. A phone that has opened Halley before keeps a copy of the page, so it works without
Halley. Draft previews opened in their own tab get the same page.

It checks one thing at a time and shows each one: **Your phone online**, **Halley's address
reachable**, **Halley answering**, each with *fine* or *no*. When nothing answered in time it says
*no answer in 5 s* with a ✗, not *fine*. Then it says what it found in one sentence, for example:

- *Your internet is fine. Halley's server isn't answering.*
- *Your internet is fine. Halley's server can't be reached.*
- *Your phone isn't connected to the internet. Halley is probably fine.*
- *I can't tell whether it's your internet or Halley's server.* (when the
  phone says it is online but nothing answered, as can happen on a church Wi-Fi with a filter)
- *Halley is fine. Your draft's preview stopped.*
- *Halley is answering.* (*Halley is answering again.* only when this page saw Halley away first)
- *Halley's server is answering, but Halley didn't open on this phone. You didn't break anything.*
  (when Halley's own screens sent your phone here and its server answers: see below)

When Halley's server or the preview is the problem, a line says once: *You didn't break anything.
Anything Halley had already saved is safe.*

A line at the top says what Help can still do, for example
*Simple mode: Halley's server is away. I can still help.* (once the checks have found it)

Then, biggest first:

- **Leave it with Halley**: keeps your report on this phone. Under it: *I'll send this as soon as
  Halley is back while this page is open, or next time you open Halley.* (when your phone is the one
  offline: *I'll send it when your phone is back online. What you typed is kept on this phone.*).
  It shows *Your code:* with your code on Help's ticket stub (the line at the top says *Saved on this phone*); once it has gone, the page says *Sent. Joy and the developer
  have it.* (with the names your church set) and *Your code:* with the stub. Above it,
  **Add details (optional)** opens the rest of the form, all optional: **What were you trying to do?**,
  **What happened** (choices such as *Halley wouldn't open* or *Couldn't sign in*),
  **Your name, so I can tell you what happened**, **A code, if Halley showed you one** (your
  report then keeps that code) and **In your own words**. You can send it without any of them.
- When it has gone and Halley answers again after the page saw it away, the page ends with
  *Halley is back, your report went.* and a **Back to Halley** button; when it was your phone that
  was offline, it says *Your phone is back online. Your report went.*; when Halley was answering all
  along, the card says *Sent. Joy and the developer have it.* instead (it never takes you back by itself). **Tell someone now** and
  **Check again** are no longer offered then, and a practice banner goes once the rehearsal is over.
- When Halley itself answers (only the preview stopped, or you opened the page while Halley works),
  the button is **Send it to Halley**: *Halley is answering, so it goes straight away.*
- **Email …** (for example *Email Joy*): opens an email to the first person your church set up,
  already filled in with your code, what you were doing, the time and the report.
- **Copy report**: copies a short report (your code, when, what Help found and your kind of device)
  to paste into an email (*Copied. Paste it into an email.*), and shows the text it copied.
- **Who to contact**: the people your church set up, with their email, in the order an admin
  listed them. Halley keeps no phone numbers or hours. If none are set, Help
  says *You can also tell the person who looks after Halley at your church.*
- **Check again**: checks once more. When Halley answers after the page saw it away, the page says
  *Halley is answering again.* with a small **Open Halley** link (or **Open the preview again**), and
  the form still there if you want to send a report.

Your code is at the bottom, on Help's ticket stub (the same look as everywhere in Help), until you leave your report; then it is beside *Your code:*, and the waiting box doesn't repeat it. Read it out to whoever helps you.

Everyone on the help page sees **For the office:** with a link to the **office log**. During an
outage the page can't tell who you are, so it shows the link to all.

## When Halley doesn't open on your phone

If Halley's own screens fail to load, your phone goes to the help page by itself. When Halley's
server answers there, the page says *Halley's server is answering, but Halley didn't open on this
phone. You didn't break anything.* and offers **Reload** and **Clear this phone's copy of Halley**
(*Your drafts are safe on Halley.*; Help's notes and anything waiting to send are kept), with
**Send it to Halley** to tell the developer. Once your report has gone, only **Reload** is left. It never says Halley is "back", because it never went away. The same happens when Help
or Halley stopped on a screen and sent you here with your code. The help page is
part of the same Halley app, so on a day when an update has broken the app itself it may not open
either. Then it shows plain words: *Halley can't be reached right now.* *You didn't break
anything.*, who to tell (the first contact your church set, if the phone knows it) and
**Try again**. The office card's contacts are the way then.

If Help itself stops on a screen, it shows **Help stopped on this screen.** with your code,
**Reload the page** and **Open the help page** (the help page, with the same code), and notes on
your report where Help stopped.

## The waiting tray

Reports Halley couldn't take wait on your phone. The help page and the Help sheet show how many
(for example *1 message waiting to send*), what each is about, and when it goes: *I'll send this as
soon as Halley is back while this page is open, or next time you open Halley.* (when your phone is
offline: *I'll send this when your phone is back online …*; when Halley answers but couldn't take it,
for example its disk is full: *I'll send this as soon as Halley can take it …*), with **Email … now**
on the help page once your own report has gone (until then, the **Email …** under **Tell someone
now** is the one to use).
The page sends it; nothing is sent once you close it until you open Halley again. If your sign-in ran
out meanwhile, the report arrives without your name
and doesn't show in your **My help**; give its code if you want to follow it up.

Inside Halley, the Help sheet says the same when something waits: *Halley's server didn't answer.
I'll send this when it's back.*, or, when the server's disk is full,
*Halley's server is out of room just now. This waits on your phone and goes when it can.*, with
**Tell someone now**.

## When the assistant is resting

When Halley's AI is really away (not set up, overloaded, too slow, or out of Help's daily
allowance), Help carries on with its own set questions and says so at the top of the sheet:
**Simple mode: the assistant is resting. I can still help and send this.** Once your report is sent
it also says who knows, for example *Joy and the developer know. Try again after a while.* When the
AI answered but Help didn't use its card, Help just carries on with its own questions, with no line
at the top.

## A phone that has never opened Halley

Anyone can open your Halley's address followed by */help* (for example on a borrowed phone). It is
the same help page with the same form: when Halley answers, the button is **Send it to Halley** and
the report goes straight away, with a code to keep (*Your code:*). A phone that has never
opened Halley has no copy of the page, so if Halley's server itself is down it can't open either,
and the people on the office card are the way.

## When Halley was down for everyone

Halley has no watchdog. It learns it was down from the reports people left while it was away. When
those arrive they are put together as one outage, from the first request a phone saw fail (by the
phone's clock, corrected) to when Halley was back. A time written in the office log or an email is
someone's estimate: it is kept with the report but never moves the outage's times. Such a report
joins an outage the phones reported while that outage is still going, but never starts one by
itself: when only the office log or an email says Halley was down, or the report arrives after the
outage has already ended, it is an ordinary report to the developer, and nobody is told times
Halley never saw. Such a report doesn't end by itself: it waits until an admin tells the person
*Halley is answering again*. Its issue for the developer says it came from the office log (for example
*the office log (they emailed)*), marks its time as an estimate, and asks nothing about a device. The developer gets one issue for it, with Halley's own notes
gathered after it recovered. Everyone who reported it gets one message in Halley, for example
*Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us.* (or *for
about a minute around 23:59*, *for a few minutes around 9:12* when it was short). Their case and
My help then end on the same words in place of the progress steps; so does the case for the office,
whose suggested reply repeats those words. Nobody changed Halley, so it
never says it was fixed. At the same moment the developer's issue says the people were told and
closes by itself (as not planned: there was no code to fix), so an outage's issue offers the
developer no *Halley is answering again* button: it ends once, by itself. The issue says Halley
wasn't answering (*no replay check (an outage: Halley wasn't answering)*), not that the problem was
in front of Halley, and a restart caused by a practice run is never counted as its cause. When Halley
was stopped on purpose for a practice run, the outage lasts until the stop ended. A practice run's
issue closes as completed instead, and a single failure in front of Halley still waits for an
admin's *Halley is answering again*.

An email to Halley that says Halley is broken (or that contains a pasted report or its short line)
becomes a help case too, with Halley's notes from that time. When the phone that made the code
sends its report later, the two join up.

## For the office: Joy's kit

The **Help board** has **For days when Halley is down**:

- **Open the office log**: the only way to file for someone who rang, emailed or came in. It is the
  help page's form, for the office, on the office computer; it works there even when Halley is down
  if that computer has opened Halley before. Fill in **Who** (when Halley answers you can pick a
  person from Halley's list, or type a name), **How they reached you**, **When it happened** (choices
  such as *Just now* or *About 30 minutes ago*, with the time written the way your computer writes
  it), **What they were trying to do**, **What happened**, **Their code, if they had one** and
  **Notes**, then press **Leave it with Halley**. It goes into Halley as a case for that person
  straight away, or, when Halley is down, waits on that computer in the same waiting tray as the
  help page and goes when Halley is back and you are signed in: the open log tries again every 30
  seconds while anything waits, and also when you open it again. The log then says *Sent: …'s report
  (HLP-…) is in Halley.* Afterwards the form is empty again
  and **When it happened** is back to *Just now* for the next person. **Back to the help page**, under
  the log, opens the help page at /help (its checks and its form), not the Help board. A report filed for someone
  else carries none of the office computer's own notes, nor any later notes from that person's own
  device. On its page for that person, how they reached you and what they were trying to do are said
as sentences (for example *You emailed the office.*) and only your notes are quoted, as *The office
wrote: …*; the developer's view shows all of it as *The office wrote: …*, line by line. Under
*What Help noted* the case gives the time you picked, as *The office gave the time as about … (an
estimate).* Its case asks
  nothing about a device (no *your device's details* or *when it last worked*), and says *Staying in
  Halley: what the office wrote, their name.*
- **Someone sent you a report?** explains what to do: forward the email to Halley's email address,
  or put the code they read out in the office log.
- **Outages people reported**: each outage with the one message already drafted for you, who it goes
  to by name (*It goes to: …*, people from the office log too), and **Copy the message** for the
  ones you speak to. For a practice run it says *Practice cases were cleared; nobody needs telling.*
  A real report never joins a practice run's outage (nor a practice report a real one), so it is
  never counted there or told it was practice.

## For admins: contacts, the office card and practice

In **Admin**, **Halley Help**: each person in the contacts list has a name, who they are (for
example *Church office*) and an **Email**. Help shows them in the order you list them. Halley keeps
no phone numbers or hours. Nobody is set up by default.

**The office card** is a card for the office wall: who to email, what to try, a QR code to the
*/help* page, and Help's ticket stub with an example code (*Your code looks like HLP-XXXX-XXXX.
Give it when you write.*), so people recognise the code on their phone. The */help* page is
Halley's help page; on a phone that never opened Halley it needs Halley's server, so if it doesn't
load either, the card says to email a person. **Print the office card** prints it in one tap; print it again when the contacts change.

**Outage drill** lets an admin test how Help behaves during an outage. Pick what fails and
for how long (5, 15 or 30 minutes), then **Start practice**. The choices: the preview stops,
Halley's server answers with an error page (502), the server hangs for 60 seconds, the AI is
overloaded (529), email is refused, GitHub refuses Halley (401), or the server's disk is full.
While it is on, every screen shows a yellow line starting *Practice:* with when it turns itself
off, and admins see **Turn it off** there. **Turn practice off** in Admin ends it at once. It is
never on unless an admin starts it, and a restart of Halley turns it off.

**Really stop Halley** (under the practice switch, admins only) is the real rehearsal: Halley's
server really stops, so nothing answers at all, as on a real broken day, and it starts again by
itself after the minutes you choose (2, 5 or 10). **Really stop Halley…** asks once first
(*Stop Halley for 2 minutes?* *Nobody can use Halley until it is back, you included.*), then
**Stop Halley now**. Halley announces the practice stop about 10 seconds before it goes, so phones
that are open show the yellow *Practice:* line and keep it, on the help page too, until Halley is
back; once the moment has passed it reads *Practice: Halley is stopped on purpose and is back by
about …*. The admin's panel says the same (*Halley stops in a few seconds…*, then *Halley is stopped
on purpose…*). Meanwhile phones show the help page (*Your internet is fine. Halley's server
can't be reached.*), and reports left with Halley wait on the phones and go
when it is back. Nothing is lost: work already saved, drafts and reports already sent stay as they
were. Afterwards the panel shows *Last real stop:* with the times. It is only offered where
something starts Halley again by itself (Halley's own Docker setup does); otherwise the panel
says so and the button isn't there.

Each rehearsed failure also writes a line in Halley's own log, with a code starting *PRACTICE_*
(for example *PRACTICE_SERVER_502*), so the developer's evidence for a rehearsal's report looks like
a real one's and says it was practice. The rehearsed error page (502) is Halley's own error: it
carries Halley's mark, so phones and Halley's log agree that Halley answered it.

Everything reported during a rehearsal is marked as practice while it runs: in **My help**
(*Practice: a rehearsal, nothing was really down*), on the Help board (**Practice**), on the outage,
and on the developer's issue (its title starts with *[practice]* and it has the label
*help:practice*). People are told *This was a practice run. Nothing was really down. Thank you,
your report reached the developer.*, never that something was fixed. When the practice is switched
off (or runs out), its reports leave **My help** and the Help board (a case opened by its address
then ends on the practice sentence, never *You'll see here when it moves*), its issues on GitHub close
themselves, each with a note that it was a practice run. A report counts as practice only if what it
reports happened while the practice was on (by the phone's clock, give or take a few seconds),
whenever it is sent: a report made just after the switch went off, or an office-log entry for a call
that came in before it went on, is a real one. An admin who wants them left open for the developer can untick *Close rehearsal issues on
GitHub when the practice ends* in the Halley Help settings (it is ticked to begin with).

## Common questions

**Halley says "Your internet is fine. Halley's server isn't answering." What do I do?** Tap
**Leave it with Halley**. Your report waits on your phone and goes when Halley is back, while the page is open or next time
you open Halley. If
it's urgent, use **Email …**.

**Did I lose my work?** No. Everything Halley had already saved is safe on Halley's side.

**Why does my iPhone say it will send next time I open Halley?** iPhones can't send in the
background, so open Halley again later, or email the contact now.

**Someone emailed me a report starting "Halley help report HLP-…". What is it?** Their code and what
Help found, with nothing personal. Forward it to Halley's email address or put the code in the
office log; their full report joins it when their phone is back online.

**Is practice dangerous?** No. It only pretends: nothing is deleted, Halley's health checks keep
working, and it turns itself off. The real stop really stops Halley for a few minutes, so use it
when nobody needs Halley; it comes back by itself and nothing saved is lost.

**Where do I find the help page on purpose?** Open your Halley's address with */help* at the end,
or scan the QR code on the office card.

## Technical notes (only for users who ask)

- The help page is part of Halley's own app (one build): the browser's service worker keeps the
  page and the files it needs (it reads which from the build) in a cache of their own, refreshed
  after every update. Because it shares the app's build, an update that breaks the app can break
  the help page too; its plain words still show.
- A report that waits on the phone keeps the replay's pictures the phone had at that moment; when
  it goes from the page, the pictures go with it.
- Halley marks its own answers, so an error page from a router or network box is recognised as
  Halley being away.
- During practice, the health checks used by the server and the practice switch itself keep
  answering normally.
- Every request the help page makes to Halley (its checks, its settings, the report itself) and
  Halley's page loads carry the phone's request id, so a failed check is a failed request on the
  phone and the server's line for it joins the report.
- The real stop: Halley writes a note in its data folder (`help-practice-stop.json`), finishes what
  it was doing, closes its database and exits with code 75. Docker's restart policy
  (`restart: unless-stopped` in Halley's compose files, which also set `HALLEY_HELP_REAL_STOP=on`)
  starts it again at once; the new process reads the note and waits, without listening, until the
  stop is over, then starts as usual. Deleting the note ends the wait within a second. A note asking
  for more than 15 minutes is ignored.
