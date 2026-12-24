import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildClientAssertion, generateSelfSignedCertificate, inspectCertificate } from '../src/email/cert.js';
import { renderSetupScript } from '../src/email/setup-script.js';
import { computeHeadsUps } from '../src/heads-ups.js';
import { anonymizeEml } from '../src/routes/email.js';
import { GraphMailDriver } from '../src/email/drivers.js';
import { FakeClock } from './helpers/fake-clock.js';

describe('certificate', () => {
  it('generates a valid self-signed cert and a verifiable client assertion', () => {
    const cert = generateSelfSignedCertificate({ commonName: 'Halley Mail', validDays: 730, now: new Date('2026-12-01T00:00:00Z') });
    const x = new crypto.X509Certificate(cert.certificatePem);
    expect(x.subject).toContain('CN=Halley Mail');
    expect(new Date(x.validTo).getUTCFullYear()).toBe(2028);
    expect(inspectCertificate(cert.certificatePem).thumbprint).toBe(cert.thumbprint);
    const jwt = buildClientAssertion({ tenantId: 't', clientId: 'c', privateKeyPem: cert.privateKeyPem, certificateDer: cert.certificateDer, nowMs: Date.parse('2026-12-01T00:00:00Z') });
    const [h, p, sig] = jwt.split('.');
    const header = JSON.parse(Buffer.from(h!, 'base64url').toString());
    const payload = JSON.parse(Buffer.from(p!, 'base64url').toString());
    expect(header).toMatchObject({ alg: 'RS256', x5t: crypto.createHash('sha1').update(cert.certificateDer).digest('base64url') });
    expect(payload).toMatchObject({ iss: 'c', sub: 'c', aud: 'https://login.microsoftonline.com/t/oauth2/v2.0/token' });
    expect(crypto.verify('sha256', Buffer.from(`${h}.${p}`), x.publicKey, Buffer.from(sig!, 'base64url'))).toBe(true);
  });

  it('maps Entra sign-in errors to plain advice', async () => {
    const cert = generateSelfSignedCertificate({ commonName: 'x', validDays: 1 });
    const fetchImpl = async () => Response.json({ error: 'invalid_client', error_description: 'AADSTS700027: Client assertion failed signature validation.' }, { status: 401 });
    const d = new GraphMailDriver({ tenantId: 't', clientId: 'c', mailbox: 'h@x.org', privateKeyPem: cert.privateKeyPem, certificateDer: cert.certificateDer }, { fetch: fetchImpl as typeof fetch, clock: new FakeClock() });
    const r = await d.checkAccess();
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('AADSTS700027');
    expect(r.detail).toContain('run the setup script again');
  });
});

describe('setup-mail.ps1', () => {
  it('the repo copy matches the template', () => {
    const repo = fs.readFileSync(path.resolve(__dirname, '../../../scripts/setup-mail.ps1'), 'utf8');
    expect(repo).toBe(renderSetupScript());
  });
  it('prefills values safely', () => {
    const s = renderSetupScript({ mailbox: "o'brien@church.org" });
    expect(s).toContain("[string]$Mailbox = 'o''brien@church.org'");
  });
});

describe('heads-ups', () => {
  it('flags giving links, external code and new domains, never own domain', () => {
    const h = computeHeadsUps(
      [
        { path: 'a.astro', diff: '-<a href="https://old.org">x</a>\n+<a href="https://tithe.ly/give/church">Give</a>\n+<script src="https://cdn.evil.com/x.js"></script>\n+<a href="https://church.org/about">About</a>' },
      ],
      ['church.org'],
    );
    expect(h.map((x) => x.kind).sort()).toEqual(['external_code', 'giving_link', 'new_domain', 'new_domain']);
    expect(h.some((x) => x.message.includes('church.org'))).toBe(false);
  });
});

describe('anonymize fixture', () => {
  it('replaces addresses and drops the body but keeps auth headers', () => {
    const raw = Buffer.from('From: "Dan" <dan@church.org>\r\nTo: halley@church.org\r\nSubject: secret\r\nAuthentication-Results: dmarc=pass header.from=church.org\r\nX-Other: drop\r\n\r\nprivate body');
    const out = anonymizeEml(raw);
    expect(out).not.toContain('dan@church.org');
    expect(out).not.toContain('private body');
    expect(out).not.toContain('X-Other');
    expect(out).toContain('Authentication-Results: dmarc=pass header.from=church.org');
    expect(out).toContain('Subject: Fixture');
  });
});
