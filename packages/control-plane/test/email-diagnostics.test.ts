import { describe, expect, it } from 'vitest';
import { realClock } from '../src/clock.js';
import { generateSelfSignedCertificate } from '../src/email/cert.js';
import { GraphMailDriver, MailDriverError, type DriverCallEvent } from '../src/email/drivers.js';
import { analyzeSetupReport, type SetupReport } from '../src/email/setup-report.js';
import { setup, TENANT } from './helpers/email-fixture.js';

const cert = generateSelfSignedCertificate({ commonName: 'Halley Mail', validDays: 30 });
const creds = { tenantId: 't', clientId: 'c', mailbox: 'halley@church.org', privateKeyPem: cert.privateKeyPem, certificateDer: cert.certificateDer };
const bases = { graphBase: 'https://graph.test/v1.0', loginBase: 'https://login.test' };

type Handler = (url: URL, init: RequestInit | undefined, headers: Headers) => Response | Promise<Response>;
function fakeFetch(handler: Handler) {
  const sent: Headers[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    sent.push(headers);
    if (url.hostname === 'login.test') return Response.json({ access_token: 'tok', expires_in: 3600 });
    return handler(url, init, headers);
  };
  return { fetchImpl: fetchImpl as typeof fetch, sent };
}

describe('Graph diagnostics', () => {
  it('sends a client-request-id and puts Microsoft request ids into errors and call events', async () => {
    const calls: DriverCallEvent[] = [];
    const f = fakeFetch((url) =>
      Response.json(
        { error: { code: 'ErrorAccessDenied', message: 'Access is denied. Check credentials and try again.' } },
        { status: 403, headers: { 'request-id': 'req-123', date: 'Mon, 30 Nov 2026 10:00:00 GMT', 'x-ms-ags-diagnostic': '{"ServerInfo":{"DataCenter":"West US"}}' } },
      ),
    );
    const driver = new GraphMailDriver(creds, { fetch: f.fetchImpl, clock: realClock, ...bases, onCall: (e) => calls.push(e) });
    const err = (await driver.listMessages('inbox', 5).catch((e: unknown) => e)) as MailDriverError;
    expect(err).toBeInstanceOf(MailDriverError);
    expect(err.message).toContain('ErrorAccessDenied');
    expect(err.message).toContain('request-id req-123');
    expect(err.message).toContain('[GET /users/halley%40church.org/mailFolders/inbox/messages]');
    expect(err.diag).toMatchObject({ status: 403, requestId: 'req-123', serverTime: 'Mon, 30 Nov 2026 10:00:00 GMT' });
    const graphCall = calls.find((c) => c.path.includes('/mailFolders/'))!;
    expect(graphCall).toMatchObject({ method: 'GET', status: 403, requestId: 'req-123', error: 'HTTP403' });
    expect(graphCall.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(f.sent.at(-1)!.get('client-request-id')).toBe(graphCall.clientRequestId);
    expect(calls.some((c) => c.path.includes('/oauth2/') && !c.error)).toBe(true);
  });

  it('keeps Entra trace and correlation ids when sign-in fails', async () => {
    const calls: DriverCallEvent[] = [];
    const fetchImpl = (async () =>
      Response.json(
        {
          error: 'invalid_client',
          error_description: "AADSTS700027: The certificate with identifier used to sign the client assertion is not registered on application.\r\nTrace ID: abc",
          error_codes: [700027],
          trace_id: 'trace-1',
          correlation_id: 'corr-1',
          timestamp: '2026-11-30 10:00:00Z',
        },
        { status: 401 },
      )) as typeof fetch;
    const driver = new GraphMailDriver(creds, { fetch: fetchImpl, clock: realClock, ...bases, onCall: (e) => calls.push(e) });
    const access = await driver.checkAccess();
    expect(access.ok).toBe(false);
    expect(access.detail).toContain('AADSTS700027');
    expect(access.detail).toContain('the certificate is not on the app');
    expect(access.detail).toContain('request-id trace-1');
    expect(access.detail).toContain('client-request-id corr-1');
    expect(calls[0]).toMatchObject({ status: 401, requestId: 'trace-1', clientRequestId: 'corr-1', errorCodes: [700027], error: 'AADSTS700027' });
  });

  it('reports a network failure as such, with the call that failed', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      if (String(input).includes('login.test')) return Response.json({ access_token: 'tok', expires_in: 3600 });
      throw new TypeError('fetch failed: getaddrinfo ENOTFOUND graph.test');
    }) as typeof fetch;
    const driver = new GraphMailDriver(creds, { fetch: fetchImpl, clock: realClock, ...bases });
    const err = (await driver.getRawMessage('x').catch((e: unknown) => e)) as MailDriverError;
    expect(err.code).toBe('network');
    expect(err.message).toContain('ENOTFOUND');
    expect(err.diag?.path).toBe('/users/halley%40church.org/messages/x/$value');
  });
});

describe('email diagnostics log and bundle', () => {
  it('does not list the refusal it wants from the canary mailbox as a problem', async () => {
    const { cp } = await setup();
    cp.email.updateSettings({ canaryMailbox: 'office@church.org' });
    const f = fakeFetch(() => Response.json({ error: { code: 'ErrorAccessDenied', message: 'no' } }, { status: 403 }));
    const email = cp.email as unknown as { injectedDriver: unknown; onGraphCall: (e: DriverCallEvent) => void };
    const driver = new GraphMailDriver(creds, { fetch: f.fetchImpl, clock: realClock, ...bases, onCall: email.onGraphCall });
    expect((await driver.checkCanary('office@church.org')).ok).toBe(true);
    expect(cp.email.listEvents({ kinds: ['graph'] })).toEqual([]);
    await driver.checkAccess(); // the same refusal on Halley's own mailbox is one
    expect(cp.email.listEvents({ kinds: ['graph'] }).map((e) => e.level)).toEqual(['error']);
  });

  it('records poll failures and recovery, subscription failures, rejected notifications, and builds a bundle without secrets', async () => {
    const { cp, users } = await setup();
    let fail = true;
    const f = fakeFetch((url, init) => {
      if (url.pathname === '/v1.0/subscriptions' && init?.method === 'POST') {
        return Response.json({ error: { code: 'InvalidRequest', message: 'Subscription validation request failed. Notification endpoint must respond with 200 OK to validation request.' } }, { status: 400, headers: { 'request-id': 'sub-req' } });
      }
      if (fail) return Response.json({ error: { code: 'ErrorInternalServerError', message: 'boom' } }, { status: 500, headers: { 'request-id': 'poll-req' } });
      return Response.json({ value: [] });
    });
    const email = cp.email as unknown as { injectedDriver: unknown; onGraphCall: (e: DriverCallEvent) => void };
    email.injectedDriver = new GraphMailDriver(creds, { fetch: f.fetchImpl, clock: realClock, ...bases, onCall: email.onGraphCall });

    await cp.email.pollNow();
    await cp.email.pollNow(); // still failing: not recorded twice within the hour
    fail = false;
    await cp.email.pollNow();
    const polls = cp.email.listEvents({ kinds: ['poll'] });
    expect(polls.map((e) => [e.level, e.summary.split(':')[0]])).toEqual([
      ['info', 'Mailbox check works again'],
      ['error', 'Mailbox check failed'],
    ]);
    expect(JSON.stringify(polls[1]!.detail)).toContain('poll-req');
    expect(cp.email.listEvents({ kinds: ['graph'] }).some((e) => e.level === 'error' && JSON.stringify(e.detail).includes('poll-req'))).toBe(true);

    cp.email.updateSettings({ webhookEnabled: true });
    await cp.email.housekeeping();
    const sub = cp.email.listEvents({ kinds: ['subscription'] })[0]!;
    expect(sub.level).toBe('error');
    expect(sub.summary).toContain('Subscription validation request failed');
    expect(sub.detail).toMatchObject({ notificationUrl: 'https://halley.church.org/api/email/notifications', lastValidationAt: null });
    expect(String(sub.detail!.hint)).toContain('reachable');
    expect(cp.email.listEvents({ kinds: ['config'] })[0]!.summary).toBe('Settings changed: webhookEnabled');

    // a validation handshake and a forged notification are both recorded
    await cp.app.request('/api/email/notifications?validationToken=abc', { method: 'POST' });
    cp.email.store.setJson('email_subscription', { id: 'sub-1', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), clientState: 'secret-client-state' });
    expect(cp.email.handleNotification({ value: [{ clientState: 'forged', subscriptionId: 'sub-1' }] }).accepted).toBe(0);
    const hooks = cp.email.listEvents({ kinds: ['webhook'] });
    expect(hooks.map((e) => e.summary)).toEqual(['Rejected 1 notification(s)', 'Microsoft validated the notification URL (handshake reached Halley)']);
    expect(hooks[0]!.detail).toMatchObject({ rejected: { 'clientState does not match': 1 } });
    expect((await (await cp.app.request('/api/email/notifications')).text())).toContain('reachable');

    // events API and the downloadable bundle (admins only)
    expect((await cp.app.request('/api/admin/email/diagnostics', { headers: { Cookie: users.office.cookie } })).status).toBe(403);
    const ev = (await (await cp.app.request('/api/admin/email/events?level=error', { headers: { Cookie: users.it.cookie } })).json()) as { events: Array<{ level: string }> };
    expect(ev.events.length).toBeGreaterThan(0);
    expect(ev.events.every((e) => e.level === 'error')).toBe(true);
    const res = await cp.app.request('/api/admin/email/diagnostics', { headers: { Cookie: users.it.cookie } });
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="halley-email-diagnostics-.*\.json"/);
    const text = await res.text();
    const bundle = JSON.parse(text) as { format: string; events: unknown[]; graphCalls: Array<{ requestId: string | null; clientRequestId: string }>; status: { settings: { tenantId: string } } };
    expect(bundle.format).toBe('halley-email-diagnostics');
    expect(bundle.status.settings.tenantId).toBe(TENANT);
    expect(bundle.graphCalls.some((c) => c.requestId === 'poll-req')).toBe(true);
    expect(bundle.events.length).toBeGreaterThan(3);
    expect(text).not.toContain('secret-client-state');
    expect(text).not.toContain('PRIVATE KEY');
    expect(text).not.toContain('"tok"');
  });

  it('records failed sends with the Graph error', async () => {
    const { cp } = await setup();
    const f = fakeFetch((url) =>
      url.pathname.endsWith('/sendMail')
        ? Response.json({ error: { code: 'ErrorSendAsDenied', message: 'The user account which was used to submit this request does not have the right to send mail on behalf of the specified sending account.' } }, { status: 403, headers: { 'request-id': 'send-req' } })
        : Response.json({ value: [] }),
    );
    (cp.email as unknown as { injectedDriver: unknown }).injectedDriver = new GraphMailDriver(creds, { fetch: f.fetchImpl, clock: realClock, ...bases });
    await expect(cp.email.sendSelfTest()).rejects.toThrow('ErrorSendAsDenied');
    const send = cp.email.listEvents({ kinds: ['send'] })[0]!;
    expect(send.level).toBe('error');
    expect(send.detail).toMatchObject({ kind: 'selftest', to: 'halley@church.org', code: 'ErrorSendAsDenied', graph: { requestId: 'send-req' } });
  });
});

describe('setup report', () => {
  const base: SetupReport = {
    format: 'halley-mail-setup',
    version: 1,
    scriptVersion: '2',
    finishedAt: new Date().toISOString(),
    outcome: 'warnings',
    tenantId: TENANT,
    appId: 'app-1',
    mailbox: 'halley@church.org',
    mailboxObjectId: 'obj-1',
    canaryMailbox: 'office@church.org',
    appCertificates: [{ thumbprint: 'AAAA', endDateTime: '2020-01-01T00:00:00Z', displayName: 'old' }],
    managementScope: { name: 'Halley mailbox only', filter: "ExternalDirectoryObjectId -eq 'obj-1'" },
    entraMailPermissions: [],
    scopeTests: { own: true, canary: false },
    rejectDirectSend: true,
    steps: [{ step: 'Shared mailbox', status: 'OK', detail: 'exists' }],
  };
  const settings = { tenantId: TENANT, clientId: 'app-1', mailbox: 'halley@church.org', canaryMailbox: 'office@church.org' };

  it('flags mismatched IDs, a certificate missing from the app, broad permissions and failed steps', () => {
    const checks = analyzeSetupReport(
      { ...base, appId: 'app-2', entraMailPermissions: ['Mail.ReadWrite'], scopeTests: { own: false, canary: true }, steps: [{ step: 'Management scope', status: 'FAIL', detail: 'Access denied', error: { message: 'Access denied' } }] },
      { settings, cert: { active: { thumbprint: 'BBBB' }, pending: null }, now: Date.now() },
    );
    const fails = checks.filter((c) => c.level === 'fail').map((c) => c.label);
    expect(fails).toEqual(['Script run', 'App (client) ID', 'Certificate (active)', 'Entra permissions', 'Scope: canary mailbox']);
    expect(checks.find((c) => c.label === 'Certificate (active)')!.detail).toContain('BBBB');
    expect(checks.some((c) => c.label === 'Expired certificate on the app')).toBe(true);
    expect(checks.find((c) => c.label === 'Scope: Halley mailbox')!.level).toBe('warn');
  });

  it('a contradictory canary scope test is a warning that points to Test connection', () => {
    const checks = analyzeSetupReport({ ...base, scopeTests: { own: true, canary: true, canaryContradicted: true } }, { settings, cert: { active: { thumbprint: 'AAAA' }, pending: null }, now: Date.now() });
    const c = checks.find((x) => x.label === 'Scope: canary mailbox')!;
    expect(c.level).toBe('warn');
    expect(c.detail).toContain('Test connection');
  });

  it('an aborted run says the later steps did not run', () => {
    const checks = analyzeSetupReport({ ...base, outcome: 'aborted', error: { message: 'Connect-ExchangeOnline: user canceled' } }, { settings, cert: { active: { thumbprint: 'AAAA' }, pending: null }, now: Date.now() });
    expect(checks[0]).toMatchObject({ level: 'fail', label: 'Script run' });
    expect(checks[0]!.detail).toContain('user canceled');
    expect(checks.find((c) => c.label === 'Certificate (active)')!.level).toBe('ok');
  });

  it('upload: stores the report, cross-checks with the active certificate, records an event, rejects other files', async () => {
    const { cp, users } = await setup();
    cp.email.updateSettings({ clientId: 'app-1', canaryMailbox: 'office@church.org' });
    const pending = await cp.email.generatePendingCert();
    const post = (body: string) =>
      cp.app.request('/api/admin/email/setup-report', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: users.it.cookie }, body });
    // PowerShell 5 writes a UTF-8 BOM
    const ok = await post(`﻿${JSON.stringify({ ...base, appCertificates: [{ thumbprint: pending.thumbprint }] })}`);
    expect(ok.status).toBe(200);
    const { checks } = (await ok.json()) as { checks: Array<{ level: string; label: string }> };
    expect(checks.filter((c) => c.level === 'fail')).toEqual([]);
    expect(checks.find((c) => c.label === 'Certificate (pending)')!.level).toBe('ok');
    const stored = (await (await cp.app.request('/api/admin/email/setup-report', { headers: { Cookie: users.it.cookie } })).json()) as { setup: { report: { appId: string } } };
    expect(stored.setup.report.appId).toBe('app-1');
    expect(cp.email.listEvents({ kinds: ['setup'] })[0]!.summary).toContain('Imported a setup report');
    expect((await post('{"hello":1}')).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
  });
});
