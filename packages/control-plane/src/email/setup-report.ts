/**
 * The JSON report setup-mail.ps1 writes next to itself, and the cross-check Halley runs when an
 * admin uploads it: does what the tenant has match what Halley is configured to use?
 */

export interface SetupReportStep {
  step: string;
  status: 'OK' | 'CHANGED' | 'WARN' | 'FAIL';
  detail: string;
  at?: string;
  error?: { message?: string; type?: string; category?: string; stack?: string; response?: string } | null;
}

export interface SetupReport {
  format: 'halley-mail-setup';
  version: number;
  scriptVersion?: string;
  startedAt?: string;
  finishedAt?: string;
  outcome?: 'ok' | 'warnings' | 'failed' | 'aborted';
  environment?: Record<string, unknown>;
  tenantId?: string | null;
  signedInAs?: string | null;
  mailbox?: string | null;
  mailboxObjectId?: string | null;
  canaryMailbox?: string | null;
  appName?: string | null;
  appId?: string | null;
  certificate?: { path?: string; thumbprint?: string; notAfter?: string } | null;
  appCertificates?: Array<{ thumbprint?: string | null; keyId?: string; displayName?: string; endDateTime?: string }>;
  managementScope?: { name?: string; filter?: string } | null;
  roleAssignments?: Array<Record<string, unknown>>;
  entraMailPermissions?: string[];
  scopeTests?: { own?: boolean | null; canary?: boolean | null; canaryContradicted?: boolean | null };
  rejectDirectSend?: boolean | null;
  steps?: SetupReportStep[];
  error?: SetupReportStep['error'];
}

export interface SetupCheck {
  level: 'ok' | 'warn' | 'fail';
  label: string;
  detail: string;
}

export function parseSetupReport(input: unknown): SetupReport {
  const r = input as Partial<SetupReport> | null;
  if (!r || typeof r !== 'object' || r.format !== 'halley-mail-setup') {
    throw new Error('This is not a setup-mail.ps1 report (expected a halley-mail-setup-*.json file).');
  }
  if (typeof r.version !== 'number' || r.version > 1) throw new Error(`Unsupported report version ${String(r.version)}; update Halley.`);
  return r as SetupReport;
}

const lc = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

export function analyzeSetupReport(
  r: SetupReport,
  ctx: {
    settings: { tenantId: string; clientId: string; mailbox: string; canaryMailbox: string };
    cert: { active: { thumbprint: string } | null; pending: { thumbprint: string } | null };
    now: number;
  },
): SetupCheck[] {
  const out: SetupCheck[] = [];
  const add = (level: SetupCheck['level'], label: string, detail: string) => out.push({ level, label, detail });

  const failed = (r.steps ?? []).filter((s) => s.status === 'FAIL');
  if (r.outcome === 'aborted' || r.error) {
    add('fail', 'Script run', `The script stopped early${r.error?.message ? `: ${r.error.message}` : ''}. Steps after that did not run.`);
  } else if (failed.length) {
    add('fail', 'Script run', `Failed steps: ${failed.map((f) => `${f.step} (${f.detail})`).join('; ')}`);
  } else {
    const count = (r.steps ?? []).length;
    add('ok', 'Script run', `${count} ${count === 1 ? 'step' : 'steps'}, none failed`);
  }
  const finished = Date.parse(r.finishedAt ?? r.startedAt ?? '');
  if (Number.isFinite(finished) && ctx.now - finished > 30 * 86_400_000) {
    add('warn', 'Report age', `This report is from ${new Date(finished).toISOString().slice(0, 10)}. Rerun the script for a current picture.`);
  }

  const match = (label: string, tenantValue: string | null | undefined, halleyValue: string, fix: string) => {
    if (!tenantValue) return;
    if (!halleyValue) add('warn', label, `Halley has none set; the script found ${tenantValue}. ${fix}`);
    else if (lc(tenantValue) !== lc(halleyValue)) add('fail', label, `Halley uses ${halleyValue} but the script set up ${tenantValue}. ${fix}`);
    else add('ok', label, `Matches (${halleyValue})`);
  };
  match('Tenant ID', r.tenantId, ctx.settings.tenantId, 'Copy the tenant ID from the script output into Admin → Email requests → Connection → Change setup.');
  match('App (client) ID', r.appId, ctx.settings.clientId, 'Copy the app ID from the script output into Admin → Email requests → Connection → Change setup.');
  match('Mailbox', r.mailbox, ctx.settings.mailbox, 'Use the same mailbox address in the script and in Halley.');
  match('Canary mailbox', r.canaryMailbox, ctx.settings.canaryMailbox, 'Use the same canary mailbox in the script and in Halley.');

  const uploaded = new Set((r.appCertificates ?? []).map((c) => (c.thumbprint ?? '').toUpperCase()).filter(Boolean));
  if (r.certificate?.thumbprint) uploaded.add(r.certificate.thumbprint.toUpperCase());
  const halleyCerts = [ctx.cert.active && { which: 'active', t: ctx.cert.active.thumbprint }, ctx.cert.pending && { which: 'pending', t: ctx.cert.pending.thumbprint }].filter(Boolean) as Array<{ which: string; t: string }>;
  if (!halleyCerts.length) {
    add('warn', 'Certificate', 'Halley has no certificate yet. Download halley-mail.cer in the email setup, then rerun the script with it.');
  } else if (!uploaded.size) {
    add('fail', 'Certificate', 'The app has no certificates. Download the .cer from Halley and rerun the script with -CertificatePath.');
  } else {
    for (const c of halleyCerts) {
      if (uploaded.has(c.t.toUpperCase())) add('ok', `Certificate (${c.which})`, `Thumbprint ${c.t} is on the app`);
      else add(c.which === 'active' ? 'fail' : 'warn', `Certificate (${c.which})`, `Halley's ${c.which} certificate (thumbprint ${c.t}) is not on the app. On the app: ${[...uploaded].join(', ')}. Download the .cer from Halley and rerun the script.`);
    }
  }
  for (const c of r.appCertificates ?? []) {
    const end = Date.parse(c.endDateTime ?? '');
    if (Number.isFinite(end) && end < ctx.now) add('warn', 'Expired certificate on the app', `${c.displayName ?? c.thumbprint ?? c.keyId} expired ${new Date(end).toISOString().slice(0, 10)}; it can be removed.`);
  }

  if (r.entraMailPermissions?.length) add('fail', 'Entra permissions', `Tenant-wide permissions found: ${r.entraMailPermissions.join(', ')}. Remove them; they expose every mailbox.`);
  else if (r.entraMailPermissions) add('ok', 'Entra permissions', 'No tenant-wide Mail permissions');
  if (r.scopeTests?.own === false) add('warn', 'Scope: Halley mailbox', 'Not yet allowed when the script ran. Changes can take up to 2 hours; rerun the script later.');
  if (r.scopeTests?.canary === true && r.scopeTests.canaryContradicted) add('warn', 'Scope: canary mailbox', "Exchange's scope test contradicted the scope filter. Run Test connection: read and send on the canary must be denied (403) before you turn email on.");
  else if (r.scopeTests?.canary === true) add('fail', 'Scope: canary mailbox', 'Halley could reach the canary mailbox. Do not turn email on until this is fixed.');
  if (r.managementScope?.filter && r.mailboxObjectId && !r.managementScope.filter.includes(r.mailboxObjectId)) {
    add('fail', 'Management scope', `The scope filter (${r.managementScope.filter}) does not target the mailbox's object ID ${r.mailboxObjectId}.`);
  }
  if (r.rejectDirectSend === false) add('warn', 'RejectDirectSend', 'Off: anyone can deliver unauthenticated mail claiming your domain. Halley still checks, but turning it on is recommended.');
  return out;
}
