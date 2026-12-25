/**
 * Mail drivers. Both expose the same small surface so the whole intake flow (classify → thread →
 * session → reply) runs identically against Microsoft Graph or a folder of .eml files (tests,
 * laptops, CI, and dry runs without a tenant).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Clock, FetchFn } from '../clock.js';
import { ignore, orDefault } from '../log.js';
import { buildClientAssertion } from './cert.js';
import { parseMail } from './mime.js';

export type MailFolder = 'inbox' | 'junk';

export interface MailListItem {
  id: string;
  receivedAt: string;
}

export interface AccessCheck {
  ok: boolean;
  detail: string;
}

export interface MailSubscription {
  id: string;
  expiresAt: string;
}

export interface MailDriver {
  readonly kind: 'graph' | 'fixtures';
  /** Oldest first. */
  listMessages(folder: MailFolder, top: number): Promise<MailListItem[]>;
  getRawMessage(id: string): Promise<Buffer>;
  moveToProcessed(id: string): Promise<void>;
  permanentDelete(id: string): Promise<void>;
  sendRaw(mime: string): Promise<void>;
  /** Permanently deletes Halley's copy of a sent message (retention). */
  deleteSentCopy(internetMessageId: string): Promise<void>;
  /** Token + own mailbox read. */
  checkAccess(): Promise<AccessCheck>;
  /** Must be DENIED (403) for read and send on a mailbox Halley should not reach. */
  checkCanary(canaryMailbox: string): Promise<AccessCheck>;
  /** Push notifications for new Inbox mail. */
  createSubscription(notificationUrl: string, clientState: string, expiresAt: Date): Promise<MailSubscription>;
  renewSubscription(id: string, expiresAt: Date): Promise<MailSubscription>;
  deleteSubscription(id: string): Promise<void>;
}

/** Identifiers Microsoft support asks for, plus where the call went. */
export interface GraphDiagnostics {
  method: string;
  path: string;
  status: number;
  /** Graph's request-id response header (or Entra's trace_id for sign-in). */
  requestId: string | null;
  /** The client-request-id Halley sent (or Entra's correlation_id for sign-in). */
  clientRequestId: string | null;
  /** Server timestamp (Date header or Entra's timestamp). */
  serverTime: string | null;
  /** x-ms-ags-diagnostic: the Graph data-centre that served the call. */
  agsDiagnostic?: string | null;
  /** Entra error codes (sign-in failures). */
  errorCodes?: number[];
}

/** One Graph or Entra round trip, reported to the service's diagnostics log. */
export interface DriverCallEvent extends GraphDiagnostics {
  at: string;
  ms: number;
  attempt: number;
  /** Graph or Entra error code for failed calls. */
  error?: string;
}

export class MailDriverError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly diag: GraphDiagnostics | null = null,
  ) {
    super(message);
    this.name = 'MailDriverError';
  }
}

/** Short "(request-id …, …)" suffix for messages shown to admins. */
export function diagSuffix(d: GraphDiagnostics | null | undefined): string {
  if (!d) return '';
  const parts = [d.requestId && `request-id ${d.requestId}`, d.clientRequestId && `client-request-id ${d.clientRequestId}`, d.serverTime && `at ${d.serverTime}`].filter(Boolean);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

// ---------------------------------------------------------------------------------------------
// Fixtures driver: <root>/{inbox,junk,processed,outbox}/*.eml
// ---------------------------------------------------------------------------------------------

export class FixturesMailDriver implements MailDriver {
  readonly kind = 'fixtures' as const;
  private subs = new Map<string, MailSubscription & { url: string; clientState: string }>();
  private sentCount = 0;

  constructor(readonly root: string) {}

  private dir(name: string): string {
    return path.join(this.root, name);
  }

  async init(): Promise<void> {
    for (const d of ['inbox', 'junk', 'processed', 'outbox']) await fs.mkdir(this.dir(d), { recursive: true });
  }

  async listMessages(folder: MailFolder, top: number): Promise<MailListItem[]> {
    await this.init();
    const names = (await fs.readdir(this.dir(folder))).filter((n) => n.endsWith('.eml')).sort();
    const items: MailListItem[] = [];
    for (const n of names.slice(0, top)) {
      const st = await fs.stat(path.join(this.dir(folder), n));
      items.push({ id: `${folder}~${n}`, receivedAt: st.mtime.toISOString() });
    }
    return items;
  }

  private resolve(id: string): string {
    const [folder, name] = id.split('~');
    return path.join(this.root, path.basename(folder ?? ''), path.basename(name ?? ''));
  }

  async getRawMessage(id: string): Promise<Buffer> {
    try {
      return await fs.readFile(this.resolve(id));
    } catch (err) {
      const base = path.basename(id);
      try {
        return await fs.readFile(path.join(this.dir('processed'), base.split('~').pop()!));
      } catch {
        throw err;
      }
    }
  }

  async moveToProcessed(id: string): Promise<void> {
    await this.init();
    const src = this.resolve(id);
    try {
      await fs.rename(src, path.join(this.dir('processed'), path.basename(src)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  async permanentDelete(id: string): Promise<void> {
    for (const p of [this.resolve(id), path.join(this.dir('processed'), path.basename(this.resolve(id)))]) {
      await fs.rm(p, { force: true });
    }
  }

  async sendRaw(mime: string): Promise<void> {
    await this.init();
    // The number keeps the send order of emails sent within one millisecond
    const stamp = `${Date.now()}-${String(this.sentCount++).padStart(6, '0')}-${crypto.randomBytes(3).toString('hex')}`;
    await fs.writeFile(path.join(this.dir('outbox'), `${stamp}.eml`), mime, 'utf8');
  }

  /** Test helper: parsed messages in the outbox, oldest first. */
  async sent(): Promise<ReturnType<typeof parseMail>[]> {
    await this.init();
    const names = (await fs.readdir(this.dir('outbox'))).filter((n) => n.endsWith('.eml')).sort();
    return Promise.all(names.map(async (n) => parseMail(await fs.readFile(path.join(this.dir('outbox'), n)))));
  }

  async deleteSentCopy(internetMessageId: string): Promise<void> {
    await this.init();
    for (const n of await fs.readdir(this.dir('outbox'))) {
      const p = path.join(this.dir('outbox'), n);
      const m = parseMail(await fs.readFile(p));
      if (m.messageId === internetMessageId.toLowerCase()) await fs.rm(p, { force: true });
    }
  }

  async checkAccess(): Promise<AccessCheck> {
    await this.init();
    return { ok: true, detail: `fixtures folder ${this.root}` };
  }

  async checkCanary(): Promise<AccessCheck> {
    return { ok: true, detail: 'fixtures driver has no other mailboxes' };
  }

  async createSubscription(notificationUrl: string, clientState: string, expiresAt: Date): Promise<MailSubscription> {
    const sub = { id: crypto.randomUUID(), expiresAt: expiresAt.toISOString(), url: notificationUrl, clientState };
    this.subs.set(sub.id, sub);
    return { id: sub.id, expiresAt: sub.expiresAt };
  }

  async renewSubscription(id: string, expiresAt: Date): Promise<MailSubscription> {
    const sub = this.subs.get(id);
    if (!sub) throw new MailDriverError('subscription not found', 404, 'ResourceNotFound');
    sub.expiresAt = expiresAt.toISOString();
    return { id, expiresAt: sub.expiresAt };
  }

  async deleteSubscription(id: string): Promise<void> {
    this.subs.delete(id);
  }
}

// ---------------------------------------------------------------------------------------------
// Microsoft Graph driver (certificate client credentials)
// ---------------------------------------------------------------------------------------------

export interface GraphCredentials {
  tenantId: string;
  clientId: string;
  mailbox: string;
  privateKeyPem: string;
  certificateDer: Buffer;
}

const GRAPH = 'https://graph.microsoft.com/v1.0';
const FOLDER_IDS: Record<MailFolder, string> = { inbox: 'inbox', junk: 'junkemail' };

export class GraphMailDriver implements MailDriver {
  readonly kind = 'graph' as const;
  private token: { value: string; expiresAt: number } | null = null;
  private processedFolderId: string | null = null;

  constructor(
    private creds: GraphCredentials,
    private deps: { fetch?: FetchFn; clock: Clock; graphBase?: string; loginBase?: string; onCall?: (e: DriverCallEvent) => void },
  ) {}

  private get f(): FetchFn {
    return this.deps.fetch ?? fetch;
  }

  private get base(): string {
    return this.deps.graphBase ?? GRAPH;
  }

  private mb(address = this.creds.mailbox): string {
    return `${this.base}/users/${encodeURIComponent(address)}`;
  }

  /** Gets (and caches until ~5 minutes before expiry) an app-only token. */
  async getToken(): Promise<string> {
    const now = this.deps.clock.now();
    if (this.token && this.token.expiresAt - 5 * 60_000 > now) return this.token.value;
    const assertion = buildClientAssertion({
      tenantId: this.creds.tenantId,
      clientId: this.creds.clientId,
      privateKeyPem: this.creds.privateKeyPem,
      certificateDer: this.creds.certificateDer,
      nowMs: now,
    });
    const loginBase = this.deps.loginBase ?? 'https://login.microsoftonline.com';
    const started = Date.now();
    const clientRequestId = crypto.randomUUID();
    const tokenPath = `/${this.creds.tenantId}/oauth2/v2.0/token`;
    let res: Response;
    try {
      res = await this.f(`${loginBase}/${encodeURIComponent(this.creds.tenantId)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'client-request-id': clientRequestId, 'return-client-request-id': 'true' },
        body: new URLSearchParams({
          client_id: this.creds.clientId,
          scope: 'https://graph.microsoft.com/.default',
          grant_type: 'client_credentials',
          client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
          client_assertion: assertion,
        }),
        signal: this.deps.clock.timeoutSignal(20_000),
      });
    } catch (err) {
      const diag: GraphDiagnostics = { method: 'POST', path: tokenPath, status: 0, requestId: null, clientRequestId, serverTime: null };
      this.report(diag, started, 0, 'network');
      throw new MailDriverError(`Could not reach Microsoft sign-in (${(err as Error).message}). Check the NAS's internet access and DNS.`, 0, 'network', diag);
    }
    const body = (await orDefault(res.json(), {}, 'graph: token response is not JSON', { status: res.status })) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
      error_codes?: number[];
      trace_id?: string;
      correlation_id?: string;
      timestamp?: string;
    };
    const diag: GraphDiagnostics = {
      method: 'POST',
      path: tokenPath,
      status: res.status,
      requestId: body.trace_id ?? res.headers.get('x-ms-request-id'),
      clientRequestId: body.correlation_id ?? res.headers.get('client-request-id') ?? clientRequestId,
      serverTime: body.timestamp ?? res.headers.get('date'),
      errorCodes: body.error_codes,
    };
    if (!res.ok || !body.access_token) {
      const desc = body.error_description ?? '';
      const code = /AADSTS\d+/.exec(desc)?.[0] ?? body.error ?? `HTTP ${res.status}`;
      this.report(diag, started, 0, code);
      const first = desc.split(/\r?\n/)[0]?.trim();
      throw new MailDriverError(`Sign-in to Microsoft failed (${code}): ${describeAadError(code)}${first ? ` Microsoft said: ${first}` : ''}${diagSuffix(diag)}`, res.status || 401, code, diag);
    }
    this.report(diag, started, 0);
    this.token = { value: body.access_token, expiresAt: now + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  private report(d: GraphDiagnostics, started: number, attempt: number, error?: string): void {
    if (!this.deps.onCall) return;
    try {
      this.deps.onCall({ ...d, at: new Date(started).toISOString(), ms: Date.now() - started, attempt, ...(error ? { error } : {}) });
    } catch (err) {
      ignore(err, 'graph: diagnostics callback failed', {}, 'debug');
    }
  }

  private async graph(url: string, init: RequestInit & { raw?: boolean } = {}, attempt = 0): Promise<Response> {
    const token = await this.getToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('Prefer', 'IdType="ImmutableId"');
    const clientRequestId = crypto.randomUUID();
    headers.set('client-request-id', clientRequestId);
    headers.set('return-client-request-id', 'true');
    const method = init.method ?? 'GET';
    const u = new URL(url);
    const pathOnly = u.pathname.replace(/^\/(v1\.0|beta)/, '');
    const started = Date.now();
    let res: Response;
    try {
      res = await this.f(url, { ...init, headers, signal: init.signal ?? this.deps.clock.timeoutSignal(60_000) });
    } catch (err) {
      const diag: GraphDiagnostics = { method, path: pathOnly, status: 0, requestId: null, clientRequestId, serverTime: null };
      this.report(diag, started, attempt, 'network');
      throw new MailDriverError(`Could not reach Microsoft Graph (${(err as Error).message}). Check the NAS's internet access and DNS.`, 0, 'network', diag);
    }
    const diag = responseDiag(res, method, pathOnly, clientRequestId);
    this.report(diag, started, attempt, res.ok ? undefined : `HTTP${res.status}`);
    diagnosticsByResponse.set(res, diag);
    if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < 4) {
      const retryAfter = Number(res.headers.get('retry-after')) || 2 ** attempt * 2;
      await this.deps.clock.sleep(Math.min(120, retryAfter) * 1000);
      return this.graph(url, init, attempt + 1);
    }
    if (res.status === 401 && attempt === 0) {
      this.token = null;
      return this.graph(url, init, attempt + 1);
    }
    return res;
  }

  private async json<T>(url: string, init: RequestInit = {}): Promise<T> {
    const res = await this.graph(url, init);
    if (!res.ok) throw await graphError(res);
    if (res.status === 202 || res.status === 204) return {} as T;
    return (await res.json()) as T;
  }

  async listMessages(folder: MailFolder, top: number): Promise<MailListItem[]> {
    const q = new URLSearchParams({ $select: 'id,receivedDateTime', $orderby: 'receivedDateTime asc', $top: String(top) });
    const data = await this.json<{ value: Array<{ id: string; receivedDateTime: string }> }>(
      `${this.mb()}/mailFolders/${FOLDER_IDS[folder]}/messages?${q}`,
    );
    return data.value.map((m) => ({ id: m.id, receivedAt: m.receivedDateTime }));
  }

  async getRawMessage(id: string): Promise<Buffer> {
    const res = await this.graph(`${this.mb()}/messages/${encodeURIComponent(id)}/$value`);
    if (!res.ok) throw await graphError(res);
    return Buffer.from(await res.arrayBuffer());
  }

  private async ensureProcessedFolder(): Promise<string> {
    if (this.processedFolderId) return this.processedFolderId;
    const q = new URLSearchParams({ $filter: "displayName eq 'Processed'", $select: 'id' });
    const found = await this.json<{ value: Array<{ id: string }> }>(`${this.mb()}/mailFolders?${q}`);
    if (found.value[0]) {
      this.processedFolderId = found.value[0].id;
    } else {
      const created = await this.json<{ id: string }>(`${this.mb()}/mailFolders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: 'Processed' }),
      });
      this.processedFolderId = created.id;
    }
    return this.processedFolderId;
  }

  async moveToProcessed(id: string): Promise<void> {
    const dest = await this.ensureProcessedFolder();
    const res = await this.graph(`${this.mb()}/messages/${encodeURIComponent(id)}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ destinationId: dest }),
    });
    if (res.status === 404) {
      // The folder was deleted or renamed: look it up again next time
      this.processedFolderId = null;
      const err = await graphError(res);
      if (err.code === 'ErrorItemNotFound') return;
      throw err;
    }
    if (!res.ok) throw await graphError(res);
  }

  async permanentDelete(id: string): Promise<void> {
    const res = await this.graph(`${this.mb()}/messages/${encodeURIComponent(id)}/permanentDelete`, { method: 'POST' });
    if (!res.ok && res.status !== 404) throw await graphError(res);
  }

  async sendRaw(mime: string): Promise<void> {
    const res = await this.graph(`${this.mb()}/sendMail`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: Buffer.from(mime, 'utf8').toString('base64'),
    });
    if (!res.ok) throw await graphError(res);
  }

  async deleteSentCopy(internetMessageId: string): Promise<void> {
    const q = new URLSearchParams({ $filter: `internetMessageId eq '${internetMessageId.replace(/'/g, "''")}'`, $select: 'id' });
    const found = await this.json<{ value: Array<{ id: string }> }>(`${this.mb()}/mailFolders/sentitems/messages?${q}`);
    for (const m of found.value) await this.permanentDelete(m.id);
  }

  async checkAccess(): Promise<AccessCheck> {
    try {
      await this.getToken();
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
    const res = await this.graph(`${this.mb()}/mailFolders/inbox?$select=id,totalItemCount`);
    if (!res.ok) {
      const err = await graphError(res);
      return { ok: false, detail: `Signed in, but reading ${this.creds.mailbox} failed: ${err.message}` };
    }
    return { ok: true, detail: `Signed in and read ${this.creds.mailbox}` };
  }

  async checkCanary(canaryMailbox: string): Promise<AccessCheck> {
    const read = await this.graph(`${this.mb(canaryMailbox)}/mailFolders/inbox?$select=id`);
    const send = await this.graph(`${this.mb(canaryMailbox)}/sendMail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // No recipients: if sending were allowed this fails with 400, never actually sends
      body: JSON.stringify({ message: { subject: 'Halley scope check', body: { content: 'x' }, toRecipients: [] }, saveToSentItems: false }),
    });
    const readDenied = read.status === 403;
    const sendDenied = send.status === 403;
    if (readDenied && sendDenied) return { ok: true, detail: `Read and send on ${canaryMailbox} are denied (403), as they should be` };
    const ids = [diagnosticsByResponse.get(read), diagnosticsByResponse.get(send)].map((d) => d?.requestId ?? '?').join(', ');
    return {
      ok: false,
      detail: `Halley can reach ${canaryMailbox} (read HTTP ${read.status}, send HTTP ${send.status}; request-ids ${ids}). The app's permissions are not limited to the Halley mailbox: remove any Mail.* permissions in Entra and rerun setup-mail.ps1.`,
    };
  }

  async createSubscription(notificationUrl: string, clientState: string, expiresAt: Date): Promise<MailSubscription> {
    const sub = await this.json<{ id: string; expirationDateTime: string }>(`${this.base}/subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        changeType: 'created',
        notificationUrl,
        lifecycleNotificationUrl: notificationUrl,
        resource: `users/${this.creds.mailbox}/mailFolders('inbox')/messages`,
        expirationDateTime: expiresAt.toISOString(),
        clientState,
      }),
    });
    return { id: sub.id, expiresAt: sub.expirationDateTime };
  }

  async renewSubscription(id: string, expiresAt: Date): Promise<MailSubscription> {
    const sub = await this.json<{ id: string; expirationDateTime: string }>(`${this.base}/subscriptions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expirationDateTime: expiresAt.toISOString() }),
    });
    return { id: sub.id, expiresAt: sub.expirationDateTime };
  }

  async deleteSubscription(id: string): Promise<void> {
    const res = await this.graph(`${this.base}/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw await graphError(res);
  }
}

/** The diagnostics of each Graph response, for building errors after the fact. */
const diagnosticsByResponse = new WeakMap<Response, GraphDiagnostics>();

function responseDiag(res: Response, method: string, path: string, clientRequestId: string): GraphDiagnostics {
  return {
    method,
    path,
    status: res.status,
    requestId: res.headers.get('request-id'),
    clientRequestId: res.headers.get('client-request-id') ?? clientRequestId,
    serverTime: res.headers.get('date'),
    agsDiagnostic: res.headers.get('x-ms-ags-diagnostic'),
  };
}

async function graphError(res: Response): Promise<MailDriverError> {
  const diag = diagnosticsByResponse.get(res) ?? null;
  let code = `HTTP${res.status}`;
  let message = `Microsoft Graph returned HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; innerError?: { 'request-id'?: string; date?: string } } };
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = `${body.error.code}: ${body.error.message}`;
    if (diag && !diag.requestId && body.error?.innerError?.['request-id']) diag.requestId = body.error.innerError['request-id'];
  } catch (err) {
    ignore(err, 'graph: error body is not JSON', { status: res.status }, 'debug');
  }
  const where = diag ? ` [${diag.method} ${diag.path}]` : '';
  return new MailDriverError(`${message}${where}${diagSuffix(diag)}`, res.status, code, diag);
}

export function describeAadError(code: string): string {
  switch (code) {
    case 'AADSTS700027':
      return 'the certificate is not on the app, or was removed. Download halley-mail.cer and run the setup script again (step 2 of the email setup).';
    case 'AADSTS7000222':
      return 'the credential has expired. Renew the certificate in Admin → Email requests → Connection.';
    case 'AADSTS700016':
      return 'the app (client) ID was not found in this tenant. Check the IDs in Admin → Email requests → Connection → Change setup.';
    case 'AADSTS90002':
      return 'the tenant ID was not found.';
    case 'AADSTS7000215':
      return 'the credential is invalid.';
    default:
      return 'the full error is in Admin → Email requests → Connection, under Activity.';
  }
}
