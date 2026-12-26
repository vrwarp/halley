import { Check, Copy, Download } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api, type EmailSettingsDto, type EmailStatusDto, type SetupCheckDto } from '../api.js';
import { btn, btnDark, btnQuiet, Card, ErrorNote, field, Labelled, SavedNote, useAction } from './ui.js';

interface Props {
  status: EmailStatusDto;
  save: (patch: Partial<EmailSettingsDto>) => Promise<void>;
  reload: () => Promise<void>;
  /** Leaves the setup, for the mail or the connection. */
  onDone: () => void;
}

type TestResult = { access: { ok: boolean; detail: string }; canary: { ok: boolean; detail: string } | null };

/** Connecting Halley to Microsoft 365: shown until email works, and again under Change setup. */
export function SetupSection({ status, save, reload, onDone }: Props) {
  const s = status.settings;
  const hasCert = Boolean(status.cert.active || status.cert.pending);
  const done = [
    Boolean(s.mailbox && s.internalDomains.length && s.canaryMailbox),
    Boolean(s.tenantId && s.clientId && hasCert),
    status.configured && !status.cert.pending && status.canary?.ok === true,
    status.mode === 'on',
  ];
  const running = done.every(Boolean);
  // Only the person moves on: a step that is done stays open, so its result can be read
  const [current, setCurrent] = useState<number | null>(running ? null : done.indexOf(false));
  const problems = status.mode === 'off' ? [] : status.issues.filter((i) => i.severity === 'problem');
  const next = (from: number) => setCurrent(running ? null : from + 1);
  const reopen = (n: number, label: string) =>
    current !== n && done[n] ? (
      <button type="button" className={btnQuiet} onClick={() => setCurrent(n)}>
        {label}
      </button>
    ) : null;

  return (
    <>
      <div>
        <h2 className="text-xl font-bold leading-tight text-stone-900">{running ? 'Microsoft 365 setup' : 'Set up email requests'}</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-stone-600">
          {running
            ? 'Email keeps working while you change this. Test the connection when you are done.'
            : 'Staff write to a church address and Halley starts the draft. One-time setup takes about 30 minutes. You need a Microsoft 365 admin account and a computer with PowerShell 7. Nothing goes live until the last step.'}
        </p>
      </div>
      {problems.map((p) => (
        <ErrorNote key={p.text}>{p.text}</ErrorNote>
      ))}
      <Card>
        <ol className="divide-y divide-stone-200">
          <Step n={1} open={current === 0} done={done[0]!} title="Choose the mailbox" closed={done[0] ? `${s.mailbox}, for mail from ${s.internalDomains.join(', ')}` : 'The address staff write to.'} action={reopen(0, 'Change')}>
            <MailboxStep settings={s} save={save} onNext={() => next(0)} />
          </Step>
          <Step
            n={2}
            open={current === 1}
            done={done[1]!}
            title="Run the setup script in Microsoft 365"
            closed={done[1] ? 'Halley has the two IDs from the script.' : 'It creates the mailbox and gives Halley access to that one mailbox only.'}
            action={reopen(1, 'Run it again')}
          >
            <ScriptStep status={status} save={save} reload={reload} needsCertificate={!hasCert} canContinue={done[1]!} onNext={() => next(1)} />
          </Step>
          <Step n={3} open={current === 2} done={done[2]!} title="Test the connection" closed={done[2] ? 'Halley opens its own mailbox and no other.' : "Halley signs in, opens its mailbox, and proves it can't open any other."} action={reopen(2, 'Test again')}>
            <TestStep status={status} reload={reload} canContinue={done[2]!} onNext={() => next(2)} />
          </Step>
          <Step n={4} open={current === 3} done={done[3]!} title="Try it, then switch on" closed={done[3] ? 'Email is on.' : 'In a dry run, Halley notes what it would do with each email and sends nothing.'}>
            <SwitchOnStep status={status} save={save} onDone={onDone} />
          </Step>
        </ol>
      </Card>
    </>
  );
}

/** A new certificate for a connection that already works. The old one stays in use until the new one passes. */
export function RenewSection({ status, save, reload, onDone }: Props) {
  const [step, setStep] = useState(0);
  const [startedWith] = useState(status.cert.active?.thumbprint ?? null);
  const active = status.cert.active;
  const renewed = Boolean(active && !status.cert.pending && active.thumbprint !== startedWith);
  return (
    <>
      <div>
        <h2 className="text-xl font-bold leading-tight text-stone-900">Renew the certificate</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-stone-600">
          Takes about 10 minutes. You need the Microsoft 365 admin account and a computer with PowerShell 7. The old certificate stays in use until the new one passes the test, so email keeps working.
        </p>
      </div>
      <Card>
        <ol className="divide-y divide-stone-200">
          <Step n={1} open={step === 0} done={step > 0} title="Run the setup script again" closed="The new certificate is in Microsoft 365." action={step > 0 && !renewed ? <button type="button" className={btnQuiet} onClick={() => setStep(0)}>Run it again</button> : null}>
            <ScriptStep status={status} save={save} reload={reload} needsCertificate={!status.cert.pending} canContinue={Boolean(status.cert.pending)} onNext={() => setStep(1)} />
          </Step>
          <Step n={2} open={step === 1} done={renewed} title="Test the new certificate" closed="Halley switches to it only if the test passes.">
            {renewed ? (
              <>
                <SavedNote>The new certificate is in use until {new Date(active!.notAfter).toLocaleDateString('en-US', { dateStyle: 'long' })}.</SavedNote>
                <button type="button" className={`${btnDark} self-start`} onClick={onDone}>
                  Back to Connection
                </button>
              </>
            ) : (
              <TestStep status={status} reload={reload} canContinue={false} onNext={onDone} />
            )}
          </Step>
        </ol>
      </Card>
    </>
  );
}

function Step({ n, title, open, done, closed, action, children }: { n: number; title: string; open: boolean; done: boolean; closed: string; action?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-5 sm:gap-4 sm:px-6" aria-current={open ? 'step' : undefined}>
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${done ? 'bg-emerald-100 text-emerald-700' : open ? 'bg-stone-900 text-white' : 'border border-stone-300 text-stone-500'}`}
      >
        {done ? <Check className="h-4 w-4" aria-label="Done" /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-x-3">
          <h2 className={`text-base font-semibold leading-7 ${open || done ? 'text-stone-900' : 'text-stone-600'}`}>{title}</h2>
          {action && <div className="-my-1.5 shrink-0">{action}</div>}
        </div>
        {open ? <div className="mt-3 flex flex-col gap-5">{children}</div> : <p className="break-words text-sm leading-relaxed text-stone-600">{closed}</p>}
      </div>
    </li>
  );
}

function MailboxStep({ settings: s, save, onNext }: { settings: EmailSettingsDto; save: Props['save']; onNext: () => void }) {
  const [mailbox, setMailbox] = useState(s.mailbox);
  const [domains, setDomains] = useState(s.internalDomains.join(', '));
  const [canary, setCanary] = useState(s.canaryMailbox);
  const [problem, setProblem] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const submit = async () => {
    const list = domains.split(',').map((d) => d.trim().replace(/^@/, '')).filter(Boolean);
    if (!mailbox.includes('@') || !canary.includes('@') || list.length === 0) return setProblem('Fill in all three.');
    if (mailbox.trim().toLowerCase() === canary.trim().toLowerCase()) return setProblem("The test mailbox must be different from Halley's.");
    setProblem(null);
    if (await run(() => save({ mailbox, canaryMailbox: canary, internalDomains: list }))) onNext();
  };
  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Labelled label="Halley's mailbox" hint="The script creates it as a shared mailbox, which needs no license.">
        <input type="email" className={`${field} w-full`} value={mailbox} onChange={(e) => setMailbox(e.target.value)} placeholder="halley@church.org" />
      </Labelled>
      <Labelled label="Church domains" hint="What comes after the @ in staff addresses. Mail that uses them must prove it came from inside your Microsoft 365. Separate multiple domains with commas.">
        <input className={`${field} w-full`} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="church.org" />
      </Labelled>
      <Labelled label="Test mailbox" hint="Any other mailbox at your church. Halley tries to open it to prove it can't.">
        <input type="email" className={`${field} w-full`} value={canary} onChange={(e) => setCanary(e.target.value)} placeholder="office@church.org" />
      </Labelled>
      {(problem || error) && <ErrorNote>{problem ?? error}</ErrorNote>}
      <button type="submit" className={`${btnDark} self-start`} disabled={busy}>
        Save and continue
      </button>
    </form>
  );
}

function ScriptStep({
  status,
  save,
  reload,
  needsCertificate,
  canContinue,
  onNext,
}: {
  status: EmailStatusDto;
  save: Props['save'];
  reload: Props['reload'];
  /** Downloading the certificate makes a new one first. */
  needsCertificate: boolean;
  canContinue: boolean;
  onNext: () => void;
}) {
  const s = status.settings;
  const [checks, setChecks] = useState<SetupCheckDto[] | null>(null);
  const [typing, setTyping] = useState(false);
  const [tenantId, setTenantId] = useState(s.tenantId);
  const [clientId, setClientId] = useState(s.clientId);
  const { busy, error, setError, run } = useAction();
  const fileRef = useRef<HTMLInputElement>(null);
  // A clean process (no profile): Azure Cloud Shell's profile loads the Az modules, whose libraries clash with Exchange's
  const command = `pwsh -NoProfile -File ./setup-mail.ps1 -Mailbox ${s.mailbox} -CanaryMailbox ${s.canaryMailbox} -CertificatePath ./halley-mail.cer`;
  const failed = checks?.some((c) => c.level === 'fail');

  const downloadCertificate = () =>
    run(async () => {
      if (needsCertificate) {
        await api.generateEmailCert();
        await reload();
      }
      const a = document.createElement('a');
      a.href = '/api/admin/email/cert.cer';
      a.download = 'halley-mail.cer';
      a.click();
    });
  const upload = (file: File | undefined) => {
    if (!file) return;
    void run(async () => {
      setChecks(null);
      setChecks((await api.uploadEmailSetupReport(await file.text())).checks);
      await reload();
    });
  };
  const saveIds = async () => {
    if (!tenantId.trim() || !clientId.trim()) return setError('Fill in both IDs.');
    if (await run(() => save({ tenantId: tenantId.trim(), clientId: clientId.trim() }))) onNext();
  };

  return (
    <>
      <p className="text-sm leading-relaxed text-stone-600">The script creates the mailbox and gives Halley access to that one mailbox only. It is safe to run again.</p>
      <Part title="Download both files into the same folder">
        <div className="flex flex-wrap gap-2">
          <a className={btn} href="/api/admin/email/setup-script" download="setup-mail.ps1">
            <Download className="h-4 w-4" aria-hidden="true" /> setup-mail.ps1
          </a>
          <button type="button" className={btn} disabled={busy} onClick={() => void downloadCertificate()}>
            <Download className="h-4 w-4" aria-hidden="true" /> halley-mail.cer
          </button>
        </div>
      </Part>
      <Part title="Run this in that folder">
        <CopyLine text={command} what="the command" />
      </Part>
      <Part title="Give Halley the result">
        <p className="text-sm leading-relaxed text-stone-600">The script saves a file starting with halley-mail-setup and ending in .json. Halley reads the two IDs from it and checks every step.</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            aria-label="Setup result"
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button type="button" className={canContinue ? btn : btnDark} disabled={busy} onClick={() => fileRef.current?.click()}>
            Choose the file
          </button>
          {!typing && (
            <button type="button" className={btnQuiet} onClick={() => setTyping(true)}>
              Type the IDs instead
            </button>
          )}
        </div>
      </Part>
      {typing && (
        <form
          noValidate
          className="flex flex-col gap-4 rounded-[14px] border border-stone-300 bg-[#FAF9F7] p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void saveIds();
          }}
        >
          <p className="text-sm leading-relaxed text-stone-600">The script prints both at the end.</p>
          <Labelled label="Tenant ID">
            <input className={`${field} w-full`} value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
          </Labelled>
          <Labelled label="App (client) ID">
            <input className={`${field} w-full`} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
          </Labelled>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnDark} disabled={busy}>
              Save and continue
            </button>
            <button type="button" className={btnQuiet} onClick={() => setTyping(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {checks && <Checks checks={checks} />}
      {failed && <p className="text-sm leading-relaxed text-stone-600">Fix what failed, then run the script again. It is safe to repeat.</p>}
      {canContinue && !typing && !failed && (
        <button type="button" className={`${btnDark} self-start`} disabled={busy} onClick={onNext}>
          Continue
        </button>
      )}
    </>
  );
}

function Checks({ checks }: { checks: SetupCheckDto[] }) {
  const bad = checks.filter((c) => c.level !== 'ok');
  const good = checks.length - bad.length;
  return (
    <div className="flex flex-col gap-2">
      {good > 0 && (
        <SavedNote>
          {good} check{good === 1 ? '' : 's'} passed
        </SavedNote>
      )}
      {bad.map((c) => (
        <p key={`${c.label}:${c.detail}`} className={`rounded-[10px] border px-3 py-2 text-sm leading-relaxed ${c.level === 'fail' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
          <strong className="font-semibold">{c.label}:</strong> <span className="break-words">{c.detail}</span>
        </p>
      ))}
    </div>
  );
}

function TestStep({ status, reload, canContinue, onNext }: { status: EmailStatusDto; reload: Props['reload']; canContinue: boolean; onNext: () => void }) {
  const [result, setResult] = useState<TestResult | null>(null);
  const { busy, error, run } = useAction();
  const test = () =>
    run(async () => {
      setResult(null);
      // A new certificate goes into use only when Halley can sign in with it
      const activated = status.cert.pending ? await api.activateEmailCert() : null;
      setResult(activated && !activated.ok ? { access: activated, canary: null } : await api.testEmailConnection());
      await reload();
    });
  const passed = result?.access.ok && result.canary?.ok !== false;
  return (
    <>
      <p className="text-sm leading-relaxed text-stone-600">Halley signs in, opens its mailbox, and tries to open {status.settings.canaryMailbox || 'the test mailbox'}, which must be refused.</p>
      {result && (
        <ul className="flex flex-col gap-2 text-sm">
          <ResultLine ok={result.access.ok} text={result.access.detail} />
          {result.canary && <ResultLine ok={result.canary.ok} text={result.canary.detail} />}
        </ul>
      )}
      {result && !passed && <p className="text-sm leading-relaxed text-stone-600">Microsoft 365 can take up to 2 hours to apply new permissions. If you just ran the script, wait a while and test again.</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={canContinue ? btn : btnDark} disabled={busy} onClick={() => void test()}>
          {busy ? 'Testing…' : result || canContinue ? 'Test again' : 'Test the connection'}
        </button>
        {canContinue && (
          <button type="button" className={btnDark} disabled={busy} onClick={onNext}>
            Continue
          </button>
        )}
      </div>
    </>
  );
}

function ResultLine({ ok, text }: { ok: boolean; text: string }) {
  return <li>{ok ? <SavedNote>{text}</SavedNote> : <ErrorNote>{text}</ErrorNote>}</li>;
}

function SwitchOnStep({ status, save, onDone }: { status: EmailStatusDto; save: Props['save']; onDone: () => void }) {
  const { busy, error, run } = useAction();
  const dry = status.mode === 'dry_run';
  const to = (mode: EmailSettingsDto['mode']) => void run(() => save({ mode })).then((ok) => ok && onDone());
  return (
    <>
      <p className="text-sm leading-relaxed text-stone-600">
        {dry
          ? 'The dry run is on. Look under Mail to see what Halley would do with each email. When you are happy with it, switch email on: Halley then works through the mail from the dry run too.'
          : 'In a dry run, Halley reads every email and notes what it would do, but starts no drafts and sends nothing. Let it run for a few days, look at the mail, and then switch email on.'}
      </p>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-wrap gap-2">
        {dry ? (
          <button type="button" className={btn} onClick={onDone}>
            See the mail
          </button>
        ) : (
          <button type="button" className={btnDark} disabled={busy} onClick={() => to('dry_run')}>
            Start a dry run
          </button>
        )}
        <button type="button" className={dry ? btnDark : btn} disabled={busy} onClick={() => to('on')}>
          Switch on
        </button>
      </div>
    </>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-stone-900">{title}</h3>
      {children}
    </div>
  );
}

export function CopyLine({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2500);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <div>
      <div className="flex items-start gap-2 rounded-xl bg-stone-900 py-2 pl-4 pr-2">
        <code className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere] font-mono text-[13px] leading-relaxed text-stone-100">{text}</code>
        <button
          type="button"
          aria-label={`Copy ${what}`}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-stone-100 hover:bg-stone-700"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => setState('copied'),
              () => setState('failed'),
            )
          }
        >
          {state === 'copied' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </button>
      </div>
      <p role="status" className={`text-[13px] text-stone-600 ${state === 'idle' ? 'sr-only' : 'mt-1'}`}>
        {state === 'copied' ? 'Copied.' : state === 'failed' ? "Your browser didn't allow copying. Select the text and copy it manually." : ''}
      </p>
    </div>
  );
}
