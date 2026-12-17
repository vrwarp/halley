import type { AllowlistEntryDto, EditorSessionDto, UserDto } from '@halley/shared';
import { ArrowLeft, Download, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { AdminModelsPanel } from '../components/AdminModelsPanel.js';
import { AdminSessionsPanel } from '../components/AdminSessionsPanel.js';
import { EmailAdminPanel } from '../components/EmailAdminPanel.js';
import { OptimizeAstroPanel } from '../components/OptimizeAstroPanel.js';
import { AdminHelpPanel } from '../help/pages/HelpPages.js';
import { getAppHistory } from '../lib/app-history.js';
import { helpAdminUrl } from '../lib/app-route.js';

interface Props {
  onBack: () => void;
  onOpenSession: (id: string) => void;
  focusOptimize?: boolean;
}

export function AdminPage({ onBack, onOpenSession, focusOptimize }: Props) {
  const [allowlist, setAllowlist] = useState<AllowlistEntryDto[]>([]);
  const [capInput, setCapInput] = useState('10');
  const [todaySpend, setTodaySpend] = useState<
    Array<{
      userId: string;
      email: string;
      name: string;
      isAdmin: number;
      costUsd: number;
      inputTokens: number;
      outputTokens: number;
      extraGrantedUsd: number;
    }>
  >([]);
  const [spendByPurpose, setSpendByPurpose] = useState<
    Array<{ purpose: string; requestCount: number; costUsd: number }>
  >([]);
  const [sessions, setSessions] = useState<EditorSessionDto[]>([]);
  const [users, setUsers] = useState<UserDto[]>([]);
  const [kind, setKind] = useState<'email' | 'domain'>('email');
  const [val, setVal] = useState('');
  const [allowlistRole, setAllowlistRole] = useState<'editor' | 'contributor'>('editor');
  const [roleBusyId, setRoleBusyId] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);

  const load = async () => {
    const data = await api.adminOverview();
    setAllowlist(data.allowlist);
    setCapInput(String(data.dailyCapUsd));
    setTodaySpend(data.todaySpend);
    setSpendByPurpose(data.spendByPurpose ?? []);
    setSessions(data.sessions);
    setUsers(data.users);
  };

  useEffect(() => {
    void load();
  }, []);

  const handleChangeAccessLevel = async (u: UserDto, next: 'contributor' | 'editor' | 'staff_editor') => {
    setRoleBusyId(u.id);
    setRoleError(null);
    try {
      if (next === 'contributor') {
        await api.setUserRole(u.id, 'contributor');
      } else if (next === 'editor') {
        await api.setUserRole(u.id, 'editor');
        if (u.isStaffEditor) await api.setStaffEditor(u.id, false);
      } else {
        await api.setUserRole(u.id, 'editor');
        await api.setStaffEditor(u.id, true);
      }
      await load();
    } catch (err) {
      setRoleError(err instanceof Error ? err.message : 'Could not update access level');
    } finally {
      setRoleBusyId(null);
    }
  };

  const userInitials = (name: string) => {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase() || 'ED';
  };

  return (
    <div className="min-h-screen bg-[#FAF9F7]">
      <header className="border-b border-[#E7E5E4] bg-white">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-6">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h1 className="text-sm font-semibold text-stone-900">
            Admin, Readiness &amp; Access Control
          </h1>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8 space-y-8">
        <OptimizeAstroPanel
          onOpenSession={onOpenSession}
          onSpendChanged={() => void load()}
          autoFocus={focusOptimize}
        />

        <AdminModelsPanel />

        {/* Halley Help: everyone's cases, and Help's own settings */}
        <AdminHelpPanel onOpenCases={() => getAppHistory().navigate(helpAdminUrl(), { fromRoot: true })} />

        {/* Allowlist */}
        <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6">
          <h2 className="text-base font-semibold text-stone-900">Allowed People &amp; Domains</h2>
          <p className="mt-1 text-xs text-stone-600">
            Anyone signing in with Google must match an allowed email or domain. Choose whether new sign-ins can publish or only propose changes.
          </p>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!val.trim()) return;
              await api.addAllowlist(kind, val.trim(), allowlistRole);
              setVal('');
              await load();
            }}
            className="mt-4 flex flex-wrap gap-2"
          >
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as 'email' | 'domain')}
              aria-label="Allowlist entry type"
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-800"
            >
              <option value="email">Email</option>
              <option value="domain">Google Domain</option>
            </select>
            <input
              type="text"
              value={val}
              onChange={(e) => setVal(e.target.value)}
              placeholder={kind === 'email' ? 'editor@thecrossing.website' : 'thecrossing.website'}
              className="flex-1 min-w-[200px] rounded-xl border border-stone-300 bg-[#FAF9F7] px-3.5 py-2 text-sm outline-none focus:border-amber-600 focus:bg-white"
            />
            <select
              value={allowlistRole}
              onChange={(e) => setAllowlistRole(e.target.value as 'editor' | 'contributor')}
              aria-label="Default access level"
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800"
            >
              <option value="editor">Editor · Can publish</option>
              <option value="contributor">Contributor · Propose only</option>
            </select>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800"
            >
              <Plus className="h-4 w-4" /> Add
            </button>
          </form>

          <div className="mt-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {allowlist.map((entry) => (
              <div key={entry.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-medium uppercase text-stone-600">
                    {entry.kind}
                  </span>
                  <span className="font-medium text-stone-800">{entry.value}</span>
                  <span
                    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      entry.role === 'contributor'
                        ? 'border border-stone-200 bg-stone-50 text-stone-700'
                        : 'bg-stone-100 text-stone-700'
                    }`}
                  >
                    {entry.role === 'contributor' ? 'Contributor · Propose only' : 'Editor · Can publish'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.removeAllowlist(entry.id);
                    await load();
                  }}
                  aria-label={`Remove ${entry.value}`}
                  className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Team Access Levels */}
        <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6">
          <h2 className="text-base font-semibold text-stone-900">Team Access Levels</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">
            <strong>Contributors</strong> can only see their own drafts and submit proposals for review.{' '}
            <strong>Editors</strong> can publish their own edits and review submitted proposals.{' '}
            <strong>Staff Editors</strong> can also edit or take over any team draft.{' '}
            <strong>Admins</strong> have full access and manage team settings.
          </p>
          {roleError && (
            <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
              {roleError}
            </p>
          )}
          <div className="mt-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {users.map((u) => {
              const currentLevel: 'contributor' | 'editor' | 'staff_editor' = u.isStaffEditor
                ? 'staff_editor'
                : u.role === 'contributor'
                  ? 'contributor'
                  : 'editor';
              const subtitle = u.isAdmin
                ? 'Full access · Manages site & team settings'
                : currentLevel === 'staff_editor'
                  ? 'Can edit, take over, and publish any team draft'
                  : currentLevel === 'contributor'
                    ? "Proposes changes · Cannot publish or view others' unpublished drafts"
                    : 'Can publish edits & review contributor proposals';
              const avatarStyle = u.isAdmin
                ? 'bg-stone-900 text-white'
                : currentLevel === 'contributor'
                  ? 'bg-stone-200 text-stone-700'
                  : 'bg-amber-100 text-amber-900';
              return (
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${avatarStyle}`}
                    >
                      {userInitials(u.name)}
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium text-stone-900 break-words">
                        {u.name} <span className="text-xs font-normal text-stone-600">{u.email}</span>
                      </p>
                      <p className="text-[11px] text-stone-600">{subtitle}</p>
                    </div>
                  </div>
                  {u.isAdmin ? (
                    <span className="inline-flex shrink-0 items-center rounded-lg bg-stone-100 px-3 py-1.5 text-xs font-medium text-stone-700">
                      Admin · Full access
                    </span>
                  ) : (
                    <select
                      aria-label={`Access level for ${u.name}`}
                      value={currentLevel}
                      disabled={roleBusyId === u.id}
                      onChange={(e) =>
                        void handleChangeAccessLevel(
                          u,
                          e.target.value as 'contributor' | 'editor' | 'staff_editor',
                        )
                      }
                      className="shrink-0 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 disabled:opacity-50"
                    >
                      <option value="contributor">Contributor · Propose only</option>
                      <option value="editor">Editor · Can publish</option>
                      <option value="staff_editor">Staff Editor · All drafts</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Daily AI Budget */}
        <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-stone-900">Daily AI Spend &amp; Budget</h2>
              <p className="mt-1 text-xs text-stone-500">
                Per-editor daily cap (USD). Grant extra budget anytime if someone is mid-project.
              </p>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await api.setDailyCap(Number(capInput));
                await load();
              }}
              className="flex items-center gap-2"
            >
              <span className="text-xs text-stone-500">Default cap ($/day):</span>
              <input
                type="number"
                step="0.5"
                min="0"
                value={capInput}
                onChange={(e) => setCapInput(e.target.value)}
                className="w-20 rounded-lg border border-stone-300 px-2.5 py-1 text-sm"
              />
              <button
                type="submit"
                className="rounded-lg bg-stone-900 px-3 py-1 text-xs font-semibold text-white"
              >
                Save
              </button>
            </form>
          </div>

          <div className="mt-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {todaySpend.map((u) => (
              <div key={u.userId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-stone-900 break-words">
                    {u.name} <span className="text-xs text-stone-400">({u.email})</span>
                  </p>
                  <p className="text-xs text-stone-500">
                    Today: ${u.costUsd.toFixed(3)} · Extra granted: ${u.extraGrantedUsd.toFixed(2)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.grantExtra(u.userId, 10);
                    await load();
                  }}
                  className="min-h-[38px] shrink-0 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
                >
                  Grant +$10 today
                </button>
              </div>
            ))}
          </div>
          {spendByPurpose.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {spendByPurpose.map((p) => (
                <span
                  key={p.purpose}
                  className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs text-stone-700"
                >
                  <strong className="capitalize">{p.purpose}</strong>: ${p.costUsd.toFixed(3)} (
                  {p.requestCount} req{p.requestCount === 1 ? '' : 's'})
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Server logs: for an admin who cannot reach the server itself */}
        <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6" data-testid="admin-logs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-stone-900">Server logs</h2>
              <p className="mt-1 text-xs leading-relaxed text-stone-500">
                The most recent technical messages of Halley&rsquo;s server, as a text file. Useful when something fails and you
                are asked for the logs. Keys and tokens are blanked, but names, email addresses and report text can be in it: share it with care.
              </p>
            </div>
            <a
              href={api.adminLogsUrl()}
              download
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 text-sm font-medium text-stone-800 hover:bg-stone-50"
            >
              <Download className="h-4 w-4" /> Download logs
            </a>
          </div>
        </section>

        {/* Email requests (mostly one-time setup, so below the everyday controls) */}
        <EmailAdminPanel users={users} onOpenSession={onOpenSession} onUsersChanged={() => void load()} />

        {/* All Sessions */}
        <AdminSessionsPanel
          sessions={sessions}
          onOpenSession={onOpenSession}
          onSleepSession={async (id) => {
            await api.sleepSession(id);
            await load();
          }}
          onDeleteSession={async (id) => {
            await api.deleteSession(id);
            await load();
          }}
        />
      </main>
    </div>
  );
}
