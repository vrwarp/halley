# Halley support: what it collects, and what leaves the church

A one-page statement for a church board or council. It describes the support features in
`docs/support-plan.md` as they will be built. If this page and the app ever disagree, tell your
Halley admin: one of them will be corrected.

## For this church (filled in by an admin)

| | |
|---|---|
| Who holds the church's GitHub account | ____________ |
| Is the website's history on GitHub public or private? | ____________ |
| Which AI service Halley uses | ____________ |
| Does that service keep, or learn from, what is sent to it? (one plain sentence, from its terms) | ____________ |
| Who watches for any bill from an outside service | ____________ |


## In one paragraph

When something in Halley goes wrong, Halley checks itself and says what is wrong in plain words.
If a person needs help, they can tell the church's own editors and admins (all of them, or the
ones an admin has chosen).
Nothing about that report goes anywhere else unless one of the church's admins decides to send a
short technical summary to Halley's developer. That summary is built only from codes, page types and
timings, never from names, email addresses, page content or what anyone typed. Support can be
switched off without affecting the website.

## What support collects, and where it stays

| What | Where it is kept | Who can see it |
|---|---|---|
| The last 30 minutes of steps in the app (which kind of screen, which button, error codes, timings) | In the person's own browser tab; deleted when the tab closes or they sign out | Nobody, unless they send a report |
| A report: the person's name, their note, the date it is needed by, the steps above, Halley's checks | On the church's own Halley server | The church's editors and admins chosen in **Admin → Support settings**, and the person who sent it |
| Report emails (where the church has set up email) | In those editors' and admins' own mailboxes | Them. The email carries a one-line summary, the note and a link, never log lines |
| Halley's own server logs | On the church's own server, capped in size | The church's admins |

Closed reports are deleted after 180 days. The steps and checks attached to them are deleted
after 30 days.

## What can go to Halley's developer

Only a church admin can send anything, and only by pressing a button on one report, each time.
There are two ways:

- **Email the developer** (the church's way): Halley shows the address and the text, with buttons to
  copy them (or to open an email program). The admin reads it and sends it from their own email,
  or not. Halley itself sends nothing. A copy stays in that admin's own "sent" folder, which is the
  church's.
- **Open a GitHub issue**: Halley first says that the issue will be **public** and under the
  admin's own GitHub name. This is for admins who choose it deliberately.

A real example of the text, exactly as it would be sent (Halley's tests build this example from
the same code that writes the real text, so the two cannot drift apart):

```text
Code: E_DRAFT_START_TIMEOUT
Signature: sig:E_DRAFT_START_TIMEOUT
Halley 1.9.0 (official build), workspace runner 1.9.0
Checks: server ✓, draft workspace ✗ (did not start within 60 s), storage ✓, AI model ✓, GitHub ✓
Device: phone, Safari
Bundle id: 7f3c9a
```

The developer may ask for the **bundle** with that id. A bundle is a small technical record of
what Halley was doing when the problem happened: which kinds of screens were open, which buttons
were pressed, error codes and timings. It contains no names and no page content. It is a file the admin downloads
from the report page and can open and read before sending. It holds the same kind of facts: codes,
page types ("the editor of a draft", never the page's address), timings, versions. Drafts are
labelled "draft A", "draft B". Halley's tests check, on every change to Halley, that made-up names,
email addresses, titles and page content never appear in anything that can be sent.

**Never sent**: names, email addresses, the person's note, page text, photos, file names, page
addresses, what anyone typed to the assistant, screenshots or screen recordings (Halley takes
none), passwords or keys.

## Who receives it, and for how long

- One person: the author of Halley, who owns its repository on GitHub
  (`github.com/vrwarp/halley`). If that ever changes to more than one person, or to someone
  else, this page and the release notes will say so before it happens.
- They see the email address (or GitHub name) of the admin who sent it.
- An emailed text stays in the author's mailbox until they delete it; on request they delete
  it, and any bundle, at once.
- Bundles are kept for 90 days at most. The developer opens them on their own computer, where they
  use AI coding tools, so those tools may read a bundle; that is why a bundle is built to contain
  nothing about the church's people or content. These rules are in `docs/support-bundles.md`.
- GitHub issues are public and stay public; that is why they are a deliberate choice.

## The developer's replay

To understand a problem, the developer can replay a bundle on their own computer. The replay shows
Halley's own screens filled with **made-up example content**, following the recorded steps. It
never contains the church's pages, names or text, because the bundle does not contain them.

## Who decides

- Reports go to all of the church's editors and admins unless an admin chooses, by name in
  **Admin → Support settings**, who receives them. Alerts go to the only admin on an install with
  one; with more admins, to whoever the admins choose.
- Any of the church's admins can send something to the developer, one report at a time, and
  only by pressing the button on that report.
- An admin can switch **Support reports** off, and **Alerts** off. The website, publishing and
  editing are unaffected; Halley's honest error messages and its self-check remain.

## If something must never be published

**Not in Halley yet.** Deleting for good is planned for a later version; the release notes will
say when it arrives, and this section describes it as it will work. Until then, if something must
come down: an editor removes it from the page and publishes as usual (that takes it off the
website), and asks the person who set up Halley to follow the runbook's page **Removing something
from your website's history** for the copies in the website's history.

When it arrives, editors and admins can delete a photo or page **for good**. Halley removes it from its drafts and
its own stored copies, including what the AI assistant kept, then checks and says what it found.
If it is already on the website, Halley helps publish its removal, and keeps a reminder on the
admins' dashboards until that is done.

What it says plainly it cannot change:

- **The website's history.** Removing a file from a website does not remove it from the
  website's earlier versions on GitHub. If the website's history is public, anyone can still find
  it there until whoever holds the church's GitHub account follows a careful set of steps in the
  runbook. Halley keeps that reminder on the dashboards, and checks each day until it is gone.
- **The AI service.** A photo given to the AI assistant was sent to the AI service at the time.
  Halley stops sending it, but cannot take it back. What the service does with it depends on its
  terms, which **Admin → AI service** links to.
- **Backups.** Halley's backups made before the deletion may still contain it in the chat records
  they copy: daily backups for 7 days, update backups until five newer ones exist, and the copies
  made before an update until two more updates, which can be months. The NAS's own backups follow
  its settings.
- **The church's mailbox.** If the photo arrived by email, Halley deletes its own copy; the email
  stays in the church's mailbox, and Halley says so.

## What Halley contacts by itself

To check that it works, Halley regularly contacts the services it already uses: GitHub (where the
website lives), the AI service the church has set up, and the church's email server. It also asks
GitHub, once a day, whether a newer version of Halley exists; an admin can switch that off. The
other checks are part of Halley working, run whether support reports are on or off, and have no
off switch of their own. None of these carry anything about the church's people or reports.

## Things Halley does not do

- No AI reads reports or decides anything about them.
- Nothing about a report is sent anywhere automatically.
- No tracking or analytics service is involved.

## Cost

Support costs nothing to run: no new service, no subscription. The outside uptime check that the
runbook recommends uses a free service, set up under the church's own email address. No church
money is spent on it without the board or council agreeing. The runbook's table of outside
accounts names the person who watches for any bill (for example the treasurer).
