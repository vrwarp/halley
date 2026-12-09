export const meta = {
  name: 'halley-help-round',
  description: 'One round: each persona asks a mock Halley one question; graders check every answer against the source code',
  phases: [
    { title: 'Answer', detail: 'one mock Halley per question', model: 'haiku' },
    { title: 'Grade', detail: 'graders check every claim against the source code', model: 'sonnet' },
  ],
}

const ROOT = '/home/user/halley'
const ANSWER = {
  type: 'object',
  properties: { topics_read: { type: 'array', items: { type: 'string' } }, answer: { type: 'string' } },
  required: ['topics_read', 'answer'],
}
const GRADES = {
  type: 'object',
  properties: {
    grades: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          verdict: { type: 'string', enum: ['correct', 'partial', 'wrong', 'invented', 'correctly_declined', 'wrongly_declined'] },
          false_claims: { type: 'array', items: { type: 'string' } },
          missing: { type: 'string' },
          cause: { type: 'string', enum: ['none', 'doc_gap', 'doc_error', 'agent_misread', 'question_unanswerable'] },
        },
        required: ['index', 'verdict', 'false_claims', 'missing', 'cause'],
      },
    },
  },
  required: ['grades'],
}

const items = args.items
const answered = await parallel(
  items.map((x) => () =>
    agent(
      `Read ${ROOT}/docs/help/eval/simulated-halley.md and follow it as your instructions, with these differences: the help documents are under ${ROOT}/docs/help/ (use that absolute path), and you return your result through the structured output instead of the two text lines (topics_read = the topics you read, answer = your reply to the user).${x.dev ? ' This user has "Wording: Developer" selected: be concise and direct, technical terms are fine, and you may use the "Technical notes" sections of the help.' : ''}\n\nThe user's message:\n\n${x.question}`,
      { label: `answer:${x.persona}`, phase: 'Answer', schema: ANSWER, model: 'haiku' },
    ).then((a) => ({ ...x, topics_read: a ? a.topics_read : [], answer: a ? a.answer : '(no answer: agent failed)' })),
  ),
)
const flat = answered.map((a, i) => a || { ...items[i], topics_read: [], answer: '(no answer: agent failed)' })
const batches = []
for (let b = 0; b < flat.length; b += 8) batches.push(flat.slice(b, b + 8))
const graded = await parallel(
  batches.map((batch, bi) => () => {
    const listing = batch.map((x, i) => `### ${i + 1}\nUSER IS: ${x.who}${x.dev ? ' (The assistant was told this user wants technical answers.)' : ' (The assistant was told to answer this user in plain, non-technical language, so do not mark the answer down for avoiding technical terms.)'}\nBACKGROUND THE ASSISTANT DID NOT SEE (the user's situation, for your understanding only): ${x.situation}\nUSER: ${x.question}\nASSISTANT: ${x.answer}`).join('\n\n')
    return agent(
      `You are fact-checking answers an AI assistant gave to users of the Halley web app (repository at ${ROOT}). The app's real behaviour is defined by the source code under ${ROOT}/packages (web UI in packages/web/src, in-preview editing in packages/astro-dev-edit/src, server in packages/control-plane/src and packages/workspace-runner/src; ${ROOT}/README.md and ${ROOT}/docs/email-intake.md and ${ROOT}/docs/background-checks.md are also authoritative). Do NOT read or trust anything under ${ROOT}/docs/help: that is the material being evaluated.\n\nThe assistant saw only the USER message: not the background, not the user's role, device or screen. Do not mark an answer down for failing to know something that appears only in the background; when the message alone is ambiguous, an answer that covers the plausible readings, or asks which applies while still giving the useful facts, counts as correct. Do mark it down for stating a guess about the user's situation as fact. For each numbered exchange, check every factual claim in the ASSISTANT's answer against the source (grep for the labels and messages it names, read the relevant code). Verdicts:\n- correct: answers what the user needed; every claim holds.\n- partial: nothing false, but it misses the main thing the user needed, or hedges where the code gives a clear answer.\n- wrong: contains a claim about behaviour that the code contradicts.\n- invented: names a button, menu, setting or feature that does not exist, or states something about the user's own data it could not know.\n- correctly_declined: the user asked about something the app does not have and the assistant said so (or said it was not sure) without inventing steps.\n- wrongly_declined: the assistant said it was not sure or that it is not possible, but the app does support it.\nFor each false claim give the claim and the contradicting file and line, in under 50 words. In missing, say in under 50 words what a complete answer needed (empty string if nothing). For cause on a non-correct answer: doc_gap or doc_error if the answer looks like it faithfully relayed incomplete or wrong source material, agent_misread if it looks like the assistant's own slip, question_unanswerable if no good answer exists; none otherwise. Be strict and specific. Return one grade per exchange with index 1 to ${batch.length}.\n\n${listing}`,
      { label: `grade:${bi + 1}`, phase: 'Grade', schema: GRADES, model: 'sonnet' },
    ).then((g) => batch.map((x, i) => ({ ...x, grade: (g && g.grades.find((r) => r.index === i + 1)) || null })))
  }),
)
const out = graded.map((g, bi) => g || batches[bi].map((x) => ({ ...x, grade: null }))).flat()
const tally = {}
for (const it of out) { const v = it.grade ? it.grade.verdict : 'ungraded'; tally[v] = (tally[v] || 0) + 1 }
log(`round ${args.round}: ${JSON.stringify(tally)}`)
return { round: args.round, tally, items: out }
