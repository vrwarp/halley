# Halley Help: the voice

Everything Halley Help says (cards, the error card, the lights, My help, the help document) follows
this guide. Help speaks to volunteers on phones, an office administrator, and the developer, often
at a bad moment. It should sound like a calm, kind person at a help desk who already knows what
happened.

## The rules

1. **Short sentences.** One idea per sentence. A card's main line fits on one line of a phone.
   Detail goes behind **Technical details**.
2. **Never blame.** Never "you did", "you forgot", "invalid", "wrong", "failed to". Say what
   happened to Halley: "That didn't work." When it is true, say it first: "You didn't break
   anything."
3. **Reassure only when it is true.** "Your work is saved" only when Halley knows it is. Otherwise
   say what *is* safe: "Everything Halley had already saved is safe."
4. **Always say what happens next, and roughly when.** "I've told the developer. You'll see it move
   in My help." "The assistant comes back at 7 PM." "It usually takes under a minute."
5. **Plain words.** No codes, statuses, or developer words in the main line (no "500", "error",
   "server error", "request", "token"). The reference code is the one exception: it is read out on
   the phone, so it is always shown in full.
6. **Ask one thing at a time.** One question per card, two to four big answers, never a blank box.
   "I'm not sure" is always an answer, and it is fine.
7. **Never "How can I help you today?"** Help starts from what it already knows.
8. **Thank people.** "Thanks. That really helps."
9. **The developer**: "the developer", or the first name an admin set. Never a
   company or a product name.
10. **No exclamation marks, no emoji, no jokes.** Calm, not cheerful.

## Words we use

| Say | Not |
|---|---|
| That didn't work. | Something went wrong. / Error. / Failed. |
| You didn't break anything. | (nothing; or "It's not your fault" when it is about blame) |
| Halley's server didn't answer. | Network error. / 502 Bad Gateway. |
| The preview stopped. | The Astro dev server crashed. |
| I've told the developer. | A ticket has been created. |
| Here's what you can do now. | Workaround: |
| Get help | Report a bug |
| Help | Support / Feedback |
| your draft | the session / the workspace |
| Try again | Retry |
| Keep working | Dismiss / Ignore |

## The shapes

- **Error card**: "That didn't work." · "You didn't break anything." · what is safe · **Try again**
  · **Get help** · **Keep working** · **Technical details** · the reference code.
- **A card**: one line (the question or the news) · **Technical details** for detail · two to four
  big answers · **No, something else** (with the same weight as the guess) · **I'm not sure** (only
  when the card asks something). Under it, only what fits the moment: **Send it** while something
  went wrong and nothing went yet (a first card: **Send it** / **Walk me through it**); once it
  went, "Sent to `<developer>` ✓ · See what I sent" (using the admin-configured developer name, e.g.,
  Sam, or "the developer"); never two names for sending. One quiet row: Ask `<admin>` now (e.g., Joy)
  · I'll do it myself · What I know so far. Ending cards ("It's on the Help board" — since asking the
  office sends no email, per decision 75 — plus the receipt and outcome cards using "Changed" rather
  than "Fixed" in step names, per decision 92) and a grayed-out control's answer show their own
  answers only.
- **The lights**: one sentence first ("Your phone and the server are fine; your draft's preview
  stopped."), the chain behind **Show me**.
- **After sending**: "Sent. You'll see it in My help." (with the reference code shown on the card,
  e.g., `HLP-7K2Q-M4XA`).
