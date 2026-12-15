import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HALLEY_ROUTE_WORDS, routeTemplate } from '@halley/shared';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

function* walk(dir: string): Generator<string> {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) yield* walk(abs);
    else if (ent.name.endsWith('.ts')) yield abs;
  }
}

describe('route templates for Halley Help', () => {
  it('know every literal word of the control plane routes, so templates keep them', () => {
    const routes: string[] = [];
    for (const file of walk(srcDir)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/\.(?:get|post|put|patch|delete|all)\(\s*'(\/(?:api|internal|ws)[^']*)'/g)) routes.push(m[1]!);
      // Route groups built from a base path: `${base}/reports/:id`
      for (const m of src.matchAll(/\.(?:get|post|put|patch|delete|all)\(\s*`\$\{base\}([^`]*)`/g)) routes.push(`/api/improvements${m[1]!}`);
    }
    expect(routes.length).toBeGreaterThan(50);
    const missing = new Set<string>();
    for (const r of routes) {
      for (const seg of r.split('/')) {
        if (!seg || seg.startsWith(':') || seg === '*' || seg.includes('{')) continue;
        if (!HALLEY_ROUTE_WORDS.has(seg)) missing.add(seg);
      }
    }
    expect([...missing], 'add these words to HALLEY_ROUTE_WORDS in packages/shared/src/help-events.ts').toEqual([]);
    expect(routeTemplate('/api/sessions/123/publish')).toBe('/api/sessions/:x/publish');
  });
});
