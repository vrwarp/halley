import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import {
  canDeleteSession,
  canPublishSession,
  canSteerSession,
  canViewSession,
  isContributorUser,
  isProposalLockedForUser,
} from '../src/db.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';

const tmpDirs: string[] = [];

function createMockDriver(): WorkspaceDriver {
  return {
    ensureRunning: async () => ({
      runnerUrl: 'http://127.0.0.1:49999',
      astroUrl: 'http://127.0.0.1:49998',
      astroBase: '/thecrossing.website',
      baseSha: 'abc1234',
    }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
  };
}

async function setupControlPlane() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-contrib-test-'));
  tmpDirs.push(tmp);
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: 'test-secret-contributor-suite',
    dbBackupIntervalMs: 0,
  };
  const cp = createControlPlane(cfg, createMockDriver());
  return { cp, tmp };
}

async function devLogin(
  app: ReturnType<typeof createControlPlane>['app'],
  email: string,
  name: string,
): Promise<{ cookie: string; user: { id: string; email: string; role?: string; isAdmin: boolean; isStaffEditor: boolean } }> {
  const res = await app.request('/api/auth/dev-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0]!;
  const body = (await res.json()) as {
    user: { id: string; email: string; role?: string; isAdmin: boolean; isStaffEditor: boolean };
  };
  return { cookie, user: body.user };
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Limited-Access Contributors (Propose Changes Only) — CUJs & Isolation', () => {
  it('CUJ-A1/A2/A3/A5: allowlist role precedence, admin promotion/demotion, and admin-downgrade protection', async () => {
    const { cp } = await setupControlPlane();
    try {
      const admin = await devLogin(cp.app, 'admin@church.org', 'Pastor Mark');
      expect(admin.user.isAdmin).toBe(true);
      expect(admin.user.role).toBe('editor');

      // Add domain as contributor, specific email on same domain as editor (CUJ-A1, CUJ-A3)
      const r1 = await cp.app.request('/api/admin/allowlist', {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'domain', value: 'volunteers.org', role: 'contributor' }),
      });
      expect(r1.status).toBe(201);
      expect(((await r1.json()) as { entry: { role: string } }).entry.role).toBe('contributor');

      const r2 = await cp.app.request('/api/admin/allowlist', {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'email', value: 'lead@volunteers.org', role: 'editor' }),
      });
      expect(r2.status).toBe(201);

      // First logins resolve precedence: exact email > domain
      const volunteer = await devLogin(cp.app, 'alice@volunteers.org', 'Alice Volunteer');
      expect(volunteer.user.role).toBe('contributor');
      const lead = await devLogin(cp.app, 'lead@volunteers.org', 'Lead Editor');
      expect(lead.user.role).toBe('editor');

      // Admin cannot downgrade an admin to contributor (CUJ-A5)
      const badDemote = await cp.app.request(`/api/admin/users/${admin.user.id}/role`, {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'contributor' }),
      });
      expect(badDemote.status).toBe(400);

      // Promote volunteer -> editor, then demote back -> contributor (CUJ-A2)
      const promote = await cp.app.request(`/api/admin/users/${volunteer.user.id}/role`, {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'editor' }),
      });
      expect(promote.status).toBe(200);
      expect(cp.db.getUserById(volunteer.user.id)?.role).toBe('editor');

      const demote = await cp.app.request(`/api/admin/users/${volunteer.user.id}/role`, {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'contributor' }),
      });
      expect(demote.status).toBe(200);
      expect(cp.db.getUserById(volunteer.user.id)?.role).toBe('contributor');
    } finally {
      cp.db.close();
    }
  });

  it('CUJ-C4/C5/C6/R3/R4/F1/F5/F7/F11: full proposal lifecycle, locked-while-submitted 409, decoupled publish/delete', async () => {
    const { cp } = await setupControlPlane();
    try {
      const admin = await devLogin(cp.app, 'admin@church.org', 'Pastor Mark');
      await cp.app.request('/api/admin/allowlist', {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'email', value: 'alice@gmail.com', role: 'contributor' }),
      });
      const alice = await devLogin(cp.app, 'alice@gmail.com', 'Alice Volunteer');
      const editor = await devLogin(cp.app, 'hannah@church.org', 'Hannah Lin');
      expect(alice.user.role).toBe('contributor');
      expect(editor.user.role).toBe('editor');
      expect(editor.user.isStaffEditor).toBe(false);

      // Create Alice's proposal draft
      const s = cp.db.createSession({
        id: 'prop-1',
        title: 'Update Youth Camp dates',
        slug: 'update-youth-camp-dates',
        kind: 'edit',
        ownerUserId: alice.user.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/youth-camp-prop1',
        volumeName: 'vol-prop-1',
        workspaceTokenHash: 'tok-prop-1',
      });

      // CUJ-F1: Cannot submit with 0 changed files
      const emptySubmit = await cp.app.request(`/api/sessions/${s.id}/proposal/submit`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Ready!' }),
      });
      expect(emptySubmit.status).toBe(400);

      // Mark 2 changed files
      cp.db.updateSession(s.id, {
        status: 'running',
        changed_files_count: 2,
        changed_files_json: JSON.stringify(['src/pages/youth.astro', 'src/pages/index.astro']),
      });

      // CUJ-S6: Contributor CANNOT publish own draft (403)
      const contribPublish = await cp.app.request(`/api/sessions/${s.id}/publish`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Try publish' }),
      });
      expect(contribPublish.status).toBe(403);

      // CUJ-T14: Brand-new unsubmitted draft rejects review comments with 409
      const unsubmittedComment = await cp.app.request(`/api/sessions/${s.id}/proposal/comments`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Too early!' }),
      });
      expect(unsubmittedComment.status).toBe(409);

      // CUJ-C4: Contributor submits proposal for review
      const submitRes = await cp.app.request(`/api/sessions/${s.id}/proposal/submit`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Youth Summer Camp 2026', note: 'Updated dates per Pastor Mark.' }),
      });
      expect(submitRes.status).toBe(200);
      const submittedDto = ((await submitRes.json()) as { session: Record<string, unknown> }).session;
      expect(submittedDto.proposalStatus).toBe('submitted');
      expect(submittedDto.lockedForReview).toBe(true);
      expect(submittedDto.canEdit).toBe(false);
      expect(submittedDto.canWithdrawProposal).toBe(true);

      // CUJ-C5: While submitted, Contributor edits are locked (409)
      const lockedRename = await cp.app.request(`/api/sessions/${s.id}`, {
        method: 'PATCH',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Sneaky rename' }),
      });
      expect(lockedRename.status).toBe(409);

      const lockedPrompt = await cp.app.request(`/api/sessions/${s.id}/prompt`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Sneaky edit' }),
      });
      expect(lockedPrompt.status).toBe(409);

      const lockedVerify = await cp.app.request(`/api/sessions/${s.id}/verify`, {
        method: 'POST',
        headers: { Cookie: alice.cookie },
      });
      expect(lockedVerify.status).toBe(409);

      // CUJ-S6: Contributor CANNOT request changes on own proposal (403)
      const selfReview = await cp.app.request(`/api/sessions/${s.id}/proposal/request-changes`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedback: 'Self feedback' }),
      });
      expect(selfReview.status).toBe(403);

      // CUJ-F11: Regular Editor CANNOT delete Contributor's submitted proposal (403)
      const editorDelete = await cp.app.request(`/api/sessions/${s.id}`, {
        method: 'DELETE',
        headers: { Cookie: editor.cookie },
      });
      expect(editorDelete.status).toBe(403);

      // CUJ-R3/R5: Regular Editor CAN publish AND Browse & edit a submitted Contributor proposal
      const freshSubmitted = cp.db.getSession(s.id)!;
      const editorDto = cp.db.toSessionDto(freshSubmitted, cp.db.getUserById(editor.user.id)!);
      expect(editorDto.canReviewProposal).toBe(true);
      expect(editorDto.canPublish).toBe(true);
      expect(editorDto.canEdit).toBe(true);
      expect(editorDto.canDelete).toBe(false);

      // CUJ-R4: Regular Editor requests changes -> unlocks Contributor AND reverts Editor to read-only
      const reqChanges = await cp.app.request(`/api/sessions/${s.id}/proposal/request-changes`, {
        method: 'POST',
        headers: { Cookie: editor.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedback: 'Please update Saturday drop-off to 10am.' }),
      });
      expect(reqChanges.status).toBe(200);
      const afterReq = cp.db.toSessionDto(cp.db.getSession(s.id)!, cp.db.getUserById(alice.user.id)!);
      expect(afterReq.proposalStatus).toBe('changes_requested');
      expect(afterReq.proposalFeedback).toBe('Please update Saturday drop-off to 10am.');
      expect(afterReq.proposalReviewedByName).toBe('Hannah Lin');
      expect(afterReq.lockedForReview).toBe(false);
      expect(afterReq.canEdit).toBe(true);
      const editorAfterReq = cp.db.toSessionDto(cp.db.getSession(s.id)!, cp.db.getUserById(editor.user.id)!);
      expect(editorAfterReq.canEdit).toBe(false);
      expect(editorAfterReq.canReviewProposal).toBe(false);

      // Proposal review thread: submit note + request-changes feedback auto-logged; Contributor can reply directly without resubmitting
      const replyRes = await cp.app.request(`/api/sessions/${s.id}/proposal/comments`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Quick question — should we keep Sunday pick-up at 2pm?' }),
      });
      expect(replyRes.status).toBe(201);

      const editorReply = await cp.app.request(`/api/sessions/${s.id}/proposal/comments`, {
        method: 'POST',
        headers: { Cookie: editor.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Yes, Sunday at 2pm is perfect!' }),
      });
      expect(editorReply.status).toBe(201);

      const threadRes = await cp.app.request(`/api/sessions/${s.id}/proposal/comments`, {
        headers: { Cookie: alice.cookie },
      });
      expect(threadRes.status).toBe(200);
      const threadData = (await threadRes.json()) as {
        comments: Array<{ kind: string; body: string; authorRole: string }>;
      };
      expect(threadData.comments.map((c) => c.kind)).toEqual([
        'submitted',
        'changes_requested',
        'comment',
        'comment',
      ]);
      expect(threadData.comments[2]?.authorRole).toBe('contributor');
      expect(threadData.comments[3]?.authorRole).toBe('editor');

      // Batch summary fields on GET /api/sessions (zero N+1, privacy-safe)
      const listRes = await cp.app.request('/api/sessions', { headers: { Cookie: editor.cookie } });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        sessions: Array<{
          id: string;
          proposalCommentCount?: number;
          proposalLastComment?: { authorName: string; authorRole: string; body: string } | null;
        }>;
      };
      const listedProp = listBody.sessions.find((x) => x.id === s.id);
      expect(listedProp?.proposalCommentCount).toBe(4);
      expect(listedProp?.proposalLastComment?.authorRole).toBe('editor');
      expect(listedProp?.proposalLastComment?.body).toBe('Yes, Sunday at 2pm is perfect!');

      // Another contributor cannot read or post on Alice's proposal thread (404 zero existence oracle)
      await cp.app.request('/api/admin/allowlist', {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'email', value: 'charlie@gmail.com', role: 'contributor' }),
      });
      const charlie = await devLogin(cp.app, 'charlie@gmail.com', 'Charlie');
      expect(
        (await cp.app.request(`/api/sessions/${s.id}/proposal/comments`, { headers: { Cookie: charlie.cookie } }))
          .status,
      ).toBe(404);
      expect(
        (
          await cp.app.request(`/api/sessions/${s.id}/proposal/comments`, {
            method: 'POST',
            headers: { Cookie: charlie.cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ body: 'Snooping!' }),
          })
        ).status,
      ).toBe(404);

      // CUJ-C6: Contributor can rename/edit again and resubmit
      const unlockedRename = await cp.app.request(`/api/sessions/${s.id}`, {
        method: 'PATCH',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Youth Summer Camp 2026 (Updated)' }),
      });
      expect(unlockedRename.status).toBe(200);

      const resubmit = await cp.app.request(`/api/sessions/${s.id}/proposal/submit`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Updated Saturday to 10am!' }),
      });
      expect(resubmit.status).toBe(200);

      // Contributor can still reply on the thread even while edits are locked for review
      const replyWhileLocked = await cp.app.request(`/api/sessions/${s.id}/proposal/comments`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Let me know if anything else looks off!' }),
      });
      expect(replyWhileLocked.status).toBe(201);

      // CUJ-C5 & CUJ-F5: Contributor withdraws -> Regular Editor trying to publish gets 409
      const withdraw = await cp.app.request(`/api/sessions/${s.id}/proposal/withdraw`, {
        method: 'POST',
        headers: { Cookie: alice.cookie },
      });
      expect(withdraw.status).toBe(200);
      expect(cp.db.getSession(s.id)?.proposal_status).toBe('none');

      const racePublish = await cp.app.request(`/api/sessions/${s.id}/publish`, {
        method: 'POST',
        headers: { Cookie: editor.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Race publish' }),
      });
      expect(racePublish.status).toBe(409);

      // CUJ-F7: Promoting Alice to Editor while submitted unlocks editing & enables direct publish
      await cp.app.request(`/api/sessions/${s.id}/proposal/submit`, {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Submitted again' }),
      });
      await cp.app.request(`/api/admin/users/${alice.user.id}/role`, {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'editor' }),
      });
      const promotedUser = cp.db.getUserById(alice.user.id)!;
      expect(isContributorUser(promotedUser)).toBe(false);
      expect(isProposalLockedForUser(cp.db.getSession(s.id)!, promotedUser)).toBe(false);
      expect(canSteerSession(cp.db.getSession(s.id)!, promotedUser)).toBe(true);
      expect(canPublishSession(cp.db.getSession(s.id)!, promotedUser)).toBe(true);

      // Demote back to contributor and verify Alice CAN delete her own draft (CUJ-F11)
      await cp.app.request(`/api/admin/users/${alice.user.id}/role`, {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'contributor' }),
      });
      expect(canDeleteSession(cp.db.getSession(s.id)!, cp.db.getUserById(alice.user.id)!)).toBe(true);
      const delOwn = await cp.app.request(`/api/sessions/${s.id}`, {
        method: 'DELETE',
        headers: { Cookie: alice.cookie },
      });
      expect(delOwn.status).toBe(200);
    } finally {
      cp.db.close();
    }
  });

  it('CUJ-S1..S9: strict isolation, zero existence oracle (404), co-editor/search/history/earlier-edit/priorThread/revert/unauth checks', async () => {
    const { cp } = await setupControlPlane();
    try {
      const admin = await devLogin(cp.app, 'admin@church.org', 'Pastor Mark');
      await cp.app.request('/api/admin/allowlist', {
        method: 'POST',
        headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'email', value: 'alice@gmail.com', role: 'contributor' }),
      });
      const alice = await devLogin(cp.app, 'alice@gmail.com', 'Alice Volunteer');
      const bob = await devLogin(cp.app, 'bob@church.org', 'Bob Editor');

      // Bob's unpublished draft (touching same file as Alice)
      const bobDraft = cp.db.createSession({
        id: 'bob-draft',
        title: 'SecretEasterLaunch2026 Draft',
        slug: 'secret-easter',
        kind: 'edit',
        ownerUserId: bob.user.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/bob-draft',
        volumeName: 'vol-bob-draft',
        workspaceTokenHash: 'tok-bob-draft',
      });
      cp.db.updateSession(bobDraft.id, {
        status: 'running',
        changed_files_count: 1,
        changed_files_json: JSON.stringify(['src/pages/about.astro']),
      });

      // Bob's merged (not-yet-published) session
      const bobMerged = cp.db.createSession({
        id: 'bob-merged',
        title: 'PendingDeploySecret2026',
        slug: 'pending-deploy',
        kind: 'edit',
        ownerUserId: bob.user.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/bob-merged',
        volumeName: 'vol-bob-merged',
        workspaceTokenHash: 'tok-bob-merged',
      });
      cp.db.setSessionStatus(bobMerged.id, 'merged', {
        merged_sha: 'deadbeef1234',
        merged_at: new Date().toISOString(),
      });

      // Bob's published session (SHOULD be visible to Alice!)
      const bobPublished = cp.db.createSession({
        id: 'bob-published',
        title: 'Public Live Update',
        slug: 'public-live',
        kind: 'edit',
        ownerUserId: bob.user.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/bob-pub',
        volumeName: 'vol-bob-pub',
        workspaceTokenHash: 'tok-bob-pub',
      });
      cp.db.setSessionStatus(bobPublished.id, 'published', {
        publish_state: 'published',
        merged_sha: 'cafebabe1234',
        merged_at: new Date().toISOString(),
        published_by_user_id: admin.user.id,
      });

      // Alice's own draft (touching same file src/pages/about.astro, with parent = bobDraft simulating pre-demotion branch)
      const aliceDraft = cp.db.createSession({
        id: 'alice-draft',
        title: 'Alice About Update',
        slug: 'alice-about',
        kind: 'continuation',
        parentSessionId: bobDraft.id,
        ownerUserId: alice.user.id,
        repo: 'owner/site',
        baseBranch: 'main',
        workingBranch: 'halley/alice-draft',
        volumeName: 'vol-alice-draft',
        workspaceTokenHash: 'tok-alice-draft',
      });
      cp.db.updateSession(aliceDraft.id, {
        status: 'running',
        changed_files_count: 1,
        changed_files_json: JSON.stringify(['src/pages/about.astro']),
      });
      cp.db.upsertSessionArchive({
        sessionId: bobDraft.id,
        transcriptJson: JSON.stringify({ entries: [{ text: 'TopSecretBobTranscript' }] }),
        handoffSummary: null,
        diffSummary: '',
        mergedSha: null,
        prUrl: null,
      });

      // CUJ-S1: GET /api/sessions returns ONLY Alice's draft + bobPublished (NOT bobDraft or bobMerged)
      const listRes = await cp.app.request('/api/sessions', { headers: { Cookie: alice.cookie } });
      expect(listRes.status).toBe(200);
      const listedIds = ((await listRes.json()) as { sessions: Array<{ id: string }> }).sessions.map((x) => x.id);
      expect(listedIds).toContain(aliceDraft.id);
      expect(listedIds).toContain(bobPublished.id);
      expect(listedIds).not.toContain(bobDraft.id);
      expect(listedIds).not.toContain(bobMerged.id);

      // CUJ-S2: GET /api/sessions/search never leaks Bob's unpublished or merged drafts
      const searchRes = await cp.app.request('/api/sessions/search?q=SecretEasterLaunch2026', {
        headers: { Cookie: alice.cookie },
      });
      expect(((await searchRes.json()) as { results: unknown[] }).results).toHaveLength(0);

      const searchMerged = await cp.app.request('/api/sessions/search?q=PendingDeploySecret2026', {
        headers: { Cookie: alice.cookie },
      });
      expect(((await searchMerged.json()) as { results: unknown[] }).results).toHaveLength(0);

      // CUJ-S3: Exhaustive 404 probes on Bob's unpublished & merged drafts (Zero Existence Oracle!)
      const probeGets = [
        `/api/sessions/${bobDraft.id}`,
        `/api/sessions/${bobDraft.id}/transcript`,
        `/api/sessions/${bobDraft.id}/archive`,
        `/api/sessions/${bobDraft.id}/upstream-status`,
        `/api/sessions/${bobDraft.id}/request-history`,
        `/api/sessions/${bobDraft.id}/publish-snapshot`,
        `/api/sessions/${bobDraft.id}/publish-snapshot/files/manifest.json`,
        `/api/sessions/${bobMerged.id}`,
        `/api/sessions/${bobMerged.id}/earlier-edit`,
        `/api/sessions/${bobMerged.id}/publish-snapshot/files/manifest.json`,
      ];
      for (const p of probeGets) {
        const res = await cp.app.request(p, { headers: { Cookie: alice.cookie } });
        expect(res.status, `GET ${p} must return 404`).toBe(404);
      }
      const dupProbe = await cp.app.request(`/api/sessions/${bobDraft.id}/duplicate`, {
        method: 'POST',
        headers: { Cookie: alice.cookie },
      });
      expect(dupProbe.status).toBe(404);

      const revertProbe = await cp.app.request('/api/sessions/revert', {
        method: 'POST',
        headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: bobMerged.id, reason: 'Probe' }),
      });
      expect(revertProbe.status).toBe(404);

      // CUJ-S5: Co-editor overlap MUST NOT leak Bob's draft to Alice!
      const upAlice = await cp.app.request(`/api/sessions/${aliceDraft.id}/upstream-status`, {
        headers: { Cookie: alice.cookie },
      });
      expect(upAlice.status).toBe(200);
      expect(((await upAlice.json()) as { coEditors: unknown[] }).coEditors).toEqual([]);

      // Meanwhile Bob (an Editor) DOES see Alice's overlapping file
      const upBob = await cp.app.request(`/api/sessions/${bobDraft.id}/upstream-status`, {
        headers: { Cookie: bob.cookie },
      });
      expect(upBob.status).toBe(200);
      expect(((await upBob.json()) as { coEditors: Array<{ sessionId: string }> }).coEditors).toHaveLength(1);

      // CUJ-S7: /api/history excludes Bob's merged (not-yet-published) session, includes bobPublished with publishedByName
      const histRes = await cp.app.request('/api/history', { headers: { Cookie: alice.cookie } });
      expect(histRes.status).toBe(200);
      const histEntries = ((await histRes.json()) as { entries: Array<{ sessionId?: string; publishedByName?: string | null }> }).entries;
      expect(histEntries.some((e) => e.sessionId === bobMerged.id)).toBe(false);
      const pubEntry = histEntries.find((e) => e.sessionId === bobPublished.id);
      expect(pubEntry).toBeTruthy();
      expect(pubEntry?.publishedByName).toBe('Pastor Mark');

      // CUJ-S8: Transcript priorThread omits invisible parentSession!
      const trRes = await cp.app.request(`/api/sessions/${aliceDraft.id}/transcript`, {
        headers: { Cookie: alice.cookie },
      });
      const trBody = (await trRes.json()) as { priorThread?: unknown };
      expect(trBody.priorThread).toBeNull();

      // CUJ-S9: Unauthenticated requests to new endpoints return 401
      for (const [method, url] of [
        ['POST', `/api/sessions/${aliceDraft.id}/proposal/submit`],
        ['POST', `/api/sessions/${aliceDraft.id}/proposal/withdraw`],
        ['POST', `/api/sessions/${aliceDraft.id}/proposal/request-changes`],
        ['POST', `/api/admin/users/${alice.user.id}/role`],
      ] as const) {
        const res = await cp.app.request(url, { method });
        expect(res.status, `Unauth ${method} ${url} must return 401`).toBe(401);
      }

      // CUJ-F10: Staff takeover keeps original contributor able to view their own session (still can't publish)
      const takeoverRes = await cp.app.request(`/api/sessions/${aliceDraft.id}/takeover`, {
        method: 'POST',
        headers: { Cookie: admin.cookie },
      });
      expect(takeoverRes.status).toBe(200);
      const afterTakeover = cp.db.getSession(aliceDraft.id)!;
      const aliceFresh = cp.db.getUserById(alice.user.id)!;
      expect(canViewSession(afterTakeover, aliceFresh)).toBe(true);
      expect(canPublishSession(afterTakeover, aliceFresh)).toBe(false);
    } finally {
      cp.db.close();
    }
  });
});
