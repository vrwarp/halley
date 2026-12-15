// Finds error-level log calls in TypeScript source and the `code` each one sets (see
// check-log-codes.mjs). Text-based on purpose (no compiler): it skips strings, template literals
// and comments while matching parentheses, which is all the call shapes in this repo need.

const CALL = /\blogger\.error\(|\blog\(\s*'error'\s*,/g;
const CODE_LITERAL = /\bcode\s*:\s*['"]([A-Z][A-Z0-9_]*)['"]/;
const CODE_TEMPLATE = /\bcode\s*:\s*`([A-Z][A-Z0-9_]*)\$\{[^`]*\}([A-Z0-9_]*)`/;
const CODE_IDENT = /\bcode\s*:\s*([A-Z][A-Z0-9_]*|[A-Za-z_$][\w$]*\.[A-Z][A-Z0-9_]*)\b/;

/** The text from `start` (just after an opening parenthesis) to its matching close. */
function argsText(src, start) {
  let depth = 1;
  let i = start;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i === -1) break;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2) + 2;
      if (i === 1) break;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < src.length && src[i] !== ch) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth--;
    i++;
  }
  return src.slice(start, i - 1);
}

/**
 * `args` without comments, and with the text of every string blanked except a string that is the
 * value of `code:` (so a `code:` inside a message or comment does not count).
 */
function sanitize(args) {
  let out = '';
  let i = 0;
  while (i < args.length) {
    const ch = args[i];
    if (ch === '/' && args[i + 1] === '/') {
      const nl = args.indexOf('\n', i);
      i = nl === -1 ? args.length : nl;
      continue;
    }
    if (ch === '/' && args[i + 1] === '*') {
      const end = args.indexOf('*/', i + 2);
      i = end === -1 ? args.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < args.length && args[j] !== ch) {
        if (args[j] === '\\') j++;
        j++;
      }
      const keep = /\bcode\s*:\s*$/.test(out);
      out += keep ? args.slice(i, j + 1) : `${ch}${ch}`;
      i = j + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * @param {string} src
 * @returns {{ line: number, code: string | null, snippet: string }[]}
 */
export function findErrorLogCalls(src) {
  const out = [];
  for (const m of src.matchAll(CALL)) {
    const raw = argsText(src, m.index + m[0].length);
    const args = sanitize(raw);
    const lit = CODE_LITERAL.exec(args);
    const tpl = lit ? null : CODE_TEMPLATE.exec(args);
    const ident = lit || tpl ? null : CODE_IDENT.exec(args);
    const line = src.slice(0, m.index).split('\n').length;
    const snippet = `${m[0]}${raw.replace(/\s+/g, ' ').slice(0, 90)}`;
    out.push({ line, code: lit?.[1] ?? (tpl ? `${tpl[1]}*${tpl[2]}` : null) ?? ident?.[1] ?? null, snippet });
  }
  return out;
}
