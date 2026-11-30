/**
 * Runs Halley's setup-report checks on a halley-mail-setup-*.json file from the command line.
 *
 *   pnpm --filter @halley/control-plane exec tsx src/email/setup-report-cli.ts <report.json> \
 *     [--tenant <id>] [--client <id>] [--mailbox <addr>] [--canary <addr>] [--thumbprint <hex>]
 *
 * Values not given are taken from the report itself (what a correctly configured Halley would
 * hold), so with no options this checks that the report is well-formed and describes a healthy
 * setup. Exits 1 when any check fails. CI uses it on the report the Pester suite produces.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { analyzeSetupReport, parseSetupReport } from './setup-report.js';

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main(argv: string[]): Promise<number> {
  const file = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  if (!file) {
    console.error('usage: setup-report-cli <report.json> [--tenant id] [--client id] [--mailbox addr] [--canary addr] [--thumbprint hex]');
    return 2;
  }
  const report = parseSetupReport(JSON.parse((await fs.readFile(file, 'utf8')).replace(/^﻿/, '')));
  const thumbprint = arg(argv, 'thumbprint') ?? report.certificate?.thumbprint ?? report.appCertificates?.[0]?.thumbprint ?? '';
  const checks = analyzeSetupReport(report, {
    settings: {
      tenantId: arg(argv, 'tenant') ?? report.tenantId ?? '',
      clientId: arg(argv, 'client') ?? report.appId ?? '',
      mailbox: arg(argv, 'mailbox') ?? report.mailbox ?? '',
      canaryMailbox: arg(argv, 'canary') ?? report.canaryMailbox ?? '',
    },
    cert: { active: thumbprint ? { thumbprint } : null, pending: null },
    now: Date.now(),
  });
  for (const c of checks) console.log(`${c.level.toUpperCase().padEnd(4)} ${c.label}: ${c.detail}`);
  const required = ['Script run', 'Tenant ID', 'App (client) ID', 'Mailbox', 'Canary mailbox', 'Certificate (active)', 'Entra permissions'];
  const missing = required.filter((label) => !checks.some((c) => c.label === label));
  if (missing.length) console.error(`Missing checks (report fields not found): ${missing.join(', ')}`);
  return checks.some((c) => c.level === 'fail') || missing.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  process.exitCode = await main(process.argv.slice(2));
}
