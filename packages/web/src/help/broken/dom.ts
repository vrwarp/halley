/**
 * The broken-day page draws with plain DOM (no React, no app styles), in Help's own look: the same sheet,
 * colours and card shapes as the full Help, so every layer looks like one Help.
 */
export const C = {
  sheet: '#F3F8F5',
  card: '#FFFFFF',
  errorBg: '#EEF4F0',
  border: '#CFE0D5',
  ink: '#1F3A2E',
  soft: '#4B6B5C',
  accent: '#2F5D4A',
  accentSoft: '#E3EEE7',
};

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | ((e: Event) => void)> & { style?: string };

/** `h('button', {onclick, 'data-testid': 'x'}, 'Text')` */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v as EventListener);
    else if (k === 'style') el.setAttribute('style', String(v));
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export const S = {
  sheet: `background:${C.sheet};color:${C.ink};border:1px solid ${C.border};border-bottom:0;border-radius:24px 24px 0 0;box-shadow:0 -8px 40px rgba(31,58,46,.18);max-width:36rem;width:100%;margin:0 auto;max-height:92dvh;overflow:auto;padding:16px 20px calc(20px + env(safe-area-inset-bottom));font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.45;`,
  brand: `color:${C.accent};font-weight:600;font-size:14px;letter-spacing:.02em;margin:0;`,
  status: `margin:8px 0 0;padding:8px 12px;border-radius:14px;background:${C.accentSoft};color:${C.ink};font-size:14px;`,
  practice: `margin:8px 0 0;padding:8px 12px;border-radius:14px;background:#FFF7E6;border:1px solid #F2D49B;color:#6B4A10;font-size:14px;font-weight:600;`,
  reassure: `color:${C.accent};font-weight:500;font-size:16px;margin:14px 0 2px;`,
  line: `font-size:20px;font-weight:600;line-height:1.3;margin:2px 0 0;`,
  soft: `color:${C.soft};font-size:14px;margin:6px 0 0;`,
  big: `display:flex;align-items:center;justify-content:center;width:100%;min-height:56px;border-radius:16px;border:0;background:${C.accent};color:#fff;font:inherit;font-size:17px;font-weight:600;margin-top:10px;text-decoration:none;cursor:pointer;`,
  button: `display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;border-radius:16px;border:1px solid ${C.border};background:#fff;color:${C.ink};font:inherit;font-size:16px;font-weight:500;margin-top:8px;text-decoration:none;cursor:pointer;`,
  quiet: `background:none;border:0;color:${C.soft};font:inherit;font-size:14px;text-decoration:underline;text-underline-offset:4px;cursor:pointer;padding:8px 0;`,
  box: `margin-top:14px;padding:12px;border-radius:16px;border:1px solid ${C.border};background:rgba(255,255,255,.7);font-size:14px;`,
  grid2: 'display:grid;grid-template-columns:1fr 1fr;gap:8px;',
  code: `font-family:ui-monospace,Menlo,monospace;font-weight:700;letter-spacing:.04em;color:${C.ink};`,
  input: `width:100%;min-height:44px;border:1px solid ${C.border};border-radius:12px;padding:8px 12px;font:inherit;font-size:16px;background:#fff;color:${C.ink};box-sizing:border-box;`,
};

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.warn('[halley] help: the clipboard said no; selecting the text instead', err);
  }
  // Older phones: a hidden text box and the copy command
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (err) {
    console.warn('[halley] help: copying did not work here', err);
  }
  ta.remove();
  return ok;
}
