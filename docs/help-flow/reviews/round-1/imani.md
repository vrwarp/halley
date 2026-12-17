IMANI, SUPPORT-EXPERIENCE DESIGNER: CONCEPT REVIEW (PHASE 3)

I've designed diagnostic wizards and in-store support. My test for any of it is whether a scared person feels led, calm and finished at the end, or questioned and left hanging. This concept is the strongest support concept I've reviewed. The lights, the "you didn't break anything" error card, the goal card and the parcel tracker are real signature moments. My scores and fixes are about rhythm, staying consistent when things break, and making sure each conversation ends well.

1. SCORES (1 = poorly served, 5 = fully served)

- R1 Easy to give, enough gathered: 4. The gathering is excellent. But "easy" is at risk, because the six-step rhythm is long for Tomás and tiring for Ruth.
- R2 GitHub issue opened and tracked: 5. The parcel tracker is exactly how tracking should feel to a person who never sees GitHub.
- R3 Agent clarifies, best request: 4. The brief is strong. It doesn't yet separate what the person believes from what the evidence shows, and the developer needs both.
- R4 Walks alongside, understands the goal: 4. Guessing the goal first and pinning it on a goal card is right. Recovery from a wrong guess, pausing, and "I'll do it myself" are under-designed.
- R5 Crafts feedback, helps along: 4. Crafting is a 5. Helping along is missing a live human handoff (Joy) as a normal option at every layer, not only when things are down.
- R6 Tech support on top of everything, not building the site: 3. The read-only lenses and safe repairs are right. But "Do it for me" (handing a request to the editor's assistant, or pressing the real button through the ghost hand) contradicts "Halley Help never edits the website". This has to be settled.
- R7 Distinctive, guided, not a chatbot: 4. Cards, one question each and no blank box are right. There is no rule yet stopping "optional voice or typing" from turning into a chat over time, and no single visual identity for Help.
- R8 Designed for when most things are broken: 4. The layering is excellent. The risk is six different-feeling experiences across the layers, so the person feels the floor drop at each one.
- R9 Logs and telemetry: 5. From my side, the "What I know so far" panel is the right human view of the telemetry.
- R10 Replay: 4. Both medium options are kept, which is good. Showing a person their own replay as the "was it me?" moment isn't placed in the card rhythm yet.
- R11 Proportionate security: 5. One export gate, no ceremony inside, and a one-line "what leaves" note on the receipt. That is the right weight.

2. WHAT WOULD RAISE EACH SCORE

R1: two changes.
- File first, enrich after. The case is filed with its evidence the moment Help opens from an error (or after the first answer when someone is stuck). Every later card adds to the case rather than holding it back. Each card shows "Send now" next to "Tell me more".
- A short path when the evidence is already clear. On an error with a known fingerprint, the flow is two cards: "That didn't work. You didn't break anything. I've told the developer (#142)." then "Here's what you can do now." The full rhythm only runs when Help is genuinely unsure.
- Rule: no more than 3 taps before something useful has happened (an answer, a workaround, or a sent report).

R3: add two lines to the developer brief.
- "What the person thinks happened" (summarised, not exported as text). Useful because the gap between belief and evidence is often the usability bug.
- "How confident Help is in the goal" (confirmed by the person, or guessed).

R4:
- Wrong-guess recovery. Show two alternatives as screen thumbnails, plus "Something else". "Something else" opens a picture grid of Halley's main areas, not a text box.
- Pause and resume. "Not now" keeps the goal card on the lifebuoy as a small badge; reopening it starts exactly where they left off, on any device.
- An "I'll do it myself" exit on every card. It closes Help but keeps the goal card visible with the next step.
- An ending ritual. When the goal is ticked, a closing card: "Done: Sunday's announcement is up. Thanks for sticking with it." Help ends because the goal is done, not because the form was submitted.

R5:
- "Ask Joy now" as a normal card answer in every layer. It sends Joy the 10-second card with the case attached, and tells the person "Joy has it. She usually replies within a day."
- "Report for someone": Joy can open Help on behalf of a person who phoned, by entering their reference code or picking the person. The case is then linked to the right flight recorder when one exists.

R6: settle the boundary with one clear rule. Help may point (ghost hand), prepare (write the exact wording for the assistant) and hand over ("Open the editor with this ready"). The person presses the last button themselves in the editor. That keeps "Do it for me" useful without Help editing the site. If the owner wants Help to press the button itself, that's an owner question (section 6).

R7:
- A guidance rule: typed or spoken input only ever fills an answer slot in a card. The agent always replies with a card, never with free prose. Every card has "I'm not sure" as an answer, which Help treats as a real answer and works around.
- A single visual identity: Help opens as a sheet sliding up over the current screen (so the person keeps their place and context), with its own calm colour, slow motion and one consistent voice. That sheet is what people will describe to friends.
- A written voice guide: short sentences, never blame, always say what happens next, give a time expectation when one is known.

R8: one look across the layers.
- The same card design, same sheet and same voice from the offline page up to the full AI. Each layer adds ability, not a different look.
- A one-line honest status at the top: "Simple mode: the assistant is resting, I can still help and send this."
- The help bundle and offline page are precached on first visit and after every update, so layer 3 exists on the day it's needed.

R10: place the person's own replay in the rhythm, as an optional "Want to see what happened?" card after "Here's what I found". It's a short storyboard for Ruth, and the full replay is a tap away.

3. IDEAS I CARE ABOUT THAT WERE LOST OR WEAKENED

- Contextual "why is this disabled / where is this" answers drawn from Halley's help documents. M1 (stuck, nothing broken) is mostly handled by goal guessing and the ghost hand. The plain answer card ("Publish is greyed out because the preview hasn't finished checking. It usually takes under a minute.") isn't named. It should be the first card when someone taps a disabled control or long-presses it. Help-document gaps are flagged, but the help documents aren't used as the first source of answers.
- A live human as part of the flow (see R5). It only survives as "call or text Joy" in the broken layer.
- The ending ritual and closure (see R4). Finishing is mentioned once and never designed.
- "I'm not sure" as a first-class answer.
- The voice guide and the single visual identity for Help. Distinctiveness is described through features, not through a recognisable look and voice.
- Heartbeat updates during long waits (see M8).

4. WALKING THE MOMENTS AS MYSELF

- M1 Stuck: Ruth taps a disabled Publish three times. The lifebuoy pulses, and that's good. Help then opens on a goal guess, but what she needs first is the one-line answer to why it's disabled. It still fails her by asking before telling. Also, it isn't clear where a stuck case goes: it should end in an answer plus a quiet "this was hard to find" note, not a GitHub issue by default.
- M2 Broken: the error card is the best moment in the concept. It fails when the full six-step rhythm follows an error Help already understands. Use the short path.
- M3 Most things broken: the layers are right. It fails if the help bundle wasn't cached, if each layer looks different, and if the person isn't told who has been alerted and roughly when to try again ("Joy and the developer know. Try again after lunch.").
- M4 Walking alongside: the goal card and ghost hand are good. It fails on small phones, where the ghost-hand outline and the strip can cover the very button. The strip has to move itself out of the way of what it highlights. Pause, resume and "I'll do it myself" are missing. The editing boundary contradicts itself.
- M5 Giving feedback: the three renderings are excellent. It fails Joy: she can't yet file for someone who phoned her, and it isn't clear where her cards land (her ticket board, plus an email digest).
- M6 Gathering: "Try it while I watch" is the developer's favourite, but it could frighten Ruth ("will it break again?"). It must always be optional, framed as "only if you're happy to; your work is safe", and never block sending.
- M7 Developer: strong. One risk: `/ask` questions reaching a volunteer's phone repeatedly. Allow at most one open question per person at a time, with an option to route through Joy for people who prefer that.
- M8 Getting an answer: it fails during long silences. If an issue hasn't moved in 5 days, send a gentle heartbeat ("Still on the developer's list. Your workaround still works."). An honest "won't be fixed soon" message should come with the workaround pinned to the goal card.

5. RECOMMENDATIONS ON THE OWNER QUESTIONS (SECTION 10)

1. Name and voice: label the button "Help" (people recognise it under stress), with the first card titled "Let's sort this out." Give Help its own sheet, colour and voice guide. Name the developer by first name inside the church; it's warmer and Ruth knows who they are.
2. Proactivity: pulse only, never a pop-up. Nudge about half-finished drafts as a quiet line on the next visit, not mid-task.
3. Repairs: allow all the listed repairs. Restarting the preview or workspace needs one confirm card. A repair opens or +1s an issue only when it fixed a fault (a fingerprint matched). Clearing the app cache is recorded in the case only.
5. Replay: build B (rebuilt from state) first for the person-facing storyboard, because it looks like the real app and calms people. A covers screens that B doesn't model. Unmasked replays: the person, Joy and admins. Fixed labels may show.
6. Recorder scope: always on, kept on the device. "Already listening" is what makes the flow feel effortless.
8. When fully down: yes, allow a pre-filled email or text to Joy. Joy's office number goes on the offline page and the office card, with the developer as the second contact.
9. Notifications: a badge in Halley for everyone, plus email for people who emailed in or chose it. Joy gets every report on her board and a daily digest, not an email per report.
11. Extras: practice switch yes; it is how the scripted brain and every broken-state card get designed and checked. Weekly summary for Joy yes. Stuck moments should become usability issues, folded by fingerprint and labelled, not one issue per moment.
12. "Fixed" message: the agent drafts it from the fix, and the developer approves with one tap.

6. QUESTIONS FOR THE OWNER (NOT CUTS)

- "Do it for me" and the editing boundary: may Help press an editing button or hand a finished request to the editor's assistant itself, or should the person always press the final button? I recommend the person presses it, so the boundary stays true and they stay in control.
- "It knows the person" ("Last month photos gave you trouble"): this can feel watched rather than cared for. Should Help say these memories out loud, or only use them quietly to guess better?
- Entry points: shake to open is easy to trigger by accident on a phone in a bag or a busy youth session. Should shake be on by default, or opt-in per person?
