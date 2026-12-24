import type { AllowlistEntryDto, EditorSessionDto, UserDto } from '@halley/shared';
import { ArrowLeft, ChevronRight, Download, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api.js';
import { AdminModelsPanel } from '../components/AdminModelsPanel.js';
import { AdminSessionsPanel } from '../components/AdminSessionsPanel.js';
import { OptimizeAstroPanel } from '../components/OptimizeAstroPanel.js';
import { EmailAdminTab } from '../email/EmailAdminTab.js';
import { emailOverview, MonthlyBudget, useEmailSummary } from '../email/EmailSummary.js';
import { helpApi } from '../help/api.js';
import { HelpBoard } from '../help/pages/HelpBoard.js';
import { AdminHelpPanel } from '../help/pages/HelpPages.js';
import type { AdminSection, EmailPart } from '../lib/app-route.js';

interface Props {
  onBack: () => void;
  onOpenSession: (id: string, opts?: { openEmailReview?: boolean }) => void;
  user: UserDto;
  focusOptimize?: boolean;
  /** The open tab, from the address. Without `onSection` the page keeps the open tab itself. */
  section?: AdminSection;
  onSection?: (section: AdminSection) => void;
  /** The open part of the email tab, from the address. */
  emailPart?: EmailPart | null;
  onEmailPart?: (part: EmailPart) => void;
  onOpenHelpCase?: (id: string) => void;
}

export const ADMIN_TABS: Array<{ id: AdminSection; label: string; about: string }> = [
  { id: 'overview', label: 'Overview', about: '' },
  {
    id: 'people',
    label: 'People & access',
    about: 'Who can sign in, and whether each person can publish or only propose changes.',
  },
  {
    id: 'budget',
    label: 'AI & budget',
    about: "The daily AI allowance, today's spend, and which AI models Halley uses.",
  },
  { id: 'sessions', label: 'Sessions', about: "Everyone's drafts and chats: open them, put them to sleep or delete them." },
  { id: 'email', label: 'Email requests', about: 'Requests that staff send by email: the mail, its settings and the Microsoft 365 connection.' },
  { id: 'help', label: 'Help', about: "The Help board with every help report, and Help's own settings." },
  {
    id: 'site',
    label: 'Site & server',
    about: 'Checks the site for free inline text editing and fast publishing, and has the server logs.',
  },
];

function OverviewCard({ id, stats, alert, onOpen }: { id: AdminSection; stats: ReactNode[]; alert?: string; onOpen: (id: AdminSection) => void }) {
  const tab = ADMIN_TABS.find((t) => t.id === id)!;
  return (
    <button
      type="button"
      onClick={() => onOpen(id)}
      data-testid={`admin-overview-${id}`}
      className="group flex flex-col rounded-2xl border border-[#E7E5E4] bg-white p-5 text-left transition hover:border-stone-400"
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className="text-base font-semibold text-stone-900">{tab.label}</span>
        <ChevronRight className="h-4 w-4 shrink-0 text-stone-400 group-hover:text-stone-900" />
      </span>
      <span className="mt-1 text-xs leading-relaxed text-stone-600">{tab.about}</span>
      <span className="mt-3 flex flex-wrap gap-2">
        {stats.filter(Boolean).map((stat, i) => (
          <span key={i} className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs text-stone-700">
            {stat}
          </span>
        ))}
        {alert && <span className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900">{alert}</span>}
      </span>
    </button>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function AdminPage({ onBack, onOpenSession, user, focusOptimize, section, onSection, emailPart, onEmailPart, onOpenHelpCase }: Props) {
  const [ownSection, setOwnSection] = useState<AdminSection>(section ?? (focusOptimize ? 'site' : 'overview'));
  const active = onSection ? (section ?? 'overview') : ownSection;
  const openSection = onSection ?? setOwnSection;
  // A panel is created the first time its tab is opened and then kept (hidden), so work in
  // progress there (a running site check, a half-typed form) survives a look at another tab.
  const [visited, setVisited] = useState<Set<AdminSection>>(() => new Set([active]));
  useEffect(() => {
    setVisited((prev) => (prev.has(active) ? prev : new Set(prev).add(active)));
  }, [active]);
  // Figures only the overview shows
  const [readinessScore, setReadinessScore] = useState<number | null | undefined>(undefined);
  const [helpCounts, setHelpCounts] = useState<{ reports: number; waiting: number } | null>(null);
  const email = useEmailSummary(active === 'overview' || active === 'budget');
  const emailCard = emailOverview(email.summary);
  const openEmail = (part?: EmailPart) => (part && onEmailPart ? onEmailPart(part) : openSection('email'));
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

  useEffect(() => {
    if (active !== 'overview') return;
    // Read again on each return to the overview (a panel may have changed them). A card simply
    // shows less when its figure cannot be read.
    api.adminOptimizeLatest().then(
      (r) => setReadinessScore(r.report ? r.report.score : null),
      () => {},
    );
    helpApi.board().then(
      (b) => setHelpCounts({ reports: b.cases.length, waiting: b.outbox.length }),
      () => {},
    );
  }, [active]);

  /** Help's model is picked with the other models, on another tab: go there and put the cursor in it. */
  const changeHelpModel = () => {
    openSection('budget');
    let tries = 0;
    const tick = () => {
      const el = document.getElementById('admin-help-model');
      if (el && !el.closest('[hidden]')) {
        el.scrollIntoView?.({ block: 'center' });
        el.focus();
      } else if (tries++ < 40) {
        window.setTimeout(tick, 75);
      }
    };
    tick();
  };

  /** From the email settings: the people tab, at the access levels below the allowlist. */
  const teamRef = useRef<HTMLElement>(null);
  const toTeam = useRef(false);
  useEffect(() => {
    if (active !== 'people' || !toTeam.current) return;
    toTeam.current = false;
    teamRef.current?.scrollIntoView?.({ block: 'start' });
  }, [active]);
  const openTeamAccess = () => {
    toTeam.current = true;
    openSection('people');
  };

  const panel = (id: AdminSection, children: ReactNode) =>
    visited.has(id) || active === id ? (
      <div
        id={`admin-panel-${id}`}
        role="tabpanel"
        aria-labelledby={`admin-tab-${id}`}
        hidden={active !== id}
        className="space-y-8"
      >
        {children}
      </div>
    ) : null;

  const spentToday = todaySpend.reduce((sum, u) => sum + u.costUsd, 0);
  const awake = sessions.filter((s) => s.status === 'running' || s.status === 'starting').length;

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
          <h1 className="text-sm font-semibold text-stone-900">Admin</h1>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <div role="tablist" aria-label="Admin" className="inline-flex min-w-max gap-1 rounded-xl border border-stone-200 bg-white p-1">
            {ADMIN_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`admin-tab-${t.id}`}
                aria-selected={active === t.id}
                aria-controls={`admin-panel-${t.id}`}
                onClick={() => openSection(t.id)}
                className={`min-h-[36px] whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition ${
                  active === t.id ? 'bg-stone-900 text-white' : 'text-stone-600 hover:bg-stone-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5">
        {panel(
          'overview',
          <div className="grid gap-4 sm:grid-cols-2">
            <OverviewCard
              id="people"
              onOpen={openSection}
              stats={[
                plural(users.length, 'person', 'people'),
                plural(allowlist.length, 'allowed email or domain', 'allowed emails and domains'),
              ]}
            />
            <OverviewCard
              id="budget"
              onOpen={openSection}
              stats={[`$${spentToday.toFixed(2)} spent today`, `$${capInput} a day per person`]}
            />
            <OverviewCard
              id="sessions"
              onOpen={openSection}
              stats={[plural(sessions.length, 'session'), awake > 0 && `${awake} awake now`]}
            />
            <OverviewCard
              id="email"
              onOpen={() => openEmail(emailCard.part)}
              stats={emailCard.stats}
              alert={emailCard.alert}
            />
            <OverviewCard
              id="help"
              onOpen={openSection}
              stats={
                helpCounts
                  ? [
                      plural(helpCounts.reports, 'report'),
                      helpCounts.waiting > 0 && `${helpCounts.waiting} waiting to reach GitHub`,
                    ]
                  : []
              }
            />
            <OverviewCard
              id="site"
              onOpen={openSection}
              stats={[
                readinessScore === undefined
                  ? null
                  : readinessScore === null
                    ? 'Not checked yet'
                    : `Readiness score ${readinessScore} / 100`,
              ]}
            />
          </div>,
        )}

        {panel(
          'help',
          <>
            <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6">
              <h2 className="mb-3 text-base font-semibold text-stone-900">Help board</h2>
              <HelpBoard onOpenCase={(id) => onOpenHelpCase?.(id)} />
            </section>
            <AdminHelpPanel onChangeModel={changeHelpModel} />
          </>,
        )}

        {panel(
          'people',
          <>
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

          <div className="mt-4 divide-y divide-stone-100 border-t border-stone-200">
            {allowlist.map((entry) => (
              <div key={entry.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-stone-800">{entry.value}</span>
                  <span className="text-xs text-stone-500">
                    {entry.kind === 'domain' ? 'Domain' : 'Email'} ·{' '}
                    {entry.role === 'contributor' ? 'Contributor (propose only)' : 'Editor'}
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
        <section ref={teamRef} className="rounded-2xl border border-[#E7E5E4] bg-white p-6">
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
          <div className="mt-4 divide-y divide-stone-100 border-t border-stone-200">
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
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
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
                    <span className="shrink-0 px-2 py-1.5 text-xs font-medium text-stone-500">
                      Admin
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
          </>,
        )}

        {panel(
          'budget',
          <>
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

          <div className="mt-4 divide-y divide-stone-100 border-t border-stone-200">
            {todaySpend.map((u) => (
              <div key={u.userId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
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
            <p className="mt-3 border-t border-stone-100 pt-3 text-xs text-stone-600 tabular-nums">
              {spendByPurpose.map((p, idx) => (
                <span key={p.purpose}>
                  {idx > 0 && ' · '}
                  <strong className="capitalize font-medium text-stone-800">{p.purpose}</strong>: $
                  {p.costUsd.toFixed(3)} ({p.requestCount} req{p.requestCount === 1 ? '' : 's'})
                </span>
              ))}
            </p>
          )}
          <MonthlyBudget summary={email.summary} error={email.error} onSaved={email.reload} />
        </section>

        <AdminModelsPanel />
          </>,
        )}

        {panel(
          'site',
          <>
        <OptimizeAstroPanel
          onOpenSession={onOpenSession}
          onSpendChanged={() => void load()}
          autoFocus={focusOptimize}
        />

        {/* Server logs: for an admin who cannot reach the server itself */}
        <section className="rounded-2xl border border-[#E7E5E4] bg-white p-6" data-testid="admin-logs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-stone-900">Server logs</h2>
              <p className="mt-1 text-xs leading-relaxed text-stone-500">
                Download recent server logs as a text file for troubleshooting. Secrets and tokens are removed, but names, emails, and report text may appear — share with care.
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
          </>,
        )}

        {panel(
          'email',
          <EmailAdminTab part={active === 'email' ? (emailPart ?? null) : null} active={active === 'email'} user={user} onOpen={(part) => onEmailPart?.(part)} onOpenSession={onOpenSession} onOpenTeamAccess={openTeamAccess} />,
        )}

        {panel(
          'sessions',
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
          />,
        )}
        </div>
      </main>
    </div>
  );
}
