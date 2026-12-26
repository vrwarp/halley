import { ChevronDown } from 'lucide-react';
import { Fragment, useId, useState } from 'react';
import type { EmailThreadDisplay, EmailThreadMessage } from './ChatMessageContent.js';

const chip = 'rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900';

const URL_RE = /(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/** Email text with its links clickable. */
function LinkedText({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-amber-800 underline decoration-amber-400/70 underline-offset-2 [overflow-wrap:anywhere]">
            {part}
          </a>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

function EmailMessage({ msg, label, emptyText = 'No text in this email.' }: { msg: EmailThreadMessage; label?: string; emptyText?: string }) {
  if (msg.halley) {
    return <p className="text-[11px] italic text-stone-500">Halley&apos;s earlier reply{msg.sent ? ` · ${msg.sent}` : ''}</p>;
  }
  const who = [msg.from ?? 'Unknown sender', msg.role].filter(Boolean).join(' · ');
  return (
    <div className="space-y-1">
      <div className="text-[11px] leading-snug text-stone-500">
        {label && <span className="font-semibold text-stone-700">{label} </span>}
        <span className="font-medium text-stone-700">{who}</span>
        {msg.sent && <span> · {msg.sent}</span>}
        {msg.forwarded && <span> · forwarded</span>}
        {msg.subject && <div className="text-stone-600">{msg.subject}</div>}
      </div>
      {msg.text ? (
        <p className="max-h-72 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-stone-800 [overflow-wrap:anywhere]">
          <LinkedText text={msg.text} />
        </p>
      ) : (
        <p className="text-xs italic text-stone-500">{emptyText}</p>
      )}
    </div>
  );
}

type Panel = 'email' | 'earlier';

/**
 * The one tag that opens the email panel. A message built from several emails has several senders,
 * but there is one panel, so there is one tag naming them.
 */
export function emailChipLabel(senders: string[]): string {
  if (senders.length === 0) return 'Email';
  if (senders.length === 1) return `Email from ${senders[0]}`;
  if (senders.length === 2) return `Emails from ${senders[0]} and ${senders[1]}`;
  return `Emails from ${senders[0]}, ${senders[1]}, and ${senders.length - 2} more`;
}

/**
 * The tags above a user's chat bubble. On an email turn, "Email from …" opens the email itself (the
 * sender's own words, then anything they forwarded) and "N earlier messages" opens the rest of the
 * thread history that came along with it.
 */
export function UserMessageBadges({ badges, email }: { badges: string[]; email?: EmailThreadDisplay }) {
  const [open, setOpen] = useState<Panel | null>(null);
  const panelId = useId();
  const earlier = email?.earlier.length ?? 0;
  if (badges.length === 0 && !email) return null;
  const toggle = (key: string, label: string, panel: Panel) => (
    <button
      key={key}
      type="button"
      aria-expanded={open === panel}
      aria-controls={panelId}
      onClick={() => setOpen((v) => (v === panel ? null : panel))}
      className={`${chip} inline-flex items-center gap-0.5 hover:border-amber-300 hover:bg-amber-100 ${open === panel ? 'border-amber-400 bg-amber-100' : ''}`}
    >
      {label}
      <ChevronDown className={`h-3 w-3 transition-transform ${open === panel ? 'rotate-180' : ''}`} />
    </button>
  );
  return (
    <>
      <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
        {email && toggle('email', emailChipLabel(email.senders), 'email')}
        {email && earlier > 0 && toggle('earlier', `${earlier} earlier message${earlier === 1 ? '' : 's'}`, 'earlier')}
        {badges.map((b, idx) => (
          <span key={idx} className={chip}>
            {b}
          </span>
        ))}
      </div>
      {email && open && (
        <div id={panelId} className="w-full max-w-[85%] space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-3 text-left">
          {open === 'earlier' ? (
            email.earlier.map((m, i) => <EmailMessage key={`e${i}`} msg={m} />)
          ) : (
            <>
              {email.requests.map((m, i) => (
                <EmailMessage
                  key={`r${i}`}
                  msg={m}
                  label={email.requests.length > 1 ? `Email ${i + 1} of ${email.requests.length} ·` : undefined}
                  emptyText={email.forwarded.length ? 'No message of their own, just the forward.' : 'No message of their own.'}
                />
              ))}
              {email.forwarded.map((m, i) => (
                <div key={`f${i}`} className="border-l-2 border-amber-300 pl-3">
                  <EmailMessage msg={m} />
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}
