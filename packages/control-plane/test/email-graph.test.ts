import { describe, expect, it } from 'vitest';
import { realClock } from '../src/clock.js';
import { generateSelfSignedCertificate } from '../src/email/cert.js';
import { GraphMailDriver } from '../src/email/drivers.js';
import { parseMail } from '../src/email/mime.js';
import { eml, internal, setup } from './helpers/email-fixture.js';

/**
 * A fake Microsoft Graph + Entra token endpoint holding an in-memory mailbox. It checks what the
 * real service requires: bearer token, ImmutableId preference, raw MIME send as base64 text/plain.
 */
function fakeGraph(mailbox: string) {
  const messages = new Map<string, { folder: string; raw: string; received: string }>();
  const sent: string[] = [];
  const subs = new Map<string, { expirationDateTime: string; notificationUrl: string; clientState: string; resource: string }>();
  const calls: string[] = [];
  let processedId: string | null = null;
  let throttleNext = 1;
  let n = 0;
  const add = (folder: string, raw: string) => {
    const id = `AAMk${++n}+/=`;
    messages.set(id, { folder, raw, received: new Date(Date.now() + n).toISOString() });
    return id;
  };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.pathname}`);
    if (url.hostname === 'login.test') {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
      expect(body.get('client_assertion')!.split('.')).toHaveLength(3);
      return Response.json({ access_token: 'tok', expires_in: 3600 });
    }
    if (url.hostname !== 'graph.test') return new Response(null, { status: 404 });
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer tok');
    expect(headers.get('prefer')).toBe('IdType="ImmutableId"');
    if (throttleNext > 0 && url.pathname.endsWith('/messages') && method === 'GET') {
      throttleNext--;
      return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
    }
    const path = decodeURIComponent(url.pathname);
    const mb = `/v1.0/users/${mailbox}`;
    if (path.startsWith('/v1.0/users/office@church.org')) return Response.json({ error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } }, { status: 403 });
    let m: RegExpExecArray | null;
    const raw = url.pathname;
    const msgRoute = (suffix: string) => {
      const r = new RegExp(`^/v1\\.0/users/${encodeURIComponent(mailbox).replace('%40', '(?:@|%40)')}/messages/([^/]+)/${suffix}$`).exec(raw);
      return r ? decodeURIComponent(r[1]!) : null;
    };
    let mid: string | null;
    if ((m = new RegExp(`^${mb}/mailFolders/(inbox|junkemail)/messages$`).exec(path))) {
      const folder = m[1] === 'inbox' ? 'inbox' : 'junk';
      const value = [...messages.entries()]
        .filter(([, v]) => v.folder === folder)
        .sort((a, b) => a[1].received.localeCompare(b[1].received))
        .slice(0, Number(url.searchParams.get('$top') ?? 10))
        .map(([id, v]) => ({ id, receivedDateTime: v.received }));
      return Response.json({ value });
    }
    if ((m = new RegExp(`^${mb}/mailFolders/inbox$`).exec(path))) return Response.json({ id: 'inbox', totalItemCount: messages.size });
    if ((mid = msgRoute('\\$value'))) {
      const msg = messages.get(mid);
      return msg ? new Response(msg.raw) : Response.json({ error: { code: 'ErrorItemNotFound' } }, { status: 404 });
    }
    if (path === `${mb}/mailFolders` && method === 'GET') return Response.json({ value: processedId ? [{ id: processedId }] : [] });
    if (path === `${mb}/mailFolders` && method === 'POST') {
      processedId = 'processed-folder';
      return Response.json({ id: processedId }, { status: 201 });
    }
    if ((mid = msgRoute('move'))) {
      const msg = messages.get(mid);
      expect(JSON.parse(String(init?.body))).toEqual({ destinationId: processedId });
      if (msg) msg.folder = 'processed';
      return Response.json({ id: mid }, { status: 201 });
    }
    if ((mid = msgRoute('permanentDelete'))) {
      messages.delete(mid);
      return new Response(null, { status: 204 });
    }
    if (path === `${mb}/sendMail`) {
      expect(headers.get('content-type')).toBe('text/plain');
      sent.push(Buffer.from(String(init?.body), 'base64').toString('utf8'));
      return new Response(null, { status: 202 });
    }
    if (path === '/v1.0/subscriptions' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      expect(body.changeType).toBe('created');
      expect(body.resource).toBe(`users/${mailbox}/mailFolders('inbox')/messages`);
      const id = `sub-${subs.size + 1}`;
      subs.set(id, body);
      return Response.json({ id, expirationDateTime: body.expirationDateTime }, { status: 201 });
    }
    if ((m = /^\/v1\.0\/subscriptions\/(.+)$/.exec(path)) && method === 'PATCH') {
      const sub = subs.get(m[1]!);
      if (!sub) return Response.json({ error: { code: 'ResourceNotFound' } }, { status: 404 });
      sub.expirationDateTime = JSON.parse(String(init?.body)).expirationDateTime;
      return Response.json({ id: m[1], expirationDateTime: sub.expirationDateTime });
    }
    return Response.json({ error: { code: 'NotImplemented', message: path } }, { status: 501 });
  };
  return { fetchImpl, add, messages, sent, subs, calls };
}

describe('Graph mail driver against a fake Graph API', () => {
  it('runs the intake flow end to end through GraphMailDriver', async () => {
    const graph = fakeGraph('halley@church.org');
    const cert = generateSelfSignedCertificate({ commonName: 'Halley Mail', validDays: 30 });
    const driver = new GraphMailDriver(
      { tenantId: 't', clientId: 'c', mailbox: 'halley@church.org', privateKeyPem: cert.privateKeyPem, certificateDer: cert.certificateDer },
      { fetch: graph.fetchImpl as typeof fetch, clock: realClock, graphBase: 'https://graph.test/v1.0', loginBase: 'https://login.test' },
    );
    expect(await driver.checkAccess()).toMatchObject({ ok: true });
    expect(await driver.checkCanary('office@church.org')).toMatchObject({ ok: true });

    const { cp, runner } = await setup();
    // swap in the Graph driver for this control plane
    (cp.email as unknown as { injectedDriver: unknown }).injectedDriver = driver;
    cp.email.updateSettings({ webhookEnabled: true });

    graph.add('inbox', eml({ From: 'Linda <office@church.org>', To: 'halley@church.org', Subject: 'Picnic page', 'Message-ID': '<g1@church.org>', ...internal }, 'Please add the picnic'));
    graph.add('junk', eml({ From: 'spam@spam.biz', To: 'halley@church.org', Subject: 'Win', 'Message-ID': '<sp@spam.biz>' }, 'click'));
    await cp.email.pollNow();
    await cp.email.idle();

    expect(runner.prompts).toHaveLength(1);
    expect(runner.prompts[0]!.text).toContain('Please add the picnic');
    // processed mail moved to the Processed folder (created on first use); spam left in Junk
    expect([...graph.messages.values()].map((m) => m.folder).sort()).toEqual(['junk', 'processed']);
    // the status reply was sent as raw MIME with our own threading headers
    expect(graph.sent).toHaveLength(1);
    const reply = parseMail(graph.sent[0]!);
    expect(reply.subject).toBe('[Halley: Ready] Picnic page');
    expect(reply.inReplyTo).toEqual(['<g1@church.org>']);
    expect(reply.header('auto-submitted')).toBe('auto-replied');
    // ImmutableId ids with '/', '+', '=' round-trip through the store
    expect(cp.email.store.listInbound({ limit: 5 }).map((r) => r.id).every((id) => id.startsWith('AAMk'))).toBe(true);
    // 429 was retried
    expect(graph.calls.filter((c) => c.endsWith('/mailFolders/inbox/messages')).length).toBeGreaterThanOrEqual(2);

    // subscription creation + renewal
    const prevUrl = cp.email.webhookUrl();
    expect(prevUrl).toBe('https://halley.church.org/api/email/notifications');
    await cp.email.housekeeping();
    expect(graph.subs.size).toBe(1);
    const sub = cp.email.store.getJson<{ id: string; expiresAt: string; clientState: string }>('email_subscription', { id: '', expiresAt: '', clientState: '' });
    cp.email.store.setJson('email_subscription', { ...sub, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    await cp.email.housekeeping();
    expect(graph.subs.size).toBe(1); // renewed, not recreated
    expect(Date.parse(graph.subs.get(sub.id)!.expirationDateTime)).toBeGreaterThan(Date.now() + 2 * 86_400_000);

    // retention deletes the mailbox copy permanently
    const id = cp.email.store.listInbound({ limit: 5 }).find((r) => r.status === 'delivered')!.id;
    await cp.email.deleteNow(id);
    expect(graph.messages.has(id)).toBe(false);
  });
});
