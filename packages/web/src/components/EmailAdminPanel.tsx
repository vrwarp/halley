import type { UserDto } from '@halley/shared';
import { AlertTriangle, CheckCircle2, Circle, Copy, Download, Mail, RefreshCw, Trash2 } from 'lucide-react';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { api, type EmailEventDto, type EmailLogRowDto, type EmailSettingsDto, type EmailStatusDto, type HeldEmailDto, type SetupCheckDto } from '../api.js';
import { errorMessage } from '../lib/retry.js';

type Tab = 'setup' | 'overview' | 'held' | 'log' | 'diagnostics' | 'people' | 'settings';

const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-50';
const btnDark = 'inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50';
const input = 'w-full rounded-lg border border-stone-300 bg-[#FAF9F7] px-3 py-2 text-sm outline-none focus:border-amber-600 focus:bg-white';

function Copyable({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-lg bg-stone-900 p-3">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-all text-xs text-stone-100">{text}</code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            },
            (err) => console.warn('copy failed', err),
          );
        }}
        className="shrink-0 rounded p-1 text-stone-300 hover:bg-stone-700"
        aria-label="Copy"
      >
        {copied ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}

function StepCard({ n, title, done, optional, children }: { n: number; title: string; done: boolean; optional?: boolean; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-stone-200 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
        {done ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Circle className="h-4 w-4 text-stone-300" />}
        <span className="text-stone-400">Step {n}</span> {title}
        {optional && <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-500">optional</span>}
      </h3>
      <div className="mt-3 space-y-3 text-sm text-stone-700">{children}</div>
    </section>
  );
}

/** Admin → Email: guided end-to-end setup, health, held mail, log, people and settings. */
export function EmailAdminPanel({ users, onOpenSession, onUsersChanged }: { users: UserDto[]; onOpenSession: (id: string) => void; onUsersChanged: () => void }) {
  const [status, setStatus] = useState<EmailStatusDto | null>(null);
  const [tab, setTab] = useState<Tab>('setup');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const st = await api.emailStatus();
      setStatus(st);
      return st;
    } catch (err) {
      setError(errorMessage(err));
      return null;
    }
  }, []);

  useEffect(() => {
    void load().then((st) => {
      if (st && st.mode !== 'off' && st.configured) setTab('overview');
    });
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await fn();
      if (ok) setNotice(ok);
      await load();
      return res;
    } catch (err) {
      setError(errorMessage(err));
      return null;
    }
  };

  const tabs: Array<[Tab, string]> = [
    ['setup', 'Setup wizard'],
    ['overview', 'Health'],
    ['held', `Held mail${status?.heldCount ? ` (${status.heldCount})` : ''}`],
    ['log', 'Email log'],
    ['diagnostics', 'Diagnostics'],
    ['people', 'People'],
    ['settings', 'Settings'],
  ];

  return (
    <section id="email" className="rounded-2xl border border-[#E7E5E4] bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-stone-900">Email requests</h2>
          <p className="mt-1 text-xs text-stone-500">
            Staff email {status?.settings.mailbox || 'the Halley mailbox'}; the first email in a thread starts a draft, later emails wait for review. Email can never publish.
          </p>
        </div>
        {status && status.mode !== 'on' && (
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
              status.mode === 'dry_run' ? 'bg-amber-100 text-amber-800' : 'bg-stone-100 text-stone-600'
            }`}
          >
            {status.mode === 'dry_run' ? 'Dry run' : 'Off'}
          </span>
        )}
      </div>
      {status && status.warnings.length > 0 && (
        <div className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          {status.warnings.map((w) => (
            <p key={w} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {w}
            </p>
          ))}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-1 border-b border-stone-100" role="tablist">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-3 py-2 text-xs font-semibold ${tab === k ? 'border-stone-900 text-stone-900' : 'border-transparent text-stone-500 hover:text-stone-800'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}
      {notice && <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{notice}</p>}
      <div className="mt-4">
        {!status ? (
          <p className="text-sm text-stone-500">Loading…</p>
        ) : tab === 'setup' ? (
          <SetupWizard status={status} users={users} run={run} onUsersChanged={onUsersChanged} />
        ) : tab === 'overview' ? (
          <Overview status={status} run={run} />
        ) : tab === 'held' ? (
          <HeldMailList users={users} onOpenSession={onOpenSession} onChanged={() => void load()} />
        ) : tab === 'log' ? (
          <EmailLog onOpenSession={onOpenSession} />
        ) : tab === 'diagnostics' ? (
          <Diagnostics />
        ) : tab === 'people' ? (
          <People status={status} users={users} run={run} onUsersChanged={onUsersChanged} />
        ) : (
          <SettingsForm status={status} users={users} run={run} />
        )}
      </div>
    </section>
  );
}

type RunFn = (fn: () => Promise<unknown>, ok?: string) => Promise<unknown>;

function SetupWizard({ status, users, run, onUsersChanged }: { status: EmailStatusDto; users: UserDto[]; run: RunFn; onUsersChanged: () => void }) {
  const s = status.settings;
  const [mailbox, setMailbox] = useState(s.mailbox);
  const [domains, setDomains] = useState(s.internalDomains.join(', '));
  const [canary, setCanary] = useState(s.canaryMailbox);
  const [tenantId, setTenantId] = useState(s.tenantId);
  const [clientId, setClientId] = useState(s.clientId);
  const [test, setTest] = useState<{ access: { ok: boolean; detail: string }; canary: { ok: boolean; detail: string } | null } | null>(null);
  const [activation, setActivation] = useState<{ ok: boolean; detail: string } | null>(null);
  const basicsDone = Boolean(s.mailbox && s.internalDomains.length && s.canaryMailbox);
  const certDone = Boolean(status.cert.active || status.cert.pending);
  const idsDone = Boolean(s.tenantId && s.clientId);
  const connected = Boolean(status.cert.active && status.configured);
  const staffCount = status.staffEditors.filter((u) => !u.isAdmin).length;
  const httpsPublic = status.webhook.url.startsWith('https://');
  // A clean process (no profile): Azure Cloud Shell's profile loads the Az modules, whose libraries clash with Exchange's
  const command = `pwsh -NoProfile -File ./setup-mail.ps1 -Mailbox ${s.mailbox || 'halley@church.org'} -CanaryMailbox ${s.canaryMailbox || 'office@church.org'} -CertificatePath ./halley-mail.cer`;

  return (
    <div className="space-y-4">
      <p className="text-xs text-stone-500">
        About 30 minutes, once. You need a Microsoft 365 admin account and a computer with PowerShell 7. Every step can be repeated; nothing goes live until the last step.
      </p>

      <StepCard n={1} title="Choose the mailbox" done={basicsDone}>
        <p className="text-xs text-stone-500">A shared mailbox needs no license. The church domains are the ones your staff send from; mail claiming them must prove it came from inside your Microsoft 365. The test mailbox is any other mailbox Halley must never be able to read.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-xs font-medium text-stone-600" htmlFor="em-mailbox">
            Halley mailbox
            <input id="em-mailbox" className={input} value={mailbox} onChange={(e) => setMailbox(e.target.value)} placeholder="halley@church.org" />
          </label>
          <label className="text-xs font-medium text-stone-600" htmlFor="em-domains">
            Church domains
            <input id="em-domains" className={input} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="church.org" />
          </label>
          <label className="text-xs font-medium text-stone-600" htmlFor="em-canary">
            Test mailbox (must stay unreachable)
            <input id="em-canary" className={input} value={canary} onChange={(e) => setCanary(e.target.value)} placeholder="office@church.org" />
          </label>
        </div>
        <button
          type="button"
          className={btnDark}
          onClick={() =>
            void run(
              () => api.updateEmailSettings({ mailbox, canaryMailbox: canary, internalDomains: domains.split(',').map((d) => d.trim()).filter(Boolean) }),
              'Saved.',
            )
          }
        >
          Save
        </button>
      </StepCard>

      <StepCard n={2} title="Create Halley's certificate" done={certDone}>
        <p className="text-xs text-stone-500">Halley makes a key pair on this server. The private key never leaves it; you only download the public certificate (.cer) to upload in the next step.</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnDark} onClick={() => void run(() => api.generateEmailCert(), 'Certificate created. Download it next.')}>
            {certDone ? 'Create a new certificate' : 'Create certificate'}
          </button>
          {certDone && (
            <a className={btn} href="/api/admin/email/cert.cer" download="halley-mail.cer">
              <Download className="h-3.5 w-3.5" /> Download halley-mail.cer
            </a>
          )}
        </div>
        {(status.cert.pending || status.cert.active) && (
          <p className="text-xs text-stone-500">
            {status.cert.pending
              ? `New certificate ${status.cert.pending.thumbprint.slice(0, 12)}… waiting to be activated (step 4).`
              : `Active certificate ${status.cert.active!.thumbprint.slice(0, 12)}…, expires ${status.cert.active!.notAfter.slice(0, 10)} (${status.cert.active!.daysLeft} days).`}
          </p>
        )}
      </StepCard>

      <StepCard n={3} title="Run setup-mail.ps1 in Microsoft 365" done={idsDone}>
        <p className="text-xs text-stone-500">
          The script creates the shared mailbox and the app, uploads the certificate, limits the app to this one mailbox, proves it cannot reach the test mailbox, and turns on RejectDirectSend. Put it in the same folder as halley-mail.cer, then run:
        </p>
        <a className={btn} href="/api/admin/email/setup-script" download="setup-mail.ps1">
          <Download className="h-3.5 w-3.5" /> Download setup-mail.ps1 (prefilled)
        </a>
        <Copyable text={command} />
        <p className="text-xs text-stone-500">At the end it prints the Tenant ID and App (client) ID. Paste them here:</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium text-stone-600" htmlFor="em-tenant">
            Tenant ID
            <input id="em-tenant" className={input} value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
          </label>
          <label className="text-xs font-medium text-stone-600" htmlFor="em-client">
            App (client) ID
            <input id="em-client" className={input} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
          </label>
        </div>
        <button type="button" className={btnDark} onClick={() => void run(() => api.updateEmailSettings({ tenantId, clientId }), 'Saved.')}>
          Save IDs
        </button>
        <SetupReportUpload />
      </StepCard>

      <StepCard n={4} title="Test & activate" done={connected && (!s.canaryMailbox || status.canary?.ok === true)}>
        <p className="text-xs text-stone-500">Halley signs in with the new certificate. Only if that works does it replace the old one, so a mistake never stops a working setup. Permission changes in Microsoft 365 can take up to 2 hours to apply.</p>
        <div className="flex flex-wrap gap-2">
          {status.cert.pending && (
            <button
              type="button"
              className={btnDark}
              onClick={() =>
                void run(async () => {
                  const r = await api.activateEmailCert();
                  setActivation(r);
                })
              }
            >
              Test & activate certificate
            </button>
          )}
          <button
            type="button"
            className={btn}
            disabled={!status.cert.active}
            onClick={() =>
              void run(async () => {
                setTest(await api.testEmailConnection());
              })
            }
          >
            Test connection
          </button>
        </div>
        {activation && <Result ok={activation.ok} text={activation.detail} />}
        {test && (
          <div className="space-y-1">
            <Result ok={test.access.ok} text={test.access.detail} />
            {test.canary && <Result ok={test.canary.ok} text={test.canary.detail} />}
          </div>
        )}
      </StepCard>

      <StepCard n={5} title="Instant delivery (push notifications)" done={Boolean(status.webhook.subscriptionId)} optional>
        <p className="text-xs text-stone-500">
          Microsoft tells Halley the moment mail arrives, so requests start within seconds instead of within a minute. Without it, Halley checks the mailbox every minute, so nothing is missed either way.
        </p>
        <div className="space-y-1 rounded-lg bg-stone-50 p-3 text-xs text-stone-700">
          <p>
            <span className="font-semibold">You don't paste this address anywhere.</span> When this is on, Halley registers it with Microsoft itself (it starts once email requests are switched on in step 7) and renews it every few days.
          </p>
          <p>
            <span className="font-semibold">It must be reachable from the internet over HTTPS.</span> If Halley sits behind a reverse proxy or tunnel, it must pass <code className="font-mono">/api/email/notifications</code> through to Halley without a sign-in page in front of it.
          </p>
          <p>
            <span className="font-semibold">To check:</span> open the address on a phone using mobile data (not the church Wi-Fi). It should say "Halley notification endpoint is reachable".
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <Copyable text={status.webhook.url} />
          </div>
          <a className={btn} href={status.webhook.url} target="_blank" rel="noreferrer">
            Open
          </a>
        </div>
        {!httpsPublic && <Result ok={false} text="This Halley address is not https://, so Microsoft cannot reach it. Halley checks the mailbox every minute instead." />}
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={s.webhookEnabled} onChange={(e) => void run(() => api.updateEmailSettings({ webhookEnabled: e.target.checked }))} />
          Use push notifications
        </label>
        {s.webhookEnabled && s.mode !== 'on' && !status.webhook.subscriptionId && (
          <p className="text-xs text-stone-500">Waiting: Halley registers with Microsoft once email requests are switched on.</p>
        )}
        {status.webhook.subscriptionId && <Result ok text={`Registered with Microsoft until ${new Date(status.webhook.expiresAt!).toLocaleString()} (renewed automatically).`} />}
        {s.webhookEnabled && (status.webhook.lastValidationAt || status.webhook.lastNotificationAt) && (
          <p className="text-xs text-stone-500">
            {status.webhook.lastValidationAt && <>Microsoft last reached this address {new Date(status.webhook.lastValidationAt).toLocaleString()}. </>}
            {status.webhook.lastNotificationAt && <>Last new-mail notification {new Date(status.webhook.lastNotificationAt).toLocaleString()}.</>}
          </p>
        )}
        {status.webhook.error && <Result ok={false} text={status.webhook.error} />}
      </StepCard>

      <StepCard n={6} title="Choose staff editors" done={staffCount > 0}>
        <p className="text-xs text-stone-500">Staff editors (for example the pastor and the office manager) can take over, edit and publish any draft, and handle the held mail. Admins already are.</p>
        <StaffToggles users={users} onChanged={onUsersChanged} run={run} />
      </StepCard>

      <StepCard n={7} title="Dry run, then switch on" done={s.mode === 'on'}>
        <p className="text-xs text-stone-500">
          In dry run Halley reads and checks every email and writes down what it would do, but creates no drafts and sends nothing. Leave it a few days, look at the Email log, then switch on.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={s.mode === 'dry_run' ? btnDark : btn} disabled={!connected} onClick={() => void run(() => api.updateEmailSettings({ mode: 'dry_run' }), 'Dry run started.')}>
            Start dry run
          </button>
          <button type="button" className={btn} disabled={!connected} onClick={() => void run(() => api.emailSelfTest(), 'Self-test sent. It shows on the Health tab within a minute.')}>
            Send a self-test
          </button>
          <button type="button" className={s.mode === 'on' ? btnDark : btn} disabled={!connected} onClick={() => void run(() => api.updateEmailSettings({ mode: 'on' }), 'Email requests are on.')}>
            Switch on
          </button>
          {s.mode !== 'off' && (
            <button type="button" className={btn} onClick={() => void run(() => api.updateEmailSettings({ mode: 'off' }), 'Email requests are off. Mail waits in the mailbox.')}>
              Turn off
            </button>
          )}
        </div>
        {status.selfTest && <Result ok={status.selfTest.ok} text={`Self-test: ${status.selfTest.detail}`} />}
      </StepCard>
    </div>
  );
}

function Result({ ok, text }: { ok: boolean; text: string }) {
  return (
    <p className={`flex items-start gap-1.5 rounded-lg px-3 py-2 text-xs ${ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
      {ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
      <span className="break-words">{text}</span>
    </p>
  );
}

function Overview({ status, run }: { status: EmailStatusDto; run: RunFn }) {
  const s = status.settings;
  const row = (k: string, v: React.ReactNode, mono = false) => (
    <div className="grid grid-cols-[minmax(8rem,12rem)_1fr] gap-2 border-b border-stone-100 py-1.5 text-xs last:border-0">
      <span className="text-stone-500">{k}</span>
      <span className={mono ? 'break-all font-mono text-stone-800' : 'text-stone-800'}>{v}</span>
    </div>
  );
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => void run(() => api.emailPollNow(), 'Checked the mailbox.')}>
          <RefreshCw className="h-3.5 w-3.5" /> Check mailbox now
        </button>
        <button type="button" className={btn} onClick={() => void run(() => api.emailSelfTest(), 'Self-test sent.')}>
          Send a self-test
        </button>
        <a className={btn} href="/api/admin/ledger.csv" download>
          <Download className="h-3.5 w-3.5" /> What went live (CSV)
        </a>
      </div>
      <div className="border-t border-stone-200 pt-3">
        <p className="mb-1 text-xs font-semibold text-stone-700">Handoff facts</p>
        {row('Tenant ID', s.tenantId || '—', Boolean(s.tenantId))}
        {row('App (client) ID', s.clientId || '—', Boolean(s.clientId))}
        {row('Mailbox', s.mailbox || '—')}
        {row('Credential', status.cert.active ? `certificate · expires ${status.cert.active.notAfter.slice(0, 10)} (${status.cert.active.daysLeft} days)` : 'none')}
        {row('Renew', 'Setup wizard → steps 2–4 (about 10 minutes, no restart)')}
        {row('After tenant changes', <>Run <code className="font-mono">setup-mail.ps1</code> again</>)}
        {row('Alerts go to', status.alertRecipients.map((a) => a.email).join(', ') || '—')}
        {row('Staff editors', status.staffEditors.map((u) => u.email).join(', ') || '—')}
      </div>
      <div className="border-t border-stone-200 pt-3">
        <p className="mb-1 text-xs font-semibold text-stone-700">Live</p>
        {row('Last healthy check', status.lastPollOkAt ? new Date(status.lastPollOkAt).toLocaleString() : 'never')}
        {row('Oldest waiting email', status.oldestUnprocessedMinutes === null ? 'none' : `${status.oldestUnprocessedMinutes} minutes`)}
        {row('Held · awaiting review · Junk', `${status.heldCount} · ${status.pendingReviewCount} · ${status.junkCount ?? '?'}`)}
        {row('Push notifications', status.webhook.subscriptionId ? `on, last ${status.webhook.lastNotificationAt ? new Date(status.webhook.lastNotificationAt).toLocaleString() : 'none yet'}` : 'off (checking every minute)')}
        {row('Scope check', status.canary ? `${status.canary.ok ? 'OK' : 'FAILED'} · ${status.canary.detail}` : 'not run')}
        {row('Last error', status.lastError ?? 'none')}
      </div>
    </div>
  );
}

/** The staff held list: unknown senders, spoofs, over-limit and failed mail. Also used on the dashboard. */
export function HeldMailList({ users, onOpenSession, onChanged }: { users: UserDto[]; onOpenSession: (id: string) => void; onChanged?: () => void }) {
  const [held, setHeld] = useState<HeldEmailDto[] | null>(null);
  const [forUser, setForUser] = useState<Record<string, string>>({});
  const [suggest, setSuggest] = useState<Record<string, boolean>>({});
  const [showHtml, setShowHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .heldEmails()
      .then((r) => setHeld(r.held))
      .catch((err) => setError(errorMessage(err)));
  }, []);
  useEffect(load, [load]);
  if (error) return <p className="text-xs text-red-700">{error}</p>;
  if (!held) return <p className="text-sm text-stone-500">Loading…</p>;
  if (held.length === 0) return <p className="text-sm text-stone-500">Nothing is waiting. Unknown senders' mail shows up here; the agent never sees it until someone claims it.</p>;
  return (
    <div className="space-y-3">
      {held.map((h) => (
        <div key={h.id} className={`rounded-xl border p-3 ${h.spoof ? 'border-red-200 bg-red-50/40' : 'border-stone-200'}`}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium text-stone-900">{h.fromName || h.from}</span>
            <span className="text-xs text-stone-500">{h.from}</span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${h.spoof ? 'bg-red-100 text-red-800' : 'bg-stone-100 text-stone-700'}`}>{h.reason}</span>
            <span className="text-xs text-stone-400">{new Date(h.receivedAt).toLocaleString()}</span>
          </div>
          <p className="mt-1 text-xs font-semibold text-stone-700">{h.subject}</p>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm text-stone-800">{h.text || '(no text)'}</p>
          {h.quoted && <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-stone-50 p-2 text-xs text-stone-600">{h.quoted}</pre>}
          {h.attachments.length > 0 && <p className="mt-1 text-xs text-stone-500">Attachments: {h.attachments.map((a) => a.filename).join(', ')}</p>}
          {h.hasHtml && (
            <button type="button" className="mt-1 text-xs underline text-stone-500" onClick={() => setShowHtml(showHtml === h.id ? null : h.id)}>
              {showHtml === h.id ? 'Hide formatted version' : 'Show formatted version'}
            </button>
          )}
          {showHtml === h.id && (
            <iframe title={`Formatted email from ${h.from}`} src={api.heldHtmlUrl(h.id)} sandbox="" className="mt-2 h-64 w-full rounded border border-stone-200 bg-white" />
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {!h.spoof && (
              <select
                aria-label="Claim for"
                className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                value={forUser[h.id] ?? ''}
                onChange={(e) => setForUser((f) => ({ ...f, [h.id]: e.target.value }))}
              >
                <option value="">Claim as myself</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    Claim for {u.name}
                  </option>
                ))}
              </select>
            )}
            {h.canSuggestAlias && (
              <label className="flex items-center gap-1 text-xs text-stone-600">
                <input type="checkbox" checked={Boolean(suggest[h.id])} onChange={(e) => setSuggest((sg) => ({ ...sg, [h.id]: e.target.checked }))} />
                Suggest this address (they confirm it)
              </label>
            )}
            <button
              type="button"
              className={btnDark}
              onClick={async () => {
                try {
                  const { sessionId } = await api.claimHeld(h.id, { forUserId: h.spoof ? null : forUser[h.id] || null, suggestAlias: Boolean(suggest[h.id]) });
                  onChanged?.();
                  onOpenSession(sessionId);
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              {h.spoof ? 'Claim as myself' : 'Claim'}
            </button>
            <button
              type="button"
              className={btn}
              onClick={async () => {
                try {
                  await api.dismissHeld(h.id);
                  load();
                  onChanged?.();
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function EmailLog({ onOpenSession }: { onOpenSession: (id: string) => void }) {
  const [rows, setRows] = useState<EmailLogRowDto[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .emailLog(200)
      .then((r) => setRows(r.emails))
      .catch((err) => setError(errorMessage(err)));
  }, []);
  useEffect(load, [load]);
  if (error) return <p className="text-xs text-red-700">{error}</p>;
  if (!rows) return <p className="text-sm text-stone-500">Loading…</p>;
  if (rows.length === 0) return <p className="text-sm text-stone-500">No email yet.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table className="min-w-[640px] w-full text-xs">
        <thead className="bg-stone-50 text-left text-[11px] uppercase tracking-wider text-stone-500">
          <tr>
            <th className="px-3 py-2">Received</th>
            <th className="px-3 py-2">From</th>
            <th className="px-3 py-2">Subject</th>
            <th className="px-3 py-2">Outcome</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Fragment key={r.id}>
              <tr className="border-t border-stone-100 align-top">
                <td className="whitespace-nowrap px-3 py-2 text-stone-500">{new Date(r.receivedAt).toLocaleString()}</td>
                <td className="px-3 py-2 text-stone-800">{r.fromName || r.from}</td>
                <td className="px-3 py-2 text-stone-800">{r.purged ? <em className="text-stone-400">deleted</em> : r.subject}</td>
                <td className="px-3 py-2">
                  <span className="rounded bg-stone-100 px-1.5 py-0.5 font-medium text-stone-700">{r.status.replace(/_/g, ' ')}</span>
                  {r.folder === 'junk' && <span className="ml-1 text-stone-400">(Junk)</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button type="button" className="text-stone-500 underline" onClick={() => setOpen(open === r.id ? null : r.id)}>
                    {open === r.id ? 'Hide' : 'Why?'}
                  </button>
                </td>
              </tr>
              {open === r.id && (
                <tr className="bg-stone-50">
                  <td colSpan={5} className="px-3 py-2">
                    <p className="font-mono text-[11px] text-stone-700">{r.trace || '(no decision recorded yet)'}</p>
                    {r.lastError && <p className="mt-1 text-red-700">Last error ({r.attempts} attempts): {r.lastError}</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {r.sessionId && (
                        <button type="button" className={btn} onClick={() => onOpenSession(r.sessionId!)}>
                          Open draft
                        </button>
                      )}
                      {!r.purged && (
                        <a className={btn} href={api.emailFixtureUrl(r.id)} download="fixture.eml">
                          <Download className="h-3.5 w-3.5" /> Save as test fixture
                        </a>
                      )}
                      {!r.purged && (
                        <button
                          type="button"
                          className={btn}
                          onClick={async () => {
                            await api.emailDeleteNow(r.id);
                            load();
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete now
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StaffToggles({ users, onChanged, run }: { users: UserDto[]; onChanged: () => void; run: RunFn }) {
  return (
    <div className="divide-y divide-stone-100 rounded-xl border border-stone-200">
      {users.map((u) => (
        <label key={u.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
          <span>
            {u.name} <span className="text-xs text-stone-400">{u.email}</span>
          </span>
          {u.isAdmin ? (
            <span className="text-xs text-stone-500">Admin (staff editor)</span>
          ) : (
            <input
              type="checkbox"
              aria-label={`Staff editor: ${u.name}`}
              checked={u.isStaffEditor}
              onChange={(e) =>
                void run(async () => {
                  await api.setStaffEditor(u.id, e.target.checked);
                  onChanged();
                })
              }
            />
          )}
        </label>
      ))}
    </div>
  );
}

function People({ status, users, run, onUsersChanged }: { status: EmailStatusDto; users: UserDto[]; run: RunFn; onUsersChanged: () => void }) {
  const [aliases, setAliases] = useState<Array<{ id: string; address: string; status: string; userId: string; userName: string }>>([]);
  const [who, setWho] = useState('');
  const [addr, setAddr] = useState('');
  const load = useCallback(() => {
    api
      .adminAliases()
      .then((r) => setAliases(r.aliases))
      .catch((err) => console.warn('aliases unavailable', err));
  }, []);
  useEffect(load, [load, status]);
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-stone-900">Staff editors</h3>
        <p className="mb-2 text-xs text-stone-500">They can take over, edit and publish any draft, and handle held mail.</p>
        <StaffToggles users={users} onChanged={onUsersChanged} run={run} />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-stone-900">Other addresses people email from</h3>
        <p className="mb-2 text-xs text-stone-500">
          For example a pastor's personal Gmail. An address you add stays pending until that person confirms it in Halley while signed in; until then mail from it is treated as unknown.
        </p>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Person" className="rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Choose a person…</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          <input aria-label="Address" className={`${input} max-w-xs`} value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="name@gmail.com" />
          <button
            type="button"
            className={btnDark}
            disabled={!who || !addr}
            onClick={() =>
              void run(async () => {
                await api.adminAddAlias(who, addr);
                setAddr('');
                load();
              }, 'Added. It works once they confirm it.')
            }
          >
            Add
          </button>
        </div>
        <div className="mt-2 divide-y divide-stone-100 rounded-xl border border-stone-200">
          {aliases.length === 0 && <p className="px-3 py-2 text-xs text-stone-500">None yet.</p>}
          {aliases.map((a) => (
            <div key={a.id} className="flex items-center justify-between px-3 py-2 text-sm">
              <span>
                {a.address} <span className="text-xs text-stone-500">→ {a.userName}</span>
                {a.status !== 'confirmed' && (
                  <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                    {a.status === 'pending' ? 'Pending' : a.status}
                  </span>
                )}
              </span>
              <button
                type="button"
                aria-label={`Remove ${a.address}`}
                className="rounded p-1 text-stone-400 hover:text-red-600"
                onClick={() =>
                  void run(async () => {
                    await api.adminRemoveAlias(a.id);
                    load();
                  })
                }
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SettingsForm({ status, users, run }: { status: EmailStatusDto; users: UserDto[]; run: RunFn }) {
  const [form, setForm] = useState<EmailSettingsDto>(status.settings);
  const set = <K extends keyof EmailSettingsDto>(k: K, v: EmailSettingsDto[K]) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          () =>
            api.updateEmailSettings({
              maxSessionsPerUserPerDay: form.maxSessionsPerUserPerDay,
              orgMonthlyBudgetUsd: form.orgMonthlyBudgetUsd,
              digestHourUtc: form.digestHourUtc,
              standingInstructions: form.standingInstructions,
              watchedLists: form.watchedLists,
              timeZone: form.timeZone.trim(),
            }),
          'Saved.',
        );
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-xs font-medium text-stone-600" htmlFor="em-limit">
          New drafts by email per person per day
          <input id="em-limit" type="number" min={1} max={100} className={input} value={form.maxSessionsPerUserPerDay} onChange={(e) => set('maxSessionsPerUserPerDay', Number(e.target.value))} />
        </label>
        <label className="text-xs font-medium text-stone-600" htmlFor="em-budget">
          Monthly AI budget, USD (0 = no alert)
          <input id="em-budget" type="number" min={0} step={1} className={input} value={form.orgMonthlyBudgetUsd} onChange={(e) => set('orgMonthlyBudgetUsd', Number(e.target.value))} />
        </label>
        <label className="text-xs font-medium text-stone-600" htmlFor="em-digest">
          Daily digest hour (UTC)
          <input id="em-digest" type="number" min={0} max={23} className={input} value={form.digestHourUtc} onChange={(e) => set('digestHourUtc', Number(e.target.value))} />
        </label>
      </div>
      <label className="block text-xs font-medium text-stone-600" htmlFor="em-tz">
        Church time zone (for email times Halley reads; empty uses the server's: {status.effectiveTimeZone})
        <input id="em-tz" className={`${input} max-w-xs`} value={form.timeZone ?? ''} onChange={(e) => set('timeZone', e.target.value)} placeholder="America/Los_Angeles" />
      </label>
      <label className="block text-xs font-medium text-stone-600" htmlFor="em-standing">
        Standing instructions for email requests (optional, leave empty for none)
        <textarea
          id="em-standing"
          rows={3}
          className={input}
          value={form.standingInstructions}
          onChange={(e) => set('standingInstructions', e.target.value)}
          placeholder="e.g. The weekly bulletin PDF replaces public/bulletin.pdf."
        />
      </label>
      <WatchedLists lists={form.watchedLists ?? []} mailbox={status.settings.mailbox} users={users} onChange={(v) => set('watchedLists', v)} />
      <button type="submit" className={btnDark}>
        Save settings
      </button>
    </form>
  );
}

type WatchedListDto = EmailSettingsDto['watchedLists'][number];

/** Mailing lists Halley reads: each post becomes, or updates, a draft for the person chosen here. */
export function WatchedLists({ lists, mailbox, users, onChange }: { lists: WatchedListDto[]; mailbox: string; users: UserDto[]; onChange: (lists: WatchedListDto[]) => void }) {
  const patch = (i: number, p: Partial<WatchedListDto>) => onChange(lists.map((l, j) => (j === i ? { ...l, ...p } : l)));
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium text-stone-600">Watched mailing lists (Google Groups)</legend>
      <p className="text-xs text-stone-500">
        Add {mailbox || 'the Halley address'} to the group as a member. Halley&apos;s AI reads every message posted there. A new conversation starts a draft, and replies update it. Only the person you choose is emailed, never the
        group. Limit posting to members in the group&apos;s settings: anyone who can post can suggest changes.
      </p>
      {lists.map((l, i) => (
        <div key={i} className="space-y-2 rounded-xl border border-stone-200 p-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1 basis-56 text-xs font-medium text-stone-600">
              Mailing list address
              <input type="email" required className={input} value={l.address} onChange={(e) => patch(i, { address: e.target.value })} placeholder="weekly-updates@googlegroups.com" />
            </label>
            <label className="min-w-0 flex-1 basis-48 text-xs font-medium text-stone-600">
              Who looks after it
              <select required className={input} value={l.ownerUserId} onChange={(e) => patch(i, { ownerUserId: e.target.value })}>
                <option value="">Choose a person</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.email})
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={btn} aria-label={`Stop watching ${l.address || 'this list'}`} onClick={() => onChange(lists.filter((_, j) => j !== i))}>
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </button>
          </div>
          <label className="block text-xs font-medium text-stone-600">
            What to do with its posts (optional)
            <textarea rows={2} maxLength={4000} className={input} value={l.instructions} onChange={(e) => patch(i, { instructions: e.target.value })} placeholder="e.g. Add or update upcoming events, and remove past ones." />
          </label>
        </div>
      ))}
      <button type="button" className={btn} onClick={() => onChange([...lists, { address: '', ownerUserId: '', instructions: '' }])}>
        Add mailing list
      </button>
    </fieldset>
  );
}

/** Upload halley-mail-setup-*.json: Halley compares it with its own settings and certificate. */
function SetupReportUpload() {
  const [result, setResult] = useState<{ checks: SetupCheckDto[]; when: string | null; outcome?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api
      .emailSetupReport()
      .then((r) => r.setup && setResult({ checks: r.setup.checks, when: r.setup.report.finishedAt ?? r.setup.importedAt, outcome: r.setup.report.outcome }))
      .catch((e: unknown) => setErr(errorMessage(e)));
  }, []);
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setErr(null);
    try {
      const r = await api.uploadEmailSetupReport(await file.text());
      setResult({ checks: r.checks, when: r.report.finishedAt ?? null, outcome: r.report.outcome });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-stone-200 p-3">
      <p className="text-xs text-stone-600">
        <span className="font-semibold">Check setup report.</span> The script saves halley-mail-setup-&lt;time&gt;.json (and a .log transcript) in the folder you ran it from. Upload the .json and Halley checks it against these settings
        and its certificate.
      </p>
      <input type="file" accept=".json,application/json" aria-label="Setup report" className="text-xs" onChange={(e) => void onFile(e.target.files?.[0])} />
      {err && <Result ok={false} text={err} />}
      {result && (
        <div className="space-y-1">
          <p className="text-xs text-stone-500">
            Report from {result.when ? new Date(result.when).toLocaleString() : 'an unknown time'}
            {result.outcome ? ` · ${result.outcome}` : ''}
          </p>
          {result.checks.map((c) => (
            <SetupCheckLine key={`${c.label}:${c.detail}`} check={c} />
          ))}
        </div>
      )}
    </div>
  );
}

function SetupCheckLine({ check }: { check: SetupCheckDto }) {
  const cls = check.level === 'ok' ? 'bg-emerald-50 text-emerald-800' : check.level === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-800';
  return (
    <p className={`rounded-lg px-3 py-1.5 text-xs ${cls}`}>
      <span className="font-semibold">{check.label}:</span> <span className="break-words">{check.detail}</span>
    </p>
  );
}

/** Recent events (sign-ins, Graph errors with request ids, webhook, sends) and the downloadable bundle. */
function Diagnostics() {
  const [events, setEvents] = useState<EmailEventDto[] | null>(null);
  const [level, setLevel] = useState<'' | 'warn' | 'error'>('');
  const [open, setOpen] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    setErr(null);
    api
      .emailEvents({ limit: 300, level: level || undefined })
      .then((r) => setEvents(r.events))
      .catch((e: unknown) => setErr(errorMessage(e)));
  }, [level]);
  useEffect(() => load(), [load]);
  return (
    <div className="space-y-3">
      <p className="text-xs text-stone-500">
        What Halley did with Microsoft 365: sign-ins, mailbox checks, push notifications, sends and errors. Microsoft request ids are kept with every failed call; quote them when asking Microsoft support.
        The diagnostics file has this plus recent Graph calls, settings and the processing trail of recent emails (no message bodies, keys or tokens).
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <a className={btn} href={api.emailDiagnosticsUrl()} download>
          <Download className="h-3.5 w-3.5" /> Download diagnostics
        </a>
        <select aria-label="Show" className="rounded-md border border-stone-200 px-2 py-1 text-xs" value={level} onChange={(e) => setLevel(e.target.value as '' | 'warn' | 'error')}>
          <option value="">All events</option>
          <option value="warn">Warnings and errors</option>
          <option value="error">Errors only</option>
        </select>
        <button type="button" className={btn} onClick={load}>
          Refresh
        </button>
      </div>
      {err && <Result ok={false} text={err} />}
      {!events ? (
        <p className="text-sm text-stone-500">Loading…</p>
      ) : events.length === 0 ? (
        <p className="text-sm text-stone-500">No events yet.</p>
      ) : (
        <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
          {events.map((e) => (
            <li key={e.id} className="px-3 py-2 text-xs">
              <button type="button" className="flex w-full items-start gap-2 text-left" onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}>
                <span className={`mt-0.5 shrink-0 rounded px-1.5 font-semibold ${e.level === 'error' ? 'bg-red-100 text-red-800' : e.level === 'warn' ? 'bg-amber-100 text-amber-900' : 'bg-stone-100 text-stone-600'}`}>{e.kind}</span>
                <span className="min-w-0 flex-1 break-words text-stone-800">{e.summary}</span>
                <span className="shrink-0 text-stone-400">{new Date(e.at).toLocaleString()}</span>
              </button>
              {open === e.id && e.detail && <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-stone-50 p-2 text-[11px] text-stone-700">{JSON.stringify(e.detail, null, 2)}</pre>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
