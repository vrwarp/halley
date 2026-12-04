import fs from 'node:fs';
import path from 'node:path';

let failed = false;

// 1. Verify optional coverImage paths in src/content/updates/*.json exist in public/
const updatesDir = path.resolve('src/content/updates');
if (fs.existsSync(updatesDir)) {
  for (const file of fs.readdirSync(updatesDir)) {
    if (!file.endsWith('.json')) continue;
    const data = JSON.parse(fs.readFileSync(path.join(updatesDir, file), 'utf8'));
    if (data.coverImage) {
      const imgPath = path.resolve('public', String(data.coverImage).replace(/^\/+/, ''));
      if (!fs.existsSync(imgPath)) {
        console.error(`Missing coverImage for ${file}: ${imgPath}`);
        failed = true;
      }
    }
  }
}

// 2. Verify no hardcoded root-relative href="/..." or src="/..." in .astro files (must use url())
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.name.endsWith('.astro')) {
      const content = fs.readFileSync(full, 'utf8');
      const bad = content.match(/(?:href|src)=["']\/(?!\/)[^"']*["']/g);
      if (bad) {
        console.error(`Hardcoded root-relative path in ${full}: ${bad.join(', ')}. Use url() instead.`);
        failed = true;
      }
    }
  }
}
walk(path.resolve('src'));

if (failed) process.exit(1);
console.log('All subpath link and content asset checks passed!');
