// @vitest-environment happy-dom
import type { AstroAuditReportDto } from '@halley/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OptimizeAstroPanel } from './OptimizeAstroPanel.js';

const report: AstroAuditReportDto = {
  id: 'r1',
  sha: 'abc1234def',
  shortSha: 'abc1234',
  baseBranch: 'main',
  score: 92,
  pillarScores: { inline_edit: 100, agent_context: 90, source_mapping: 100, guardrails: 80, speed_and_ci: 90 },
  metrics: {
    totalTextElements: 10,
    inlineEditableElements: 10,
    inlineEditablePct: 100,
    intentionalDynamicElements: 0,
    avoidableLockedElements: 0,
    astroPageCount: 4,
    oversizedImageBytes: 0,
  },
  findings: [],
  aiReviewedAt: null,
  aiSummary: null,
  aiCostUsd: 0,
  createdAt: '2026-12-20T10:00:00Z',
  previousReport: null,
};

const models = { defaultModelId: 'm', escalationModelId: 'm', aiCeilingUsd: 1 };
let latest: AstroAuditReportDto | null;
let calls: Array<{ path: string; method: string; body: unknown }>;

const original = globalThis.fetch;
beforeEach(() => {
  latest = null;
  calls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0]!;
    const method = init?.method ?? 'GET';
    calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = path === '/api/admin/optimize/scan' ? { report, ...models } : { report: latest, ...models };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = original;
});

const scans = () => calls.filter((c) => c.path === '/api/admin/optimize/scan');

describe('the Astro site audit', () => {
  it('has one Scan button before the first audit, and does not scan by itself', async () => {
    render(<OptimizeAstroPanel onOpenSession={() => {}} />);
    expect(await screen.findByText('No audit run yet.')).toBeTruthy();
    expect(screen.getByText('Scans your local Git mirror with no AI cost.')).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Scan Astro site']);
    expect(scans()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Scan Astro site' }));
    expect(await screen.findByRole('button', { name: 'Re-scan live branch' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scan Astro site' })).toBeNull();
    expect(scans()).toHaveLength(1);
  });

  it('offers Re-scan live branch once there is a report', async () => {
    latest = report;
    render(<OptimizeAstroPanel onOpenSession={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-scan live branch' }));
    expect(await screen.findByRole('button', { name: 'Re-scan live branch' })).toBeTruthy();
    expect(scans()).toHaveLength(1);
    expect(screen.queryByText('No audit run yet.')).toBeNull();
  });
});
