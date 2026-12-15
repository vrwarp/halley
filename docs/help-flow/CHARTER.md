# The help flow: charter

This charter governs all work on Halley's help flow: ideation, design, review and building. Every
persona, reviewer and builder reads it first and follows it. Earlier plans for this feature were
discarded because reviews drifted into other topics and cut what the owner asked for. This charter
exists to prevent that.

## 1. What the owner asked for, in their own words

These are the owner's messages from the moment they turned away from the self-improvement feature.
They are the source of truth. Nothing here may be paraphrased away.

1. "I'm starting to think that maybe this improvement idea is too complex. maybe we should have just
   sticked to a simpler idea around **filling feedback and making sure that enough information is
   gathered**. then maybe **a GitHub issue could be automatically opened and tracked** that way for
   a dev to pick up."
2. "having **an agent** could still be useful to **help clarify the issue and bring the best request
   to the developer**."
3. "I also think that maybe the agent could **'walk along side' the user** to really try to
   **understand what they're trying to do**."
4. "then it could **help with crafting feedback** and maybe also **helping the user along**."
5. "kind of more like **a tech support on top of everything** but with **access to more than just
   the website** and **without the goal of building one**."
6. "it'll be important to make the tech support **distinctive**, maybe it **shouldn't be a chat bot
   but more guided to get all the instrumentation needed**. it'll have to be **designed for when
   most things are broken**."
7. "it needs to be able to **pass logs and telemetry**."
8. "ideally maybe even **recreate a low or medium fidelity replay**."
9. "this is all running in a **high trust environment** so security must be considered
   **proportionately**."

## 2. The vision, distilled

A **distinctive tech-support experience inside Halley**. When someone in the church is stuck or
something breaks, an **agent walks alongside them**: it works out what they are trying to do,
gathers **all the instrumentation** (logs, telemetry, state, a **replay** of what happened) through
a **guided** experience rather than a chat, **helps them along** where it can, **crafts the
feedback**, and brings **the best possible request to the developer** as a **GitHub issue that is
opened and tracked automatically**. It has **access to more than the website** (Halley itself, its
server, its health, its history) but its goal is support, **not building the website**. It is
designed to keep working **when most things are broken**.

## 3. The requirements (fixed)

Every idea, design and review is judged by how well it serves these. None may be removed, weakened
to a token version, or postponed indefinitely. Only the owner can change this list.

| # | Requirement | From |
|---|---|---|
| R1 | Feedback is easy to give, and **enough information is gathered** automatically | 1 |
| R2 | A **GitHub issue is opened automatically and tracked** for the developer to pick up | 1 |
| R3 | An **agent clarifies the issue** and brings **the best request to the developer** | 2 |
| R4 | The agent **walks alongside** the person and **understands what they are trying to do** | 3 |
| R5 | The agent **helps craft the feedback** and **helps the person along** | 4 |
| R6 | It is **tech support on top of everything**, with **access to more than the website**, and does **not** try to build the website | 5 |
| R7 | It is **distinctive**: **guided, not a chatbot**, built to **gather all the instrumentation needed** | 6 |
| R8 | It is **designed for when most things are broken** | 6 |
| R9 | It **passes logs and telemetry** | 7 |
| R10 | It **recreates a replay**: low fidelity at least, **medium fidelity** explored seriously | 8 |
| R11 | Security is **proportionate** to a high-trust church: guard what leaves the church, nothing more | 9 |

## 4. Rules for everyone working on it

1. **Explore and ideate first.** The first job is to generate many ideas for each requirement, not
   to narrow them. Bold, distinctive ideas are wanted.
2. **Never cut a requirement.** You may propose *how* to meet it, combine ideas, sequence them, or
   flag risks. You may not argue a requirement away ("too much for one church", "nobody will use
   it", "do nothing instead"). If you believe a requirement is wrong, write it as a **question for
   the owner**; it stays in until the owner answers.
3. **"Proportionate" is not "smaller".** Proportionate security (R11) means not building defences
   against trusted members. It does not mean shrinking features.
4. **Stay inside the help flow.** These topics are **out of scope** and must not appear as ideas,
   conditions or work: preview isolation or sandboxing; releases, tags and update notices;
   repository settings and governance; database backups and update/rollback mechanics; publishing
   changes; deleting content; uptime monitoring. If one comes up, write one line under **Parked**
   and move on.
5. **Serve the real people.** Volunteers on phones, an office administrator, people who email in,
   and the developer (the owner, who runs the one install) are all users of this flow.
6. **Be concrete.** Ideas describe what a person sees, taps and receives, and what the developer
   gets, with examples.
7. **Privacy rule (R11):** nothing personal (names, email addresses, page text, titles, what people
   type) goes to GitHub or leaves the church; logs, telemetry and replays sent to the developer are
   built from allowlisted, non-personal data. Inside the church, trust people.

## 5. The process

1. **Ideation** (now): each persona independently generates ideas for every requirement and every
   moment of the flow. No critique.
2. **Synthesis**: the ideas are combined into a concept that serves every requirement, with options
   where ideas compete. Nothing that serves a requirement is dropped silently.
3. **Concept review**: personas score each requirement (how well served, 1 to 5) and say how to
   raise the score. Concerns that would cut something become questions for the owner.
4. **Owner check-in**: the concept and the questions go to the owner before anything is built.
5. **Build, walkthrough, review**: built in slices; each slice shown in a real walkthrough and
   reviewed against this charter.

## 6. Moments of the flow (use these to organise ideas)

- **M1 Stuck**: someone can't do what they are trying to do (nothing technically broken).
- **M2 Broken**: an error, a crash, a hang, a part of Halley down.
- **M3 Most things broken**: the server, the AI, the network or email down.
- **M4 Walking alongside**: the agent understanding the goal and helping.
- **M5 Giving feedback**: crafting what goes to the people who help, and to the developer.
- **M6 Gathering instrumentation**: logs, telemetry, state, replay.
- **M7 The developer**: the GitHub issue opened, tracked, worked on and closed, and the person told.
- **M8 Getting an answer**: the person learns what happened and what to do.
