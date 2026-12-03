import { describe, expect, it } from 'vitest';
import { isStrictReadOnlyBash } from '../src/pi-runtime.js';

describe('isStrictReadOnlyBash (Browse & Ask read-only guard)', () => {
  it('allows safe single and piped inspection commands', () => {
    expect(isStrictReadOnlyBash('rg "9:30 AM" src/')).toBe(true);
    expect(isStrictReadOnlyBash('rg "service" src/ | head -n 20')).toBe(true);
    expect(isStrictReadOnlyBash('git log -n 10 --oneline')).toBe(true);
    expect(isStrictReadOnlyBash('git status')).toBe(true);
    expect(isStrictReadOnlyBash('git diff HEAD~1')).toBe(true);
    expect(isStrictReadOnlyBash('git branch --list')).toBe(true);
    expect(isStrictReadOnlyBash('cat src/data/site.ts | wc -l')).toBe(true);
    expect(isStrictReadOnlyBash('find src -name "*.astro" | sort')).toBe(true);
  });

  it('rejects mutating commands, redirections, command substitutions, and compound lists', () => {
    expect(isStrictReadOnlyBash('rm -rf src/')).toBe(false);
    expect(isStrictReadOnlyBash('sed -i "s/9:30/10:00/" src/pages/im-new.astro')).toBe(false);
    expect(isStrictReadOnlyBash('echo "hi" > foo.txt')).toBe(false);
    expect(isStrictReadOnlyBash('rg foo src/ && touch hacked')).toBe(false);
    expect(isStrictReadOnlyBash('rg foo src/; rm bar')).toBe(false);
    expect(isStrictReadOnlyBash('cat $(touch hacked)')).toBe(false);
    expect(isStrictReadOnlyBash('cat `touch hacked`')).toBe(false);
    expect(isStrictReadOnlyBash('node -e "require(\'fs\').writeFileSync(\'x\',\'y\')"')).toBe(false);
    expect(isStrictReadOnlyBash('find src -name "*.tmp" -delete')).toBe(false);
    expect(isStrictReadOnlyBash('git branch -D main')).toBe(false);
    expect(isStrictReadOnlyBash('rg foo src/\nrm bar')).toBe(false);
  });
});
