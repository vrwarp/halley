/**
 * Phase 0 check: run Halley's real email handling over a folder of saved .eml files and print what
 * it would decide for each one. No mailbox, Graph access, or running Halley needed.
 *
 *   pnpm --filter @halley/control-plane email:check <folder> \
 *     --tenant <tenant-guid> --domains church.org --users office@church.org,pastor@church.org
 *
 * Save messages as .eml from Outlook (File › Save As), Gmail (⋮ › Download message) or forward them
 * as attachments from an iPhone. Copy any file you want kept as a test into test/fixtures/real-mail/.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { prepareAttachments, quotedSenders } from './agent-bridge.js';
import { classify, isAutomated } from './classify.js';
import { parseMail, type ParsedMail } from './mime.js';
import { splitEmailBody } from './split.js';

export interface CheckOptions {
  tenantId: string;
  internalDomains: string[];
  mailbox: string;
  users: string[];
}

export interface CheckRow {
  file: string;
  from: string;
  subject: string;
  messageId: string | null;
  verdict: string;
  trace: string[];
  threadsTo: string | null;
  threading: 'new' | 'linked' | 'unlinked-reply';
  request: string;
  earlier: string[];
  attachments: string[];
  skipped: string[];
}

export async function checkMessages(files: Array<{ name: string; raw: Buffer }>, opts: CheckOptions): Promise<CheckRow[]> {
  const users = new Set(opts.users.map((u) => u.toLowerCase()));
  const parsed = files.map((f) => ({ name: f.name, mail: parseMail(f.raw) }));
  // Like the service: a message's own id and the ids it points to (a forward points at the original
  // conversation) belong to its thread; first (earliest) writer wins
  const ordered = [...parsed].sort((a, b) => (a.mail.date?.getTime() ?? 0) - (b.mail.date?.getTime() ?? 0));
  const byId = new Map<string, string>();
  for (const p of ordered) {
    const ids = [p.mail.messageId, ...p.mail.inReplyTo, ...p.mail.references].filter((x): x is string => Boolean(x));
    for (const id of ids) if (!byId.has(id.toLowerCase())) byId.set(id.toLowerCase(), p.name);
  }
  const rows: CheckRow[] = [];
  for (const { name, mail } of parsed) {
    const verdict = classify(
      mail,
      { mailbox: opts.mailbox, internalDomains: opts.internalDomains, tenantId: opts.tenantId },
      { findUser: (a) => (users.has(a.toLowerCase()) ? { userId: a.toLowerCase(), via: 'primary' } : null) },
    );
    const refs = [...mail.inReplyTo, ...mail.references.slice().reverse()].map((r) => r.toLowerCase());
    const hit = refs.find((r) => byId.has(r) && byId.get(r) !== name);
    const isReply = refs.length > 0 || /^\s*(re|aw|sv)\s*:/i.test(mail.subject);
    const split = splitEmailBody(mail.text, { subject: mail.subject });
    const att = await prepareAttachments(mail);
    rows.push({
      file: name,
      from: mail.from?.address ?? '(none)',
      subject: mail.subject,
      messageId: mail.messageId,
      verdict: describe(verdict, mail, opts.mailbox),
      trace: verdict.trace,
      threadsTo: hit ? byId.get(hit)! : null,
      threading: hit ? 'linked' : isReply ? 'unlinked-reply' : 'new',
      request: split.request,
      earlier: [...split.earlier.map((e) => `${e.kind}: ${e.attribution.split('\n')[0]}`), ...quotedSenders(mail).map((s) => `quoted sender ${s}`)],
      attachments: att.files.map((f) => `${f.filename} (${f.contentType}, ${Math.round(f.data.length / 1024)} KB)`),
      skipped: att.skipped.map((s) => `${s.filename}: ${s.reason}`),
    });
  }
  return rows;
}

function describe(v: ReturnType<typeof classify>, mail: ParsedMail, mailbox: string): string {
  switch (v.kind) {
    case 'drop':
      return `dropped (${v.reason})`;
    case 'user':
      return `verified editor ${v.userId}`;
    case 'unknown':
      return v.authenticated ? 'authenticated outsider' : `unauthenticated${isAutomated(mail, { mailbox }) ? ' (automated)' : ''}`;
    case 'spoof':
      return `SPOOF? claims ${v.claimedAddress} but failed verification`;
  }
}

function arg(argv: string[], name: string, fallback = ''): string {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
}

async function main(argv: string[]): Promise<void> {
  const dir = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  if (!dir) {
    console.error('usage: email:check <folder of .eml> --tenant <guid> --domains a.org,b.org --users x@a.org,y@a.org [--mailbox halley@a.org] [--json report.json]');
    process.exitCode = 2;
    return;
  }
  const domains = arg(argv, 'domains').split(',').filter(Boolean);
  const opts: CheckOptions = {
    tenantId: arg(argv, 'tenant'),
    internalDomains: domains,
    mailbox: arg(argv, 'mailbox', `halley@${domains[0] ?? 'church.org'}`),
    users: arg(argv, 'users').split(',').filter(Boolean),
  };
  const names = (await fs.readdir(dir)).filter((n) => n.toLowerCase().endsWith('.eml')).sort();
  const files = await Promise.all(names.map(async (name) => ({ name, raw: await fs.readFile(path.join(dir, name)) })));
  const rows = await checkMessages(files, opts);
  for (const r of rows) {
    console.log(`\n== ${r.file}\n   from ${r.from} · ${r.subject}\n   verdict: ${r.verdict}`);
    for (const t of r.trace) console.log(`     · ${t}`);
    console.log(`   threading: ${r.threading}${r.threadsTo ? ` → ${r.threadsTo}` : ''}`);
    console.log(`   request: ${JSON.stringify(r.request.slice(0, 160))}`);
    for (const e of r.earlier) console.log(`   earlier: ${e}`);
    for (const a of r.attachments) console.log(`   attachment: ${a}`);
    for (const s of r.skipped) console.log(`   skipped: ${s}`);
  }
  const jsonOut = arg(argv, 'json');
  if (jsonOut) {
    // Headers that decide the verdict and threading are included so a report can be debugged
    // without the original messages (no bodies).
    const withHeaders = rows.map((r, i) => {
      const mail = parseMail(files[i]!.raw);
      const h = (n: string) => mail.headerAll(n);
      return { ...r, headers: { from: h('from'), sender: h('sender'), 'message-id': h('message-id'), 'in-reply-to': h('in-reply-to'), references: h('references'), 'authentication-results': h('authentication-results'), 'x-ms-exchange-organization-authas': h('x-ms-exchange-organization-authas'), 'x-ms-exchange-crosstenant-id': h('x-ms-exchange-crosstenant-id'), 'x-mailer': h('x-mailer') } };
    });
    await fs.writeFile(jsonOut, JSON.stringify({ generatedAt: new Date().toISOString(), options: opts, rows: withHeaders }, null, 2));
    console.log(`\nWrote ${jsonOut}`);
  }
  const unlinked = rows.filter((r) => r.threading === 'unlinked-reply');
  const verified = rows.filter((r) => r.verdict.startsWith('verified')).length;
  console.log(
    `\n${rows.length} ${rows.length === 1 ? 'message' : 'messages'} · ${verified} ${verified === 1 ? 'verified editor' : 'verified editors'} · ${unlinked.length} ${unlinked.length === 1 ? 'reply' : 'replies'} that did not link to a saved message`,
  );
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  await main(process.argv.slice(2));
}
