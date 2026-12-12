import { describe, expect, it } from 'vitest';
import { globToRegExp } from '../src/agent.js';
import {
  buildCommitMessage,
  buildTriagePrompt,
  fixBranchName,
  parseFinalMessage,
  parseTriageAnswer,
  plainLanguage,
} from '../src/messages.js';
import { checkFilePath, checkShellCommand } from '../src/shell-guard.js';

const WT = '/data/developer/worktrees/fix-7';
const allowed = (cmd: string) => checkShellCommand(cmd, WT).allowed;

describe('shell guard', () => {
  it.each([
    'pnpm --filter @halley/workspace-runner exec vitest run test/pages.test.ts',
    'pnpm install --offline',
    'pnpm install --offline --frozen-lockfile',
    'pnpm build && pnpm typecheck',
    'pnpm test',
    'git status && git diff -- packages/web/src/App.tsx',
    'git log --oneline -5',
    'rg "git push" docs/',
    'grep -rn "curl" packages/web/src | head',
    'cat packages/web/package.json',
    'ls -la packages/web/src/../src',
    'node -e "console.log(1)" 2>/dev/null',
    'echo hi > /tmp/scratch.txt',
    `cat ${WT}/package.json`,
    "sed -n '1,20p' packages/shared/src/protocol.ts",
    'grep -rn "/api/sessions" packages/web/src',
    'find packages -name "*.test.ts" | head',
  ])('allows %s', (cmd) => {
    expect(checkShellCommand(cmd, WT)).toEqual({ allowed: true });
  });

  it.each([
    'git push',
    'git push origin HEAD:main',
    'cd packages && git push --force',
    'git -c http.extraHeader=x push origin main',
    'git fetch origin',
    'git pull',
    'git clone https://example.invalid/x.git',
    'git remote add evil https://example.invalid/x.git',
    'git -C /data/developer/clone log',
    'bash -c "git push"',
    'curl https://example.invalid',
    'echo x | wget -qO- https://example.invalid',
    'sudo rm -rf node_modules',
    'npm install left-pad',
    'npm i',
    'npx cowsay hi',
    'yarn add left-pad',
    'pnpm add left-pad',
    'pnpm install',
    'pnpm i --frozen-lockfile',
    'pnpm --filter @halley/web add left-pad',
    'pnpm update',
    'pnpm dlx create-vite',
    'pnpm exec playwright install chromium',
    'pip install requests',
    'apt-get install -y jq',
    'cat ../fix-8/package.json',
    'cd .. && ls',
    'cat /data/developer/clone/.git/config',
    'echo x > /etc/hosts',
    'rm -rf /',
    'cat "/data/developer/current-job.json"',
    "ls '../../'",
  ])('blocks %s', (cmd) => {
    expect(allowed(cmd)).toBe(false);
  });

  it('confines the file tools to the worktree', () => {
    expect(checkFilePath('packages/web/src/App.tsx', WT, 'write')).toEqual({ allowed: true });
    expect(checkFilePath(`${WT}/docs/a.md`, WT, 'write')).toEqual({ allowed: true });
    expect(checkFilePath('../fix-8/a.ts', WT, 'write').allowed).toBe(false);
    expect(checkFilePath('/etc/passwd', WT, 'read').allowed).toBe(false);
    expect(checkFilePath('.git/config', WT, 'write').allowed).toBe(false);
    expect(checkFilePath('.git', WT, 'read').allowed).toBe(true);
    expect(checkFilePath('.github/workflows/ci.yml', WT, 'write').allowed).toBe(true); // the instant rules decide
  });

  it('matches globs', () => {
    expect(globToRegExp('packages/web/src/**/*.tsx').test('packages/web/src/a/b/C.tsx')).toBe(true);
    expect(globToRegExp('packages/web/src/**/*.tsx').test('packages/web/src/C.tsx')).toBe(true);
    expect(globToRegExp('*.ts').test('a.ts')).toBe(true);
    expect(globToRegExp('*.ts').test('a/b.ts')).toBe(false);
    expect(globToRegExp('a?.ts').test('ab.ts')).toBe(true);
  });
});

describe('messages', () => {
  it('replaces the words people must not be shown', () => {
    const out = plainLanguage('Your change was withdrawn because of failed checks; the budget ran out.');
    expect(out).not.toMatch(/withdrawn|failed checks|budget/i);
    expect(plainLanguage('  All good.  ')).toBe('All good.');
  });

  it('parses the final message form, with or without decoration', () => {
    const plain = parseFinalMessage('Some thoughts first.\n\nSTATUS: done\nCOMMIT: Fix the greeting.\nPROBLEM: It said helo.\nSUMMARY: It now says hello.\nYou will see it on the first page.');
    expect(plain).toEqual({
      status: 'done',
      commit: 'Fix the greeting.',
      problem: 'It said helo.',
      summary: 'It now says hello.\nYou will see it on the first page.',
    });
    const fenced = parseFinalMessage('```\n**STATUS:** needs_maintainer\n**COMMIT:**\n**PROBLEM:** Sign-in.\n**SUMMARY:** This will not be fixed today.\n```');
    expect(fenced).toMatchObject({ status: 'needs_maintainer', commit: '', summary: 'This will not be fixed today.' });
    expect(parseFinalMessage('I just changed things.')).toEqual({ status: null, commit: '', problem: '', summary: 'I just changed things.' });
    expect(parseFinalMessage('STATUS: maybe\nSUMMARY: x').status).toBeNull();
  });

  it('writes commit messages that name the report and nobody else', () => {
    const final = { status: 'done' as const, commit: 'Fix the greeting.', problem: '', summary: 'Mary will be pleased.' };
    expect(buildCommitMessage(12, final, 'work')).toBe('Fix the greeting (Report 12)\n\nReport 12\n');
    expect(buildCommitMessage(12, { ...final, commit: '' }, 'repair')).toBe('Follow-up change (Report 12)\n\nReport 12\n');
    expect(fixBranchName({ number: 12, kind: 'feature' })).toBe('halley-fix/12-feature');
  });

  it('parses triage answers and rejects unusable ones', () => {
    expect(parseTriageAnswer('{"outcome":"ready","message":"We will start soon.","duplicateOf":null}')).toEqual({
      outcome: 'ready',
      message: 'We will start soon.',
      duplicateOfNumber: undefined,
    });
    expect(parseTriageAnswer('Here you go:\n```json\n{"outcome": "contradicts", "message": "m", "duplicateOf": 4}\n```')).toMatchObject({
      outcome: 'contradicts',
      duplicateOfNumber: 4,
    });
    expect(parseTriageAnswer('{"outcome":"question","message":"Which page?"}')).toMatchObject({ outcome: 'question' });
    expect(parseTriageAnswer('{"outcome":"whatever","message":"m"}')).toBeNull();
    expect(parseTriageAnswer('{"outcome":"ready"}')).toBeNull();
    expect(parseTriageAnswer('no json here')).toBeNull();
  });

  it('lists the other open items for triage, without the report itself or anyone\'s address', () => {
    const prompt = buildTriagePrompt(
      { id: 'r5', number: 5, kind: 'feature', title: 'Bigger buttons', body: 'Please.' },
      [{ author: 'user:someone@example.invalid', kind: 'message', body: 'On my phone.' }],
      [
        { id: 'r5', number: 5, title: 'Bigger buttons', summary: '', state: 'report' },
        { id: 'r2', number: 2, title: 'Smaller buttons', summary: 'They are too big', state: 'change' },
      ],
    );
    expect(prompt).toContain('- Report 2 [live change]: Smaller buttons -- They are too big');
    expect(prompt).not.toContain('- Report 5');
    expect(prompt).toContain('Person: On my phone.');
    expect(prompt).not.toContain('someone@example.invalid');
  });
});
