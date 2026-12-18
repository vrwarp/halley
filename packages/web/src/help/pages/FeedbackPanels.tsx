/**
 * A case's two renderings in the app:
 *
 * - `PersonPanel`: what was sent (or will be), the screenshots, and the exact text that went to GitHub;
 * - `DeveloperPanel` (admins): the brief, the stitched trace, the unmasked trail and Copy everything
 *   for my coding agent.
 */
import { type HelpCaseDetail, type HelpDeveloperCase, type HelpReceipt } from '@halley/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', noteInk: '#7A4B00' };

function Section({ title, children, testId }: { title: string | null; children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="rounded-2xl border bg-white p-5 text-sm" style={{ borderColor: C.border }}>
      {title && <h2 className="text-sm font-semibold">{title}</h2>}
      <div className={title ? 'mt-2' : undefined}>{children}</div>
    </section>
  );
}

async function copy(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(text);
}

// ---------------------------------------------------------------------------------------------
// For the person
// ---------------------------------------------------------------------------------------------

export function PersonPanel({ detail }: { detail: HelpCaseDetail }) {
  const [receipt, setReceipt] = useState<HelpReceipt | null>(null);
  const [exact, setExact] = useState(false);
  // Gone to the developer: the receipt is in the past tense (fix round 11: "What was sent" before it went)
  const went = Boolean(detail.issue || receipt?.confirmed || receipt?.outward.state === 'sent');
  useEffect(() => {
    helpApi.receipt(detail.code).then(setReceipt).catch((err) => console.warn('[halley] help: the receipt could not be read', err));
  }, [detail.code, detail.updatedAt]);
  if (!receipt) return null;
  return (
    <Section title={went ? 'What was sent' : 'What will be sent'} testId="help-case-receipt">
      <p className="leading-relaxed whitespace-pre-line">{receipt.sentence}</p>
      {receipt.attachments.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {receipt.attachments.map((a) => (
            <li key={a.id}>
              <img alt="Your screenshot" className="max-h-48 rounded-xl" src={helpApi.attachmentUrl(detail.code, a.id)} />
            </li>
          ))}
        </ul>
      )}
      <button type="button" data-testid="help-case-what-leaves" onClick={() => setExact((v) => !v)} className="mt-3 text-left text-xs underline-offset-4 hover:underline" style={{ color: C.soft }}>
        {receipt.outward.line} {receipt.outward.body ? (exact ? 'Hide' : 'See exactly what went') : ''}
      </button>
      {exact && receipt.outward.body && <pre className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#FAF9F7] p-2 text-xs">{`${receipt.outward.title}\n${receipt.outward.labels.join(', ')}\n\n${receipt.outward.body}`}</pre>}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// For the developer
// ---------------------------------------------------------------------------------------------

export function DeveloperPanel({ detail }: { detail: HelpCaseDetail }) {
  const [dev, setDev] = useState<HelpDeveloperCase | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    helpApi
      .developerCase(detail.code)
      .then(setDev)
      .catch((err) => setNotice(plainHelpError(err)));
  }, [detail.code, detail.updatedAt]);
  if (!dev) return notice ? <p className="text-sm text-red-700">{notice}</p> : null;
  const b = dev.brief;
  const row = (label: string, value: ReactNode) => (
    <div className="grid grid-cols-[9rem_1fr] gap-2 border-t py-1.5" style={{ borderColor: C.border }}>
      <dt className="text-xs font-semibold" style={{ color: C.soft }}>
        {label}
      </dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <div className="flex flex-col gap-4" data-testid="help-developer">
      <Section title="The brief" testId="help-brief">
        <p data-testid="help-brief-triage" className="font-medium" style={{ color: C.ink }}>
          {b.triage}
        </p>
        <dl className="mt-2">
          {row('Goal', b.goal.text)}
          {row('What happened', b.whatHappened)}
          {b.expected && row('Expected', b.expected)}
          {/* Not drawn empty (fix round 9: a case with no device has no steps or evidence) */}
          {b.steps.length > 0 && row('Steps', <ol className="list-decimal pl-5">{b.steps.map((s, i) => <li key={`${s}-${i}`}>{s}</li>)}</ol>)}
          {b.evidence.length > 0 && row('Evidence', <ul>{b.evidence.map((e, i) => <li key={i}>{e.text}</li>)}</ul>)}
          {row('Already tried', b.alreadyTried.length ? <ul>{b.alreadyTried.map((t) => <li key={t}>{t}</li>)}</ul> : 'Nothing')}
          {row('Suspected component', b.component)}
          {row('Likely cause', `${b.likelyCause.text}${b.likelyCause.codeArea ? ` · ${b.likelyCause.codeArea}` : ''}`)}
          {row('Questions', b.questions.length ? <ul>{b.questions.map((q) => <li key={q}>{q}</li>)}</ul> : 'None')}
          {row('They think', b.personThinks ?? 'Not asked')}
          {row('Would prove it', b.wouldProve)}
          {row('Severity', b.severity.words)}
          {row('Since last good', b.sinceLastGood ?? 'Not known')}
        </dl>
        {/* Nothing to replay on a failure in front of Halley or a stuck case (fix round 6) */}
        {!dev.noReplay && (
          <p className="mt-3 text-xs" style={{ color: C.soft }} data-testid="help-dev-repro">
            Reproduce it: <code>pnpm repro --case {detail.code}</code> (typed text becomes placeholders; nothing personal is in it).
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="help-copy-for-agent"
            onClick={() => void copy(dev.forCodingAgent).then(() => setNotice('Copied. Paste it to your coding agent.'))}
            className="min-h-11 rounded-2xl px-4 text-sm font-semibold text-white"
            style={{ background: C.accent }}
          >
            Copy everything for my coding agent
          </button>
          {notice && <span className="text-xs" style={{ color: C.accent }}>{notice}</span>}
        </div>
      </Section>
      {dev.trace.length > 0 && (
        <Section title="The stitched trace" testId="help-dev-trace">
          {/* The failing request is marked and scrolled to; routine polling is one count line (fix round 1) */}
          <ul className="max-h-80 overflow-y-auto font-mono text-xs" ref={(el) => el?.querySelector('[data-failed="true"]')?.scrollIntoView?.({ block: 'center' })}>
            {dev.trace.map((t, i) => (
              <li key={i} data-failed={t.failed ? 'true' : undefined} className={t.failed ? 'rounded px-1 font-semibold' : undefined} style={{ color: t.failed ? '#B42318' : t.side === 'server' ? C.noteInk : C.ink, background: t.failed ? '#FDECEA' : undefined }}>
                {t.at.slice(11, 23)} {t.side === 'device' ? 'device' : 'server'} {t.text}
                {t.requestId ? ` [${t.requestId}]` : ''}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="What they did and said (inside Halley only)" testId="help-dev-trail">
        <ul className="flex flex-col gap-1">
          {dev.trail.map((t, i) => (
            <li key={i} className="whitespace-pre-line">
              {t}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
