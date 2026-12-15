# Halley support: what it collects, and what leaves the church

A one-page statement for a church board or council. It describes the support features in
`docs/support-plan.md` as they will be built. When this page and the app disagree, the app is
wrong and should be reported.

## In one paragraph

When something in Halley goes wrong, Halley checks itself and says what is wrong in plain words.
If a person needs help, they can tell the church's own editors and admins, who are chosen by name.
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

- **Email the developer** (the church's way): it opens the admin's own email program with the text
  filled in. The admin reads it and sends it, or not. Halley itself sends nothing.
- **Open a GitHub issue**: Halley first says that the issue will be **public** and under the
  admin's own GitHub name. This is for admins who choose it deliberately.

A real example of the text, exactly as it would be sent:

```text
Code: UPLOAD-TOO-LARGE
Signature: UPLOAD-TOO-LARGE
Halley 1.9.0 (official build), workspace runner 1.9.0
Checks: server ✓, draft workspace ✓, storage ✓, AI model ✓, GitHub ✓
Steps: opened a draft → editor → pressed "Add photo" → upload failed (413) after 2.1 s
Device: phone, Safari
Bundle id: 7f3c9a
```

The developer may ask for the **bundle** with that id. The bundle is a file the admin downloads
from the report page and can open and read before sending. It holds the same kind of facts: codes,
page types ("the editor of a draft", never the page's address), timings, versions. Drafts are
labelled "draft A", "draft B". Halley's tests check, on every change to Halley, that made-up names,
email addresses, titles and page content never appear in anything that can be sent.

**Never sent**: names, email addresses, the person's note, page text, photos, file names, page
addresses, what anyone typed to the assistant, screenshots or screen recordings (Halley takes
none), passwords or keys.

## Who receives it, and for how long

- The developer of Halley, and only them, reads what is sent.
- They see the email address (or GitHub name) of the admin who sent it.
- Bundles are kept for 90 days, deleted earlier on request, and are not pasted into AI tools.
  These rules are in `docs/support-bundles.md`.
- GitHub issues are public and stay public; that is why they are a deliberate choice.

## The developer's replay

To understand a problem, the developer can replay a bundle on their own computer. The replay shows
Halley's own screens filled with **made-up example content**, following the recorded steps. It
never contains the church's pages, names or text, because the bundle does not contain them.

## Who decides

- The church's admins decide who receives reports and alerts, by name, in **Admin → Support
  settings**. Until they choose, alerts appear only as a banner for admins.
- Only an admin can send anything to the developer, one report at a time.
- An admin can switch **Support reports** off, and **Alerts** off. The website, publishing and
  editing are unaffected; Halley's honest error messages and its self-check remain.

## Things Halley does not do

- No AI reads reports or decides anything about them.
- Nothing is sent automatically.
- No tracking or analytics service is involved.
