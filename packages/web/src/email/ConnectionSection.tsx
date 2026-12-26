import { CheckCircle2, CircleDashed, Download, TriangleAlert } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { api, type EmailEventDto, type EmailSettingsDto, type EmailStatusDto } from '../api.js';
import type { EmailPart } from '../lib/app-route.js';
import { errorMessage } from '../lib/retry.js';
import { CopyLine } from './SetupSection.js';
import { agoText, btn, btnQuiet, Card, dateText, Disclosure, ErrorNote, field, H2, useAction, whenText } from './ui.js';

type State = 'ok' | 'warn' | 'none';
const LIST_FORMAT = new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' });

/** The email screen's third tab: whether email works, and what to do when it doesn't. */
export function ConnectionSection({
  status,
  save,
  reload,
  onOpen,
}: {
  status: EmailStatusDto;
  save: (patch: Partial<EmailSettingsDto>) => Promise<void>;
  reload: () => Promise<void>;
  onOpen: (part: EmailPart) => void;
}) {
  const s = status.settings;
  const { busy, error, run } = useAction();
  const [refused, setRefused] = useState<string | null>(null);
  const [showAdmin, setShowAdmin] = useState(false);
  const problems = status.issues.filter((i) => i.severity === 'problem');
  const issue = (kind: EmailStatusDto['issues'][number]['kind']) => status.issues.filter((i) => i.kind === kind && i.severity === 'problem').map((i) => i.text);
  const pushOn = Boolean(status.webhook.subscriptionId);
  const publicHttps = status.webhook.url.startsWith('https://');
  const cert = status.cert.active;
  const names = status.alertRecipients.map((a) => a.name || a.email);

  const checkNow = () =>
    run(async () => {
      setRefused(null);
      const [test] = await Promise.all([api.testEmailConnection(), api.emailPollNow()]);
      if (!test.access.ok) setRefused(test.access.detail);
      await reload();
    });

  const title = problems.length > 0 || refused ? 'Email needs attention' : status.mode === 'off' ? 'Email is switched off' : !status.lastPollOkAt ? 'Email is starting' : status.mode === 'dry_run' ? 'Email is in a dry run' : 'Email is working';
  const lead = status.lastPollOkAt && status.mode !== 'off' ? `Halley last checked the mailbox ${agoText(status.lastPollOkAt)}.` : status.mode === 'off' ? 'Mail waits in the mailbox until you switch it on.' : "Halley hasn't checked the mailbox since it last started.";
  const mailbox = [...issue('mailbox'), ...issue('waiting')];
  const canaryFailed = status.canary && !status.canary.ok;

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-5 sm:px-5">
          <div>
            <H2>{title}</H2>
            <p className="mt-0.5 text-sm text-stone-600">{lead}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => void checkNow()}>
              Check now
            </button>
            <button
              type="button"
              className={btn}
              disabled={busy || status.mode === 'off' || Boolean(status.selfTestSentAt)}
              title={status.mode === 'off' ? 'Switch email on or start a dry run first' : undefined}
              onClick={() =>
                void run(async () => {
                  await api.emailSelfTest();
                  await reload();
                })
              }
            >
              Send a self-test
            </button>
          </div>
        </div>
        {(error || refused) && (
          <div className="px-4 pb-4 sm:px-5">
            <ErrorNote>{error ?? refused}</ErrorNote>
          </div>
        )}
        <ul className="divide-y divide-stone-200 border-t border-stone-200">
          <Check state={mailbox.length ? 'warn' : status.lastPollOkAt ? 'ok' : 'none'} name="Mailbox">
            {mailbox.length ? mailbox.join(' ') : status.lastPollOkAt ? `Halley can open ${s.mailbox}. ${status.oldestUnprocessedMinutes === null ? 'Every email in it has been read.' : 'It is reading new mail now.'}` : `Halley opens ${s.mailbox} once email is on.`}
          </Check>
          <Check
            state={pushOn ? 'ok' : status.webhook.error && s.webhookEnabled ? 'warn' : 'none'}
            name="Instant delivery"
            action={
              <button type="button" className={btn} disabled={busy} onClick={() => void run(() => save({ webhookEnabled: !s.webhookEnabled }))}>
                {s.webhookEnabled ? 'Turn off' : 'Turn on'}
              </button>
            }
            more={
              s.webhookEnabled && (
                <Disclosure summary="How to check it">
                  <p>Open this address on a phone that uses mobile data, not the church Wi-Fi. It should say "Halley notification endpoint is reachable." You never paste it anywhere: Halley gives it to Microsoft itself.</p>
                  <CopyLine text={status.webhook.url} what="the address" />
                  <p>If it asks you to sign in or doesn't open, whoever runs Halley's server must let /api/email/notifications through without a sign-in page.</p>
                  {status.webhook.lastValidationAt && <p>Microsoft last tested this address {agoText(status.webhook.lastValidationAt)}.</p>}
                </Disclosure>
              )
            }
          >
            {pushOn
              ? `Microsoft tells Halley when mail arrives${status.webhook.lastNotificationAt ? ` (most recently ${agoText(status.webhook.lastNotificationAt)})` : ''}. If that stops, Halley still checks every minute.`
              : !s.webhookEnabled
                ? 'Off. Halley checks the mailbox every minute instead.'
                : !publicHttps
                  ? "Microsoft can only reach an https:// address, and Halley's isn't one. Halley checks the mailbox every minute instead."
                  : status.webhook.error
                    ? `Microsoft couldn't reach Halley, so Halley checks the mailbox every minute instead. ${status.webhook.error}`
                    : 'Starts within 15 minutes after email is switched on. Until then, Halley checks every minute.'}
          </Check>
          <Check state={canaryFailed ? 'warn' : status.canary ? 'ok' : 'none'} name="Other mailboxes are private">
            {canaryFailed
              ? `Halley's access may reach further than its own mailbox: ${status.canary!.detail}`
              : status.canary
                ? `Halley tried to open ${s.canaryMailbox} ${agoText(status.canary.checkedAt)} and was refused, as it should be.`
                : 'Not checked yet. Choose Check now.'}
          </Check>
          <Check
            state={issue('certificate').length ? 'warn' : cert ? 'ok' : 'none'}
            name="Certificate"
            action={
              <button type="button" className={btn} onClick={() => onOpen('renew')}>
                {status.cert.pending && cert ? 'Finish renewing' : 'Renew'}
              </button>
            }
          >
            {issue('certificate')[0] ?? (cert ? `Good until ${new Date(cert.notAfter).toLocaleDateString('en-US', { dateStyle: 'long' })}. Admins get an email 30 days before.` : 'Halley has no certificate yet.')}
          </Check>
          <Check state={status.selfTestSentAt ? 'none' : status.selfTest ? (status.selfTest.ok ? 'ok' : 'warn') : 'none'} name="Self-test">
            <span role="status">
              {status.selfTestSentAt
                ? 'Halley sent itself a test email and is waiting for it to arrive. This usually takes under a minute.'
                : status.selfTest
                  ? `${status.selfTest.ok ? 'Passed' : 'Failed'} ${agoText(status.selfTest.at)}. ${status.selfTest.detail}${/[.!]$/.test(status.selfTest.detail) ? '' : '.'}`
                  : 'Halley emails itself to check sending and receiving. Not done yet.'}
            </span>
          </Check>
          <Check
            state={names.length > 1 ? 'ok' : 'warn'}
            name={names.length > 1 ? 'Alerts' : names.length === 1 ? 'Only one person gets alerts' : 'Nobody gets alerts'}
            action={
              names.length < 2 && (
                <button type="button" className={btn} aria-expanded={showAdmin} onClick={() => setShowAdmin(!showAdmin)}>
                  How to add an admin
                </button>
              )
            }
            more={
              showAdmin &&
              names.length < 2 && (
                <p className="text-sm leading-relaxed text-stone-600">
                  Add their email address to <code className="font-mono text-[13px]">HALLEY_ADMIN_EMAILS</code> in Halley's server settings. They become an admin the next time they sign in.
                </p>
              )
            }
          >
            {names.length > 1 ? `${LIST_FORMAT.format(names)} hear about problems here.` : names.length === 1 ? `If ${names[0]} is away, nobody hears about a problem here. A second admin fixes that.` : 'Add an admin so someone hears about problems here.'}
          </Check>
        </ul>
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-4 py-4 sm:px-5">
          <div>
            <H2>Microsoft 365 setup</H2>
            <p className="mt-0.5 text-sm text-stone-600">For whoever looks after your Microsoft 365. If its settings changed, run the setup script again.</p>
          </div>
          <button type="button" className={btn} onClick={() => onOpen('setup')}>
            Change setup
          </button>
        </div>
        <dl className="px-4 py-3 text-sm sm:px-5">
          {(
            [
              ['Mailbox', s.mailbox],
              ['Church domains', s.internalDomains.join(', ')],
              ['Test mailbox', s.canaryMailbox],
              ['Tenant ID', s.tenantId],
              ['App (client) ID', s.clientId],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex flex-wrap gap-x-4 py-1.5">
              <dt className="w-40 shrink-0 text-stone-600">{k}</dt>
              <dd className="min-w-0 flex-1 basis-56 break-all text-stone-900">{v || 'Not set'}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Activity refreshKey={`${status.lastPollOkAt}${status.selfTestSentAt}`} />
    </>
  );
}

function Check({ state, name, action, more, children }: { state: State; name: string; action?: ReactNode; more?: ReactNode; children: ReactNode }) {
  const Icon = state === 'ok' ? CheckCircle2 : state === 'warn' ? TriangleAlert : CircleDashed;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
      <div className="flex min-w-0 flex-1 basis-80 gap-3">
        <Icon className={`mt-0.5 h-[18px] w-[18px] shrink-0 ${state === 'ok' ? 'text-emerald-700' : state === 'warn' ? 'text-amber-700' : 'text-stone-400'}`} aria-label={state === 'ok' ? 'Working' : state === 'warn' ? 'Needs attention' : 'Not checked'} role="img" />
        <div className="min-w-0 flex-1 text-sm leading-relaxed">
          <p className="font-semibold text-stone-900">{name}</p>
          <div className="break-words text-stone-600">{children}</div>
          {more}
        </div>
      </div>
      {action && <div className="pl-[30px] sm:pl-0">{action}</div>}
    </li>
  );
}

const FIRST_EVENTS = 12;

/** What passed between Halley and Microsoft 365: problems first, everything on request. */
function Activity({ refreshKey }: { refreshKey: string }) {
  const [events, setEvents] = useState<EmailEventDto[] | null>(null);
  const [everything, setEverything] = useState(false);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .emailEvents({ limit: 300, level: everything ? undefined : 'warn' })
      .then((r) => {
        setEvents(r.events);
        setError(null);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, [everything]);
  useEffect(load, [load, refreshKey]);
  const shown = all ? events : events?.slice(0, FIRST_EVENTS);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
        <div className="min-w-0 flex-1 basis-64">
          <H2>Activity</H2>
          <p className="mt-0.5 text-sm text-stone-600">What passed between Halley and Microsoft 365 in the last 30 days. The download has the details the developer needs, but no message text, keys, or passwords.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Show" className={field} value={everything ? 'all' : 'problems'} onChange={(e) => setEverything(e.target.value === 'all')}>
            <option value="problems">Problems only</option>
            <option value="all">Everything</option>
          </select>
          <a className={btn} href={api.emailDiagnosticsUrl()} download>
            <Download className="h-4 w-4" aria-hidden="true" /> Download for the developer
          </a>
        </div>
      </div>
      {error && (
        <div className="px-4 pb-4 sm:px-5">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      <ul className="divide-y divide-stone-200 border-t border-stone-200">
        {!events && !error && <li className="px-4 py-4 text-sm text-stone-600 sm:px-5">Loading…</li>}
        {events?.length === 0 && <li className="px-4 py-4 text-sm text-stone-600 sm:px-5">{everything ? 'Nothing yet.' : 'No problems in the last 30 days.'}</li>}
        {shown?.map((e) => (
          <li key={e.id} className="px-4 py-3 text-sm leading-relaxed sm:px-5">
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
              <span className={`min-w-0 flex-1 basis-72 break-words ${e.level === 'error' ? 'text-red-800' : 'text-stone-900'}`}>{e.summary}</span>
              <time dateTime={e.at} title={dateText(e.at)} className="text-[13px] text-stone-500">
                {whenText(e.at)}
              </time>
            </div>
            {e.detail && Object.keys(e.detail).length > 0 && (
              <Disclosure summary="Details">
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-[10px] bg-stone-100 p-3 text-xs text-stone-700">{JSON.stringify(e.detail, null, 2)}</pre>
              </Disclosure>
            )}
          </li>
        ))}
      </ul>
      {!all && events && events.length > FIRST_EVENTS && (
        <div className="border-t border-stone-200 px-3 py-2">
          <button type="button" className={btnQuiet} onClick={() => setAll(true)}>
            Show {events.length - FIRST_EVENTS} more
          </button>
        </div>
      )}
    </Card>
  );
}
