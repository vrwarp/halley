/**
 * Self-signed X.509 certificate generation for the Entra app credential. The private key is
 * generated on the NAS and never leaves it; the admin uploads only the public `.cer` to Entra.
 * Node can parse certificates but not create them, so this writes the small amount of DER needed.
 */
import crypto from 'node:crypto';

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(value.length), value]);
}

const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const nul = () => Buffer.from([0x05, 0x00]);

function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const bytes: number[] = [parts[0]! * 40 + parts[1]!];
  for (const p of parts.slice(2)) {
    const chunk: number[] = [];
    let n = p;
    chunk.unshift(n & 0x7f);
    n >>= 7;
    while (n > 0) {
      chunk.unshift((n & 0x7f) | 0x80);
      n >>= 7;
    }
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function integer(buf: Buffer): Buffer {
  let b = buf;
  while (b.length > 1 && b[0] === 0 && (b[1]! & 0x80) === 0) b = b.subarray(1);
  if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

function utf8String(s: string): Buffer {
  return tlv(0x0c, Buffer.from(s, 'utf8'));
}

function time(d: Date): Buffer {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const y = d.getUTCFullYear();
  const body = `${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  if (y >= 1950 && y < 2050) return tlv(0x17, Buffer.from(`${pad(y % 100)}${body}`, 'ascii'));
  return tlv(0x18, Buffer.from(`${pad(y, 4)}${body}`, 'ascii'));
}

function name(commonName: string): Buffer {
  return seq(set(seq(oid('2.5.4.3'), utf8String(commonName))));
}

export interface GeneratedCertificate {
  /** PEM-encoded PKCS#8 private key (keep 0600, never leaves the NAS). */
  privateKeyPem: string;
  /** PEM-encoded certificate. */
  certificatePem: string;
  /** DER bytes of the certificate (what Entra calls a .cer upload). */
  certificateDer: Buffer;
  /** Uppercase hex SHA-1 thumbprint (what Entra shows). */
  thumbprint: string;
  notBefore: Date;
  notAfter: Date;
}

export function generateSelfSignedCertificate(opts: { commonName: string; validDays: number; now?: Date }): GeneratedCertificate {
  const now = opts.now ?? new Date();
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const notAfter = new Date(now.getTime() + opts.validDays * 86_400_000);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const sigAlg = seq(oid('1.2.840.113549.1.1.11'), nul());
  const serial = crypto.randomBytes(16);
  serial[0] = serial[0]! & 0x7f;
  const tbs = seq(
    tlv(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    sigAlg,
    name(opts.commonName),
    seq(time(notBefore), time(notAfter)),
    name(opts.commonName),
    spki,
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, sigAlg, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const x509 = new crypto.X509Certificate(der);
  if (!x509.verify(publicKey)) throw new Error('generated certificate failed self-verification');
  const b64 = der.toString('base64').match(/.{1,64}/g)!.join('\n');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    certificatePem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    certificateDer: der,
    thumbprint: crypto.createHash('sha1').update(der).digest('hex').toUpperCase(),
    notBefore,
    notAfter,
  };
}

/** Reads expiry and thumbprint from a PEM certificate. */
export function inspectCertificate(pem: string): { thumbprint: string; notAfter: Date; der: Buffer } {
  const x = new crypto.X509Certificate(pem);
  return {
    thumbprint: x.fingerprint.replace(/:/g, '').toUpperCase(),
    notAfter: new Date(x.validTo),
    der: x.raw,
  };
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** Builds the RS256 client-assertion JWT Entra expects for certificate credentials. */
export function buildClientAssertion(opts: {
  tenantId: string;
  clientId: string;
  privateKeyPem: string;
  certificateDer: Buffer;
  nowMs: number;
  jti?: string;
}): string {
  const header = {
    alg: 'RS256',
    typ: 'JWT',
    x5t: b64url(crypto.createHash('sha1').update(opts.certificateDer).digest()),
  };
  const iat = Math.floor(opts.nowMs / 1000);
  const payload = {
    aud: `https://login.microsoftonline.com/${opts.tenantId}/oauth2/v2.0/token`,
    iss: opts.clientId,
    sub: opts.clientId,
    jti: opts.jti ?? crypto.randomUUID(),
    nbf: iat - 60,
    iat,
    exp: iat + 600,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput), opts.privateKeyPem);
  return `${signingInput}.${b64url(sig)}`;
}
