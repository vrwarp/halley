export const EARLY_OBSERVER_SCRIPT = `
(() => {
  if (window.__HALLEY_SOURCE_MAP__) return;
  const st = document.createElement('style');
  st.textContent = 'astro-dev-toolbar{display:none!important;}';
  (document.head || document.documentElement).appendChild(st);
  const map = new WeakMap();
  window.__HALLEY_SOURCE_MAP__ = map;
  const capture = (el) => {
    if (!el || el.nodeType !== 1) return;
    const file = el.getAttribute('data-astro-source-file');
    const loc = el.getAttribute('data-astro-source-loc');
    if (file && loc) map.set(el, { file, loc });
  };
  const scan = (root) => {
    if (!root || root.nodeType !== 1) return;
    capture(root);
    const all = root.querySelectorAll('[data-astro-source-file][data-astro-source-loc]');
    for (let i = 0; i < all.length; i++) capture(all[i]);
  };
  const obs = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) scan(n);
    }
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => scan(document.documentElement), { once: true });
})();
`;

export function buildClientBridgeScript(previewBase: string): string {
  const baseLiteral = JSON.stringify(previewBase === '/' ? '' : previewBase.replace(/\/$/, ''));
  // NOTE: the injected script below avoids backticks and "${" so it can live cleanly
  // inside this template literal without escaping issues.
  return `
(() => {
  const BASE = ${baseLiteral};
  const sourceMap = window.__HALLEY_SOURCE_MAP__ || new WeakMap();
  // Live refresh (see hot-client.ts); absent only when this script runs without the integration.
  const hot = window.__HALLEY_HOT__ || null;
  const beginHotEdit = (fileHash) => (hot ? hot.beginEdit(fileHash) : () => {});

  let mode = 'browse';
  let readOnly = false;
  let touchLayout = false;
  const NARROW_VIEWPORT_PX = 520;
  function isNarrowLayout() {
    return touchLayout || (window.innerWidth > 0 && window.innerWidth < NARROW_VIEWPORT_PX);
  }
  let lastNarrowLayout = isNarrowLayout();
  let safeAreaBottom = 0;
  let hostOccludedBottom = 0;
  let hostVisibleHeight = 0;
  let lastKbOffset = 0;
  let workspaceLocked = false;

  // Current selection
  let selEl = null;
  let selMeta = null;
  let selInfo = null;
  let selToken = 0;
  let selSlot = 'above-left'; // 'above-left' | 'above-right' | 'below-left'
  let selInspectPending = false;
  let selToolbarGraceTimer = null;
  let lastNotifiedSelectionActive = false;

  // Browse: the offer shown where plain text or a picture was clicked ("Change this heading?")
  let hostKnown = false; // an editor is driving this preview (it sent halley:set-mode)
  let offer = null; // { rawTarget, el, meta, px, py, token } with px/py in page coordinates
  let offerToken = 0;
  let pendingEditRequest = null; // "Edit it" was pressed: select this once the editor switches to Edit

  // Per-file invalidated inspect cache + in-flight deduplication + hover/parent prefetch
  const INSPECT_CACHE_TTL_MS = 15000;
  const INSPECT_TIMEOUT_MS = 5000;
  const INSPECT_GRACE_MS = 180;
  const inspectCache = new Map();
  const inspectInFlight = new Map();
  let hoverPrefetchTimer = null;
  let activePrefetchCount = 0;

  // Inline editing & stationary format-morph state
  let activeEl = null;
  let activeMeta = null;
  let originalHtml = '';
  let expectedHash = '';
  let expectedFileHash = ''; // sha256 of the file at inspect time (lets the server relocate safely)
  let expectedContentHash = '';
  let cachedRoutes = null;
  let cachedImages = null;
  let savedRange = null;
  let hasHighlightedText = false;
  let manualFormatOpen = false;
  let suppressAutoFormat = false;

  // Popover state
  let linkPopMode = 'inline'; // 'inline' | 'element'
  let imgPopMode = 'replace'; // 'replace' | 'add-block'
  let stylePopMode = 'element'; // 'element' | 'inline'
  let styleSubmode = 'root'; // 'root' | 'size' | 'font'
  let styleSessionKey = null;
  let styleSessionSeq = 0;
  let moreSubmode = 'root'; // 'root' | 'add'
  let openPopover = null; // 'link' | 'image' | 'alt' | 'style' | 'more' | null
  let popoverTriggerEl = null;
  // What the link and alt-text panels opened with, so "Done" can tell whether anything was typed
  let linkPopInitialHref = '';
  let linkPopInitialNewTab = false;
  let altPopInitial = '';

  // Client DOM undo/redo stack paired 1:1 with server EditUndoStack
  const clientUndoStack = [];
  const clientRedoStack = [];

  // Elements attached to chat (numbered markers, Edit mode only) + chip-hover highlight
  let pins = [];
  let flashKey = null;
  const knownEls = new Map();

  const SVG = {
    parentUp: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>',
    backLeft: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
    chevronRight: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
    typeAa: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/></svg>',
    pencil: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    sliders: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" x2="10" y1="7" y2="7"/><line x1="14" x2="20" y1="7" y2="7"/><circle cx="12" cy="7" r="2"/><line x1="4" x2="8" y1="17" y2="17"/><line x1="12" x2="20" y1="17" y2="17"/><circle cx="10" cy="17" r="2"/></svg>',
    more: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/><circle cx="5" cy="12" r="1.2"/></svg>',
    plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    sparkle: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.1 6.4L20.5 10.5l-6.4 2.1L12 19l-2.1-6.4L3.5 10.5l6.4-2.1L12 2z"/></svg>',
    close: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    bold: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/></svg>',
    italic: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" x2="10" y1="4" y2="4"/><line x1="14" x2="5" y1="20" y2="20"/><line x1="15" x2="9" y1="4" y2="20"/></svg>',
    underline: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4v6a6 6 0 0 0 12 0V4"/><line x1="4" x2="20" y1="20" y2="20"/></svg>',
    strike: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><line x1="4" x2="20" y1="12" y2="12"/></svg>',
    code: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    link: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
    image: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
    upload: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>',
    copy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    moveUp: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>',
    moveDown: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>',
    trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
    alignLeft: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="18" y2="18"/></svg>',
    alignCenter: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>',
    alignRight: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="6" y1="18" x2="21" y2="18"/></svg>',
    spacingV: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18"/><path d="m8 7 4-4 4 4"/><path d="m8 17 4 4 4-4"/></svg>',
    lock: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  };

  const cursorStyle = document.createElement('style');
  cursorStyle.id = '__halley-edit-cursor';
  (document.head || document.documentElement).appendChild(cursorStyle);
  function syncCursorStyle() {
    if (mode === 'edit' && !readOnly) {
      cursorStyle.textContent = 'body { cursor: pointer; } [contenteditable="true"] { outline: none !important; } [contenteditable="true"], [contenteditable="true"] * { cursor: text !important; }';
    } else {
      cursorStyle.textContent = '';
    }
  }

  const host = document.createElement('div');
  host.id = '__halley-bridge-host';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;isolation:isolate;';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = [
    '<style>',
    '* { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }',
    '.sel-box { position: fixed; pointer-events: none; display: none; border: 2px solid #71717A; border-radius: 6px; box-shadow: 0 0 0 1px rgba(11,13,16,0.68), inset 0 0 0 1px rgba(11,13,16,0.20); }',
    '.sel-box.editable { border-color: #F59E0B; }',
    '.sel-box.editing { border-color: #2563EB; background: rgba(37,99,235,0.04); }',
    '.flash-box { position: fixed; pointer-events: none; display: none; border: 2px solid #F59E0B; background: rgba(245,158,11,0.12); border-radius: 6px; }',
    '.pin-box { position: fixed; pointer-events: none; border: 1px solid rgba(245,158,11,0.50); border-radius: 4px; }',
    '.pin-badge { position: absolute; top: -9px; left: -9px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: #D97706; color: #fff; font-size: 10px; font-weight: 700; display: flex; align-items: center; justify-content: center; box-shadow: 0 0 0 2px #fff; }',
    '.toolbar { position: fixed; display: none; pointer-events: auto; align-items: center; gap: 2px; height: 36px; padding: 4px; background-color: rgb(24,24,27); opacity: 1; border: 1px solid rgba(255,255,255,0.16); border-radius: 9px; box-shadow: 0 0 0 1px rgba(11,13,16,0.78), 0 10px 24px -4px rgba(11,13,16,0.22), 0 3px 8px -2px rgba(11,13,16,0.12); color: #F4F4F5; max-width: calc(100vw - 16px); user-select: none; }',
    '.toolbar.open { display: inline-flex; }',
    '.bar-row { display: inline-flex; align-items: center; gap: 2px; width: 100%; }',
    '.sep { width: 1px; height: 16px; background: rgba(255,255,255,0.13); margin: 0 3px; flex-shrink: 0; }',
    '.label { display: inline-flex; align-items: center; gap: 6px; padding: 0 4px 0 7px; height: 28px; font-size: 12px; font-weight: 600; color: #FAFAF9; letter-spacing: -0.01em; white-space: nowrap; }',
    '.ctx-pill { display: inline-flex; align-items: center; font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 999px; background: #27272A; border: 1px solid rgba(255,255,255,0.12); color: #D4D4D8; }',
    '.ctx-pill.warn { background: rgba(245,158,11,0.16); color: #FCD34D; border-color: rgba(245,158,11,0.34); }',
    '.btn { height: 28px; border: 1px solid transparent; background: transparent; color: #E4E4E7; font-size: 12px; font-weight: 500; padding: 0 8px; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px; white-space: nowrap; flex-shrink: 0; }',
    '.btn:hover:not(:disabled) { background: #27272A; color: #FFFFFF; }',
    '.btn:disabled { opacity: 0.35; cursor: default; }',
    '.btn.icon-only { width: 28px; padding: 0; }',
    '.btn.muted { color: #A1A1AA; }',
    '.btn.muted:hover:not(:disabled) { color: #F4F4F5; }',
    '.btn.open, .btn.active { background: #2E2E34; border-color: rgba(255,255,255,0.18); color: #FFFFFF; }',
    '.btn.ask { border-color: rgba(245,158,11,0.38); background: rgba(245,158,11,0.13); color: #FEF3C7; font-weight: 600; padding: 0 9px; }',
    '.btn.ask svg { color: #FBBF24; }',
    '.btn.ask:hover { background: rgba(245,158,11,0.22); color: #FFFFFF; }',
    '.btn.light-primary { background: #F4F4F5; border-color: #F4F4F5; color: #18181B; font-weight: 700; padding: 0 12px; }',
    '.btn.light-primary:hover { background: #FFFFFF; color: #09090B; }',
    '.btn.close { width: 28px; padding: 0; color: #A1A1AA; }',
    '.btn.close:hover { background: #27272A; color: #FFFFFF; }',
    '.hidden { display: none !important; }',
    '.parent-txt { display: none; }',
    '.toolbar:not(.touch) { flex-wrap: nowrap; white-space: nowrap; }',
    '.toolbar:not(.touch) .parent-btn { width: 28px; padding: 0; }',
    '.toolbar:not(.touch) .touch-top-row, .toolbar:not(.touch) .touch-bot-row, .toolbar:not(.touch) .fmt-wrap, .toolbar:not(.touch) .desktop-close-slot { display: inline-flex; align-items: center; gap: 2px; width: auto; }',
    '.block-tools, .fmt-tools { display: inline-flex; align-items: center; gap: 2px; }',
    '.toolbar.format-view .id-wrap, .toolbar.format-view .block-tools { display: none !important; }',
    '.toolbar:not(.format-view) .fmt-wrap { display: none !important; }',
    '.toolbar:not(.touch) .touch-only, .popover:not(.touch) .touch-only { display: none !important; }',

    /* Mobile touchLayout (360-430px) Floating Detached Concentric Dock & Keyboard Accessory Bar */
    '.toolbar.touch { left: 12px; right: 12px; top: auto !important; width: auto; max-width: calc(100vw - 24px); height: auto; border-radius: 22px; border: 1px solid rgba(255,255,255,0.18); padding: 2px 10px 10px; flex-direction: column; align-items: stretch; gap: 8px; box-shadow: 0 0 0 1px rgba(0,0,0,0.55), 0 14px 36px rgba(0,0,0,0.48), 0 4px 12px rgba(0,0,0,0.28); }',
    '.toolbar.touch .sep { display: none; }',
    '.toolbar.touch .touch-top-row { display: flex; align-items: center; justify-content: space-between; width: 100%; height: 44px; padding: 0 0 0 4px; gap: 6px; border-bottom: 1px solid rgba(255,255,255,0.08); }',
    '.toolbar.touch .label { padding: 0; height: auto; font-size: 12.5px; color: #F4F4F5; min-width: 0; overflow: hidden; }',
    '.toolbar.touch .label > span:first-child { overflow: hidden; text-overflow: ellipsis; }',
    '.toolbar.touch .ctx-pill { border: none; font-size: 10px; padding: 2px 7px; background: rgba(255,255,255,0.11); color: #E4E4E7; flex-shrink: 0; }',
    '.toolbar.touch .ctx-pill.warn { background: rgba(245,158,11,0.18); color: #FCD34D; }',
    '.toolbar.touch .touch-nav-group { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; margin-right: -4px; }',
    '.toolbar.touch .touch-nav-sep { width: 1px; height: 16px; background: rgba(255,255,255,0.14); margin: 0 2px; flex-shrink: 0; }',
    '.toolbar.touch .parent-btn, .toolbar.touch .btn.close { min-height: 44px; height: 44px; border: none; background: transparent; color: #D4D4D8; border-radius: 10px; font-size: 12px; font-weight: 600; }',
    '.toolbar.touch .parent-btn { padding: 0 10px; }',
    '.toolbar.touch .btn.close { width: 44px; padding: 0; }',
    '.toolbar.touch .parent-btn:hover:not(:disabled), .toolbar.touch .btn.close:hover { background: rgba(255,255,255,0.08); color: #FFFFFF; }',
    '.toolbar.touch .parent-txt { display: inline; }',
    '.toolbar.touch .desktop-only { display: none !important; }',
    '.toolbar.touch .touch-bot-row { display: flex; align-items: center; gap: 6px; width: 100%; }',
    '.toolbar.touch .block-tools { display: contents; }',
    '.toolbar.touch .touch-bot-row .btn { min-height: 44px; height: 44px; padding: 0 11px; font-size: 12.5px; font-weight: 600; border-radius: 12px; border: 1px solid rgba(255,255,255,0.10); background: #27272A; color: #F4F4F5; gap: 6px; }',
    '.toolbar.touch .touch-bot-row .btn.icon-only { width: 44px; padding: 0; }',
    '.toolbar.touch .touch-bot-row .btn.open, .toolbar.touch .touch-bot-row .btn.active { background: #2E2E34; border-color: rgba(255,255,255,0.28); color: #FFFFFF; }',
    '.toolbar.touch .touch-bot-row .btn.light-primary, .toolbar.touch .touch-bot-row .btn.touch-primary { flex: 1 1 auto; min-width: 0; background: #FAFAF9; border-color: #FAFAF9; color: #18181B; font-weight: 700; padding: 0 12px; }',
    '.toolbar.touch .touch-bot-row .btn.ask { background: rgba(245,158,11,0.15); border-color: rgba(245,158,11,0.40); color: #FDE68A; padding: 0 11px; margin-left: auto; }',
    '.toolbar.touch .touch-bot-row .btn.ask.touch-primary-ask { flex: 1 1 auto; min-width: 0; margin-left: 0; background: #F59E0B; border-color: #F59E0B; color: #18181B; font-weight: 700; }',
    '.toolbar.touch .touch-bot-row .btn.ask.touch-primary-ask svg { color: #18181B; }',
    '.toolbar.touch:not(.can-edit) .edit-btn { display: none !important; }',
    '.toolbar.touch:not(.editing) .done-btn { display: none !important; }',
    '.toolbar.touch:not(.editing) .touch-kb-sep { display: none !important; }',
    '.toolbar.touch:not(.editing):not(.format-view) .fmt-wrap { display: none !important; }',
    '.toolbar.touch.format-view:not(.editing) { padding: 6px 10px; gap: 0; }',
    '.toolbar.touch.format-view:not(.editing) .touch-top-row, .toolbar.touch.format-view:not(.editing) .block-tools, .toolbar.touch.format-view:not(.editing) .ask, .toolbar.touch.format-view:not(.editing) .edit-btn { display: none !important; }',
    '.toolbar.touch.format-view:not(.editing) .fmt-wrap { display: flex !important; flex: 1 1 auto; min-width: 0; align-items: center; gap: 4px; overflow-x: auto; scrollbar-width: none; }',
    '.toolbar.touch.format-view:not(.editing) button.fmt-back { display: inline-flex !important; min-height: 36px; height: 36px; padding: 0 8px; border-radius: 10px; font-size: 12px; flex-shrink: 0; }',
    '.toolbar.touch.format-view:not(.editing) .sep.fmt-back { display: inline-block !important; width: 1px; height: 20px; background: rgba(255,255,255,0.14); margin: 0 2px; flex-shrink: 0; }',
    '.toolbar.touch.format-view:not(.editing) .fmt-tools { gap: 2px; }',
    '.toolbar.touch.format-view:not(.editing) .fmt-tools .btn { width: 36px; min-height: 36px; height: 36px; padding: 0; border: none; background: transparent; border-radius: 9px; color: #E4E4E7; }',
    '.toolbar.touch.format-view:not(.editing) .fmt-tools .btn.active { background: #3F3F46; color: #FFFFFF; }',
    '.toolbar.touch.format-view:not(.editing) .fmt-tools button[data-cmd="code"] { display: none; }',
    '.toolbar.touch.editing { left: 0 !important; right: 0 !important; max-width: 100%; border-radius: 0; border-left: none; border-right: none; border-bottom: none; border-top: 1px solid rgba(255,255,255,0.16); padding: 6px 10px; gap: 0; box-shadow: 0 -6px 20px rgba(0,0,0,0.35); }',
    '.toolbar.touch.editing .touch-top-row, .toolbar.touch.editing .block-tools, .toolbar.touch.editing .ask, .toolbar.touch.editing .edit-btn { display: none !important; }',
    '.toolbar.touch.editing .fmt-wrap { display: flex !important; flex: 1 1 auto; min-width: 0; align-items: center; overflow-x: auto; scrollbar-width: none; }',
    '.toolbar.touch.editing .fmt-tools { gap: 2px; }',
    '.toolbar.touch.editing .fmt-tools .btn { width: 44px; min-height: 42px; height: 42px; padding: 0; border: none; background: transparent; border-radius: 10px; color: #E4E4E7; }',
    '.toolbar.touch.editing .fmt-tools .btn.active { background: #3F3F46; color: #FFFFFF; }',
    '.toolbar.touch.editing .fmt-tools button[data-cmd="code"] { display: none; }',
    '.toolbar.touch.editing .touch-kb-sep { display: inline-block; width: 1px; height: 22px; background: rgba(255,255,255,0.14); flex-shrink: 0; }',
    '.toolbar.touch.editing .done-btn { flex: 0 0 auto; min-height: 42px; height: 42px; padding: 0 16px; border-radius: 12px; font-size: 13px; }',
    '.toolbar.touch.editing .fmt-back { display: none !important; }',

    /* 100% Opaque Dark Popovers */
    '.popover { position: fixed; display: none; pointer-events: auto; width: 296px; background-color: rgb(24,24,27); opacity: 1; border: 1px solid rgba(255,255,255,0.16); border-radius: 10px; padding: 10px; box-shadow: 0 0 0 1px rgba(11,13,16,0.78), 0 12px 28px -4px rgba(11,13,16,0.24), 0 4px 10px -2px rgba(11,13,16,0.12); color: #F4F4F5; user-select: none; }',
    '.popover.open { display: block; }',
    '.popover.menu-pop { width: 244px; padding: 5px; }',
    '.popover.wide { width: 316px; }',
    '.popover.touch { left: 12px; right: 12px; top: auto !important; width: auto; max-width: calc(100vw - 24px); max-height: 60dvh; overflow-y: auto; border-radius: 22px; border: 1px solid rgba(255,255,255,0.18); padding: 4px 12px 12px; box-shadow: 0 0 0 1px rgba(0,0,0,0.55), 0 18px 44px rgba(0,0,0,0.55); }',
    '.popover.touch.kb-open { left: 0 !important; right: 0 !important; max-width: 100%; border-radius: 18px 18px 0 0; border-left: none; border-right: none; border-bottom: none; padding: 8px 12px 12px; }',
    '.pop-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }',
    '.popover.touch .pop-head { min-height: 44px; padding: 0 0 0 4px; border-bottom: 1px solid rgba(255,255,255,0.08); margin-bottom: 10px; }',
    '.pop-title { font-size: 11.5px; font-weight: 600; color: #A1A1AA; letter-spacing: 0.01em; margin: 0 0 6px; }',
    '.pop-head .pop-title { margin: 0; font-size: 12.5px; color: #F4F4F5; font-weight: 700; }',
    '.popover.touch .pop-head .pop-title { font-size: 13px; }',
    '.pop-ctx-prefix { color: #A1A1AA; font-weight: 500; }',
    '.pop-close { display: none; min-height: 44px; padding: 0 12px; margin-right: -4px; border: none; background: transparent; color: #FDE68A; font-size: 13px; font-weight: 700; border-radius: 10px; align-items: center; justify-content: center; cursor: pointer; }',
    '.popover.touch .pop-close { display: inline-flex; }',
    '.pop-ctx-note { font-size: 11px; color: #A1A1AA; padding: 5px 9px 6px; border-bottom: 1px solid #27272A; margin-bottom: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '.loop-card { font-size: 11.5px; line-height: 1.45; color: #D4D4D8; background: #222226; border: 1px solid rgba(255,255,255,0.08); border-radius: 7px; padding: 8px 10px; margin-bottom: 8px; }',
    '.loop-card strong { color: #FCD34D; font-weight: 600; display: block; margin-bottom: 2px; }',
    '.pop-input { width: 100%; height: 34px; background: #09090B; border: 1px solid #3F3F46; border-radius: 6px; padding: 0 9px; font-size: 12.5px; color: #FAFAF9; outline: none; }',
    '.popover.touch .pop-input { height: 42px; font-size: 16px; padding: 0 12px; border-radius: 12px; }',
    '.pop-input:focus { border-color: #F59E0B; }',
    '.pop-check { display: flex; align-items: center; gap: 7px; font-size: 12px; color: #D4D4D8; margin-top: 8px; cursor: pointer; }',
    '.route-list { max-height: 156px; overflow-y: auto; margin-top: 8px; padding-top: 6px; border-top: 1px solid #27272A; }',
    '.route-item { width: 100%; text-align: left; border: none; background: transparent; padding: 6px 8px; border-radius: 6px; font-size: 12px; font-weight: 500; color: #E4E4E7; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
    '.popover.touch .route-item { min-height: 44px; font-size: 14px; border-radius: 10px; }',
    '.route-item:hover { background: #27272A; color: #FFFFFF; }',
    '.route-slug { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #A1A1AA; flex-shrink: 0; }',
    '.pop-actions { display: flex; justify-content: space-between; align-items: center; margin-top: 8px; padding-top: 8px; border-top: 1px solid #27272A; gap: 6px; }',
    '.popover.touch .pop-actions .btn { min-height: 42px; height: 42px; border-radius: 12px; padding: 0 14px; }',
    '.menu-item { width: 100%; min-height: 32px; text-align: left; border: none; background: transparent; padding: 6px 9px; border-radius: 6px; font-size: 12.5px; font-weight: 500; color: #F4F4F5; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 10px; }',
    '.popover.touch .menu-item { min-height: 46px; font-size: 13.5px; padding: 0 8px; border-radius: 12px; }',
    '.menu-left { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }',
    '.popover.touch .menu-left { gap: 10px; }',
    '.menu-right { display: inline-flex; align-items: center; gap: 4px; min-width: 0; color: #A1A1AA; font-size: 12px; }',
    '.alt-preview { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 135px; }',
    '.alt-preview.missing { color: #FCD34D; font-weight: 600; }',
    '.menu-item:hover:not(:disabled) { background: #27272A; }',
    '.menu-item:disabled { opacity: 0.40; cursor: default; }',
    '.menu-item.danger { color: #FCA5A5; }',
    '.menu-item.danger:hover:not(:disabled) { background: rgba(239,68,68,0.14); color: #FECACA; }',
    '.menu-item.danger:disabled { opacity: 1; cursor: not-allowed; color: #FCA5A5; }',
    '.menu-item.danger:disabled .menu-left { opacity: 0.72; }',
    '.reason-tag { font-size: 11px; font-weight: 500; color: #A1A1AA; }',
    '.kbd { font-size: 11px; color: #A1A1AA; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }',
    '.popover.touch .kbd { display: none; }',
    '.menu-sep { height: 1px; background: #27272A; margin: 4px 3px; }',
    '.popover.touch .menu-sep { background: rgba(255,255,255,0.08); margin: 3px 4px; }',
    '.popover.touch .move-group { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 4px 0; }',
    '.popover.touch .move-group .menu-item { justify-content: center; min-height: 44px; background: #242429; border-radius: 12px; font-weight: 600; font-size: 13px; }',
    '.popover.touch .move-group .menu-item:hover:not(:disabled) { background: #2E2E35; }',
    '.style-group { margin-bottom: 11px; }',
    '.style-group:last-child { margin-bottom: 0; }',
    '.popover.touch .style-group { margin-bottom: 10px; }',
    '.style-grab { display: none; width: 36px; height: 4px; border-radius: 999px; background: rgba(255,255,255,0.20); margin: 2px auto 6px; }',
    '.popover.touch:not(.kb-open) .style-grab { display: block; }',
    '.style-head-actions { display: inline-flex; align-items: center; gap: 14px; }',
    '.style-reset-btn { border: none; background: transparent; color: #A1A1AA; font-size: 12px; font-weight: 500; padding: 4px 2px; cursor: pointer; }',
    '.style-reset-btn:hover { color: #F4F4F5; }',
    '.popover.touch .style-reset-btn { min-height: 36px; padding: 0 6px; font-size: 13px; }',
    '.style-done-btn { border: none; background: #F4F4F5; color: #18181B; font-size: 12px; font-weight: 600; padding: 5px 12px; border-radius: 8px; cursor: pointer; }',
    '.style-done-btn:hover { background: #FFFFFF; }',
    '.popover.touch .style-done-btn { min-height: 36px; padding: 0 14px; border-radius: 10px; font-size: 13px; }',
    '.style-back-btn { display: inline-flex; align-items: center; gap: 5px; border: none; background: transparent; color: #FAFAFA; font-size: 13px; font-weight: 700; padding: 0; cursor: pointer; }',
    '.style-back-btn:hover { color: #FFFFFF; }',
    '.seg-row { display: flex; gap: 3px; background: #09090B; padding: 3px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.09); flex-wrap: wrap; }',
    '.popover.touch .seg-row { background: #111114; border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 2px; flex-wrap: nowrap; }',
    '.popover.touch [data-sg="focal"] .seg-row { flex-wrap: wrap; }',
    '.seg-btn { flex: 1 1 auto; min-width: 0; height: 28px; border: 1px solid transparent; background: transparent; color: #A1A1AA; font-size: 11.5px; font-weight: 600; padding: 0 6px; border-radius: 7px; cursor: pointer; text-align: center; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; }',
    '.popover.touch .seg-btn { height: 36px; font-size: 12px; border: none; border-radius: 8px; }',
    '.seg-btn:hover:not(:disabled) { color: #F4F4F5; }',
    '.seg-btn:disabled { opacity: 0.42; cursor: not-allowed; }',
    '.seg-btn.active { background: #27272A; border-color: rgba(255,255,255,0.16); color: #FFFFFF; }',
    '.popover.touch .seg-btn.active { background: #2E313B; border: none; box-shadow: 0 1px 4px rgba(0,0,0,0.4); }',
    '.style-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }',
    '.style-sec-lbl { font-size: 11px; font-weight: 600; color: #A1A1AA; letter-spacing: 0.02em; display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }',
    '.style-sec-val { font-size: 11.5px; font-weight: 500; color: #E4E4E7; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: right; min-width: 0; }',
    '.style-sec-val.warn { color: #FBBF24; }',
    '.font-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }',
    '.font-cards.two-col { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
    '.font-cards.one-col { grid-template-columns: 1fr; }',
    '.font-rail-wrap { position: relative; overflow: hidden; border-radius: 10px; }',
    '.font-rail { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; scroll-snap-type: x proximity; padding-right: 20px; }',
    '.font-rail::-webkit-scrollbar { display: none; }',
    '.font-rail .font-card { flex: 0 0 82px; scroll-snap-align: start; }',
    '.font-rail-fade { position: absolute; top: 0; right: 0; bottom: 0; width: 30px; background: linear-gradient(90deg, rgba(24,24,27,0), rgba(24,24,27,0.92) 95%); pointer-events: none; }',
    '.font-card { background: #111114; border: 1px solid rgba(255,255,255,0.09); border-radius: 10px; padding: 8px 6px 7px; text-align: center; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 2px; min-width: 0; color: #F4F4F5; }',
    '.popover.touch .font-card { padding: 7px 6px; min-height: 48px; }',
    '.font-card:hover:not(:disabled) { border-color: rgba(255,255,255,0.24); background: #1C1C20; }',
    '.font-card.active { background: #27272A; border-color: rgba(255,255,255,0.40); box-shadow: inset 0 1px 0 rgba(255,255,255,0.08); }',
    '.font-card:disabled { opacity: 0.42; cursor: not-allowed; }',
    '.font-aa { font-size: 20px; line-height: 1.1; color: #F4F4F5; height: 22px; display: inline-flex; align-items: center; justify-content: center; }',
    '.font-name { font-size: 10.5px; color: #A1A1AA; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; display: block; }',
    '.font-card.active .font-name { color: #FFFFFF; font-weight: 600; }',
    '.font-dd-btn { width: 100%; height: 36px; background: #111114; border: 1px solid rgba(255,255,255,0.10); border-radius: 10px; padding: 0 11px; display: flex; align-items: center; justify-content: space-between; gap: 8px; color: #FAFAFA; cursor: pointer; }',
    '.popover.touch .font-dd-btn { height: 44px; }',
    '.font-dd-btn:hover { border-color: rgba(255,255,255,0.24); }',
    '.font-dd-left { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }',
    '.font-dd-aa { font-size: 15px; color: #A1A1AA; flex-shrink: 0; }',
    '.font-dd-lbl { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '.size-stepper { display: flex; align-items: center; background: #111114; border: 1px solid rgba(255,255,255,0.10); border-radius: 10px; height: 36px; overflow: hidden; }',
    '.popover.touch .size-stepper { height: 44px; }',
    '.step-btn { width: 38px; height: 100%; border: none; background: transparent; color: #E4E4E7; font-size: 16px; font-weight: 500; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; }',
    '.popover.touch .step-btn { width: 48px; font-size: 18px; }',
    '.step-btn:hover:not(:disabled) { background: #27272A; color: #FFFFFF; }',
    '.step-btn:disabled { opacity: 0.32; cursor: not-allowed; }',
    '.step-btn.step-dec { border-right: 1px solid rgba(255,255,255,0.07); }',
    '.step-btn.step-inc { border-left: 1px solid rgba(255,255,255,0.07); }',
    '.step-mid { flex: 1; min-width: 0; height: 100%; border: none; background: transparent; color: #FAFAFA; font-size: 12.5px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 8px; cursor: pointer; }',
    '.step-mid:hover { background: rgba(255,255,255,0.04); }',
    '.step-mid.custom { font-style: italic; color: #D4D4D8; font-weight: 500; }',
    '.step-mid-lbl { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '.step-px { font-size: 10.5px; font-weight: 500; color: #71717A; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-style: normal; flex-shrink: 0; }',
    '.step-chev { font-size: 10px; color: #71717A; flex-shrink: 0; }',
    '.swatch-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; justify-items: center; padding: 2px 0; }',
    '.swatch-hit { width: 34px; height: 34px; border: none; background: transparent; padding: 0; display: inline-flex; align-items: center; justify-content: center; position: relative; cursor: pointer; border-radius: 999px; }',
    '.popover.touch .swatch-hit { width: 44px; height: 40px; }',
    '.swatch-hit:disabled { opacity: 0.42; cursor: not-allowed; }',
    '.swatch-circle { width: 26px; height: 26px; border-radius: 999px; box-shadow: inset 0 0 0 1px rgba(255,255,255,0.24); position: relative; display: inline-flex; align-items: center; justify-content: center; transition: transform 110ms ease; }',
    '.popover.touch .swatch-circle { width: 32px; height: 32px; }',
    '.swatch-hit:hover:not(:disabled) .swatch-circle { transform: scale(1.08); }',
    '.swatch-circle.default { background: #111114; box-shadow: inset 0 0 0 1.5px rgba(255,255,255,0.28); }',
    '.swatch-circle.default::after { content: ""; width: 18px; height: 1.5px; background: #A1A1AA; transform: rotate(-45deg); border-radius: 2px; }',
    '.swatch-hit.active .swatch-circle { box-shadow: inset 0 0 0 1px rgba(255,255,255,0.28), 0 0 0 2px #18181B, 0 0 0 3.5px #FFFFFF; }',
    '.swatch-warn-dot { position: absolute; right: 1px; bottom: 1px; width: 7px; height: 7px; border-radius: 999px; background: #F59E0B; box-shadow: 0 0 0 2px #18181B; pointer-events: none; }',
    '.popover.touch .swatch-warn-dot { right: 3px; bottom: 1px; width: 8px; height: 8px; }',
    '.style-layout-row { display: grid; grid-template-columns: 44% 1fr; gap: 8px; }',
    '.style-layout-row.single-col { grid-template-columns: 1fr; }',
    '.style-layout-col { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
    '.style-locked-row { height: 36px; background: rgba(255,255,255,0.03); border: 1px dashed rgba(255,255,255,0.14); border-radius: 10px; padding: 0 10px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
    '.popover.touch .style-locked-row { height: 42px; }',
    '.style-locked-left { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: #A1A1AA; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '.style-ask-mini { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; color: #FDE68A; background: rgba(245,158,11,0.14); border: 1px solid rgba(245,158,11,0.34); border-radius: 999px; padding: 3px 9px; white-space: nowrap; cursor: pointer; flex-shrink: 0; }',
    '.style-ask-mini:hover { background: rgba(245,158,11,0.24); }',
    '.style-drill-wrap { position: relative; }',
    '.style-drill-list { display: flex; flex-direction: column; gap: 2px; max-height: 214px; overflow-y: auto; padding-bottom: 18px; }',
    '.style-drill-fade { position: absolute; left: 0; right: 0; bottom: 0; height: 24px; background: linear-gradient(180deg, rgba(24,24,27,0), #18181B 92%); pointer-events: none; }',
    '.style-drill-row { width: 100%; border: none; background: transparent; color: #F4F4F5; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 9px; border-radius: 8px; cursor: pointer; text-align: left; }',
    '.popover.touch .style-drill-row { min-height: 42px; padding: 8px 10px; }',
    '.style-drill-row:hover { background: rgba(255,255,255,0.06); }',
    '.style-drill-row.active { background: #27272A; }',
    '.style-drill-left { display: flex; align-items: baseline; gap: 8px; min-width: 0; }',
    '.style-drill-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '.style-drill-meta { font-size: 10.5px; color: #71717A; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; flex-shrink: 0; }',
    '.style-drill-check { color: #F59E0B; display: inline-flex; flex-shrink: 0; }',
    '.upload-btn { width: 100%; height: 34px; border: none; border-radius: 7px; background: #F4F4F5; color: #18181B; font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer; margin-bottom: 8px; }',
    '.popover.touch .upload-btn { height: 42px; font-size: 13.5px; border-radius: 12px; }',
    '.upload-btn:hover { background: #FFFFFF; }',
    '.img-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; max-height: 204px; overflow-y: auto; margin-top: 8px; }',
    '.img-tile { border: 1px solid rgba(255,255,255,0.10); border-radius: 6px; overflow: hidden; background: #222226; cursor: pointer; padding: 0; text-align: left; display: flex; flex-direction: column; }',
    '.img-tile:hover { border-color: #F59E0B; }',
    '.img-tile img { width: 100%; height: 54px; object-fit: cover; display: block; background: #18181B; }',
    '.img-tile span { font-size: 10.5px; color: #D4D4D8; padding: 4px 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; }',
    '.offer-box { position: fixed; pointer-events: none; display: none; border: 1.5px dashed #F59E0B; border-radius: 8px; box-shadow: 0 0 0 1px rgba(11,13,16,0.30); }',
    '.offer { position: fixed; display: none; pointer-events: auto; align-items: center; gap: 4px; height: 38px; padding: 4px 4px 4px 12px; background-color: rgb(24,24,27); border: 1px solid rgba(255,255,255,0.16); border-radius: 10px; box-shadow: 0 0 0 1px rgba(11,13,16,0.78), 0 10px 24px -4px rgba(11,13,16,0.30), 0 3px 8px -2px rgba(11,13,16,0.16); color: #F4F4F5; font-size: 12.5px; font-weight: 500; white-space: nowrap; max-width: calc(100vw - 16px); user-select: none; }',
    '.offer.open { display: inline-flex; }',
    '.offer-q { margin-right: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
    '.offer.touch { left: 12px; right: 12px; top: auto !important; height: auto; flex-wrap: wrap; gap: 8px 6px; padding: 6px 10px 10px; border-radius: 22px; border: 1px solid rgba(255,255,255,0.18); max-width: calc(100vw - 24px); box-shadow: 0 0 0 1px rgba(0,0,0,0.55), 0 14px 36px rgba(0,0,0,0.48), 0 4px 12px rgba(0,0,0,0.28); }',
    '.offer.touch .offer-q { order: 0; flex: 1 1 calc(100% - 60px); margin: 0 0 0 4px; font-size: 13.5px; font-weight: 600; }',
    '.offer.touch .btn.close { order: 1; width: 44px; height: 44px; margin-right: -4px; border-radius: 10px; }',
    '.offer.touch .btn[data-offer="edit"], .offer.touch .btn[data-offer="ask"] { order: 2; flex: 1 1 40%; min-width: 0; min-height: 44px; height: 44px; font-size: 13px; font-weight: 700; border-radius: 12px; gap: 6px; }',
    '.toast { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); background-color: rgb(24,24,27); border: 1px solid rgba(255,255,255,0.16); color: #FAFAF9; font-size: 12px; font-weight: 500; padding: 7px 14px; border-radius: 999px; box-shadow: 0 10px 24px rgba(0,0,0,0.32); opacity: 0; transition: opacity 150ms ease; pointer-events: none; display: inline-flex; align-items: center; gap: 10px; }',
    '.toast.visible { opacity: 1; pointer-events: auto; }',
    '.toast-undo { border: 1px solid rgba(245,158,11,0.40); background: rgba(245,158,11,0.16); color: #FCD34D; font-size: 11px; font-weight: 700; padding: 2px 9px; border-radius: 999px; cursor: pointer; display: none; }',
    '.toast-undo:hover { background: rgba(245,158,11,0.26); }',
    '.toast.has-undo .toast-undo { display: inline-block; }',
    ':host(.capture-hide) .sel-box, :host(.capture-hide) .flash-box, :host(.capture-hide) .toolbar, :host(.capture-hide) .popover, :host(.capture-hide) .toast, :host(.capture-hide) .offer-box, :host(.capture-hide) .offer { visibility: hidden !important; }',
    '</style>',

    '<div class="sel-box"></div>',
    '<div class="flash-box"></div>',
    '<div class="offer-box"></div>',
    '<div class="pins"></div>',

    '<div class="toolbar" role="toolbar" aria-label="Selected element">',
    '  <div class="touch-top-row id-wrap">',
    '    <span class="label"></span>',
    '    <span class="touch-nav-group" style="display:inline-flex;align-items:center;gap:2px;">',
    '      <button type="button" class="btn parent-btn muted" data-act="parent" title="Select parent">' + SVG.parentUp + '<span class="parent-txt">Parent</span></button>',
    '      <span class="touch-nav-sep touch-only"></span>',
    '      <button type="button" class="btn close touch-only-close" data-act="close" title="Close selection (Esc)" aria-label="Close selection">' + SVG.close + '</button>',
    '    </span>',
    '  </div>',
    '  <div class="touch-bot-row">',
    '    <div class="fmt-wrap">',
    '      <button type="button" class="btn muted fmt-back" data-act="format-back" title="Back to block tools">' + SVG.backLeft + '<span class="fmt-back-lbl"></span></button>',
    '      <span class="sep fmt-back"></span>',
    '      <span class="fmt fmt-tools">',
    '        <button type="button" class="btn icon-only" data-cmd="bold" title="Bold (Cmd+B)">' + SVG.bold + '</button>',
    '        <button type="button" class="btn icon-only" data-cmd="italic" title="Italic (Cmd+I)">' + SVG.italic + '</button>',
    '        <button type="button" class="btn icon-only" data-cmd="underline" title="Underline (Cmd+U)">' + SVG.underline + '</button>',
    '        <button type="button" class="btn icon-only" data-cmd="strike" title="Strikethrough">' + SVG.strike + '</button>',
    '        <button type="button" class="btn icon-only" data-cmd="code" title="Inline code">' + SVG.code + '</button>',
    '        <button type="button" class="btn icon-only hidden" data-cmd="inline-style" title="Font, size &amp; color" aria-label="Font, size &amp; color">' + SVG.typeAa + '</button>',
    '        <span class="sep desktop-only"></span>',
    '        <button type="button" class="btn" data-cmd="link" title="Add or edit link (Cmd+K)">' + SVG.link + '<span class="desktop-only">Link</span></button>',
    '      </span>',
    '    </div>',
    '    <button type="button" class="btn light-primary touch-only edit-btn" data-act="edit" title="Edit text">' + SVG.pencil + '<span>Edit text</span></button>',
    '    <div class="block-tools">',
    '      <span class="sep ctx-sep"></span>',
    '      <button type="button" class="btn hidden" data-act="format" title="Text formatting">' + SVG.typeAa + '<span>Format</span></button>',
    '      <button type="button" class="btn hidden" data-act="link-el" title="Edit link destination">' + SVG.link + '<span class="link-el-lbl">Edit link</span></button>',
    '      <button type="button" class="btn hidden" data-act="img-replace" title="Replace photo">' + SVG.image + '<span>Replace</span></button>',
    '      <button type="button" class="btn hidden" data-act="img-alt" title="Edit image alt text"><span>Alt text</span></button>',
    '      <button type="button" class="btn hidden" data-act="style" title="Typography, alignment, photo focus &amp; spacing" aria-label="Style">' + SVG.sliders + '<span class="style-lbl">Style</span></button>',
    '      <button type="button" class="btn icon-only hidden" data-act="more" title="Block actions" aria-label="Block actions">' + SVG.more + '</button>',
    '    </div>',
    '    <span class="sep desktop-only"></span>',
    '    <button type="button" class="btn ask" data-act="ask" title="Ask AI about this">' + SVG.sparkle + '<span class="ask-lbl">Ask AI</span></button>',
    '    <span class="touch-kb-sep touch-only"></span>',
    '    <button type="button" class="btn light-primary touch-only done-btn" data-act="done" title="Finish editing">Done</button>',
    '    <span class="desktop-close-slot"></span>',
    '  </div>',
    '</div>',

    '<div class="popover link-pop">',
    '  <div class="pop-head"><div class="pop-title link-pop-title">Page or URL</div><button type="button" class="pop-close" data-pop-close="1" aria-label="Done">Done</button></div>',
    '  <input class="pop-input link-input" type="text" placeholder="Search pages or paste https://…" />',
    '  <label class="pop-check"><input type="checkbox" class="link-newtab" style="accent-color:#F59E0B;" /> Open in new tab</label>',
    '  <div class="route-list"></div>',
    '  <div class="pop-actions">',
    '    <button type="button" class="btn" data-link="remove" style="color:#FCA5A5;">Remove link</button>',
    '    <button type="button" class="btn light-primary" data-link="apply" style="margin-left:auto;">Apply</button>',
    '  </div>',
    '</div>',

    '<div class="popover wide img-pop">',
    '  <div class="pop-head"><div class="pop-title img-pop-title">Replace photo</div><button type="button" class="pop-close" data-pop-close="1" aria-label="Done">Done</button></div>',
    '  <button type="button" class="upload-btn" data-img="upload">' + SVG.upload + '<span>Upload photo</span></button>',
    '  <input type="file" class="img-file-input" accept="image/*" style="display:none" />',
    '  <input class="pop-input img-search" type="text" placeholder="Search library photos…" />',
    '  <div class="img-grid"></div>',
    '</div>',

    '<div class="popover alt-pop">',
    '  <div class="pop-head"><div class="pop-title alt-pop-title">Alt text</div><button type="button" class="pop-close" data-pop-close="1" aria-label="Done">Done</button></div>',
    '  <input class="pop-input alt-input" type="text" placeholder="Describe this photo for screen readers…" />',
    '  <div class="pop-actions">',
    '    <button type="button" class="btn muted" data-alt="cancel">Cancel</button>',
    '    <button type="button" class="btn light-primary" data-alt="save">Save</button>',
    '  </div>',
    '</div>',

    '<div class="popover wide style-pop">',
    '  <div class="style-grab" aria-hidden="true"></div>',
    '  <div class="pop-head style-root-head">',
    '    <div class="pop-title style-pop-title">Style</div>',
    '    <div class="style-head-actions">',
    '      <button type="button" class="style-reset-btn hidden" data-style-reset="1">Reset</button>',
    '      <button type="button" class="style-done-btn" data-pop-close="1" aria-label="Done">Done</button>',
    '    </div>',
    '  </div>',
    '  <div class="pop-head style-drill-head hidden">',
    '    <button type="button" class="style-back-btn" data-style-back="1">' + SVG.backLeft + '<span class="style-drill-title">Text size</span></button>',
    '    <button type="button" class="style-done-btn" data-pop-close="1" aria-label="Done">Done</button>',
    '  </div>',
    '  <div class="pop-ctx-note style-ctx-note hidden"></div>',
    '  <div class="style-root-view">',
    '    <div class="style-group" data-sg="font">',
    '      <div data-slot="font"></div>',
    '    </div>',
    '    <div class="style-group" data-sg="size">',
    '      <div data-slot="size"></div>',
    '    </div>',
    '    <div class="style-group" data-sg="color">',
    '      <div class="style-sec-head"><span class="style-sec-lbl">Color</span><span class="style-sec-val" data-color-readout="1">Default</span></div>',
    '      <div data-slot="color"></div>',
    '    </div>',
    '    <div class="style-group" data-sg="focal">',
    '      <div class="style-sec-head"><span class="style-sec-lbl">Photo focus (crop protection)</span></div>',
    '      <div class="seg-row">',
    '        <button type="button" class="seg-btn" data-focal="top">Top</button>',
    '        <button type="button" class="seg-btn" data-focal="center">Center</button>',
    '        <button type="button" class="seg-btn" data-focal="bottom">Bottom</button>',
    '        <button type="button" class="seg-btn" data-focal="left">Left</button>',
    '        <button type="button" class="seg-btn" data-focal="right">Right</button>',
    '      </div>',
    '    </div>',
    '    <div class="style-group" data-sg="layout">',
    '      <div class="style-layout-row" data-layout-row="1">',
    '        <div class="style-layout-col" data-sg="align">',
    '          <span class="style-sec-lbl">Align</span>',
    '          <div class="seg-row">',
    '            <button type="button" class="seg-btn" data-align="left" title="Align left" aria-label="Align left">' + SVG.alignLeft + '</button>',
    '            <button type="button" class="seg-btn" data-align="center" title="Align center" aria-label="Align center">' + SVG.alignCenter + '</button>',
    '            <button type="button" class="seg-btn" data-align="right" title="Align right" aria-label="Align right">' + SVG.alignRight + '</button>',
    '          </div>',
    '        </div>',
    '        <div class="style-layout-col" data-sg="spacing">',
    '          <span class="style-sec-lbl">' + SVG.spacingV + ' Spacing</span>',
    '          <div class="seg-row">',
    '            <button type="button" class="seg-btn" data-spacing="tight" title="Compact vertical spacing">Tight</button>',
    '            <button type="button" class="seg-btn" data-spacing="" title="Default vertical spacing">Auto</button>',
    '            <button type="button" class="seg-btn" data-spacing="spacious" title="Spacious vertical spacing">Wide</button>',
    '          </div>',
    '        </div>',
    '      </div>',
    '    </div>',
    '  </div>',
    '  <div class="style-drill-view hidden">',
    '    <div class="style-drill-wrap">',
    '      <div class="style-drill-list" data-slot="drill"></div>',
    '      <div class="style-drill-fade" aria-hidden="true"></div>',
    '    </div>',
    '  </div>',
    '</div>',

    '<div class="popover menu-pop more-pop">',
    '  <div class="pop-head touch-only"><div class="pop-title more-touch-title">Actions</div><button type="button" class="pop-close" data-pop-close="1" aria-label="Done">Done</button></div>',
    '  <div class="pop-ctx-note more-shared-note hidden">Shared &middot; updates across all pages</div>',
    '  <div class="more-loop-view hidden" style="padding:4px;">',
    '    <div class="loop-card"><strong>Repeated list item</strong>Text and style changes apply across this list. Ask Halley to add, move, or delete items.</div>',
    '    <button type="button" class="btn ask" data-more="ask-loop" style="width:100%;height:36px;justify-content:center;">' + SVG.sparkle + '<span>Ask AI to add or reorder&hellip;</span></button>',
    '  </div>',
    '  <div class="more-root-view">',
    '    <button type="button" class="menu-item touch-only hidden" data-more="edit-alt"><span class="menu-left">' + SVG.pencil + '<span>Edit alt text</span></span><span class="menu-right"><span class="alt-preview"></span>' + SVG.chevronRight + '</span></button>',
    '    <div class="menu-sep touch-only more-alt-sep hidden"></div>',
    '    <button type="button" class="menu-item" data-more="add-drill"><span class="menu-left">' + SVG.plus + '<span>Add block below</span></span><span class="menu-right">' + SVG.chevronRight + '</span></button>',
    '    <button type="button" class="menu-item" data-more="duplicate"><span class="menu-left">' + SVG.copy + '<span>Duplicate</span></span><span class="kbd">&#8984;D</span></button>',
    '    <div class="menu-sep"></div>',
    '    <div class="move-group">',
    '      <button type="button" class="menu-item" data-more="move-up"><span class="menu-left">' + SVG.moveUp + '<span>Move up</span></span></button>',
    '      <button type="button" class="menu-item" data-more="move-down"><span class="menu-left">' + SVG.moveDown + '<span>Move down</span></span></button>',
    '    </div>',
    '    <div class="menu-sep"></div>',
    '    <button type="button" class="menu-item danger" data-more="delete"><span class="menu-left">' + SVG.trash + '<span>Delete</span></span><span class="reason-tag delete-reason"></span></button>',
    '  </div>',
    '  <div class="more-add-view hidden">',
    '    <button type="button" class="menu-item" data-more="add-back" style="color:#A1A1AA;font-size:11.5px;min-height:28px;"><span class="menu-left">' + SVG.backLeft + '<span>Add block below</span></span></button>',
    '    <div class="menu-sep"></div>',
    '    <button type="button" class="menu-item" data-add="paragraph"><span class="menu-left">Paragraph</span></button>',
    '    <button type="button" class="menu-item" data-add="heading"><span class="menu-left">Heading</span></button>',
    '    <button type="button" class="menu-item" data-add="list-item"><span class="menu-left">List item</span></button>',
    '    <button type="button" class="menu-item" data-add="image"><span class="menu-left">Image&hellip;</span></button>',
    '  </div>',
    '</div>',

    '<div class="offer" role="group" aria-label="Change this">',
    '  <span class="offer-q"></span>',
    '  <button type="button" class="btn light-primary" data-offer="edit" title="Switch to Edit and change this">' + SVG.pencil + '<span>Edit it</span></button>',
    '  <button type="button" class="btn ask" data-offer="ask" title="Ask AI about this">' + SVG.sparkle + '<span>Ask AI</span></button>',
    '  <button type="button" class="btn close" data-offer="close" title="Close (Esc)" aria-label="Close">' + SVG.close + '</button>',
    '</div>',

    '<div class="toast"><span class="toast-msg"></span><button type="button" class="toast-undo" data-act="undo">Undo</button></div>',
  ].join('');

  const pinsLayer = shadow.querySelector('.pins');
  const selBox = shadow.querySelector('.sel-box');
  const flashBox = shadow.querySelector('.flash-box');
  const toolbar = shadow.querySelector('.toolbar');
  const idWrap = shadow.querySelector('.id-wrap');
  const labelEl = shadow.querySelector('.label');
  const parentBtn = shadow.querySelector('[data-act="parent"]');
  const touchNavSep = shadow.querySelector('.touch-nav-sep');
  const closeBtn = shadow.querySelector('[data-act="close"]');
  const desktopCloseSlot = shadow.querySelector('.desktop-close-slot');
  const touchCloseParent = closeBtn.parentElement;

  const fmtBackLbl = shadow.querySelector('.fmt-back-lbl');
  const formatBtn = shadow.querySelector('[data-act="format"]');
  const linkElBtn = shadow.querySelector('[data-act="link-el"]');
  const linkElLbl = shadow.querySelector('.link-el-lbl');
  const imgReplaceBtn = shadow.querySelector('[data-act="img-replace"]');
  const imgAltBtn = shadow.querySelector('[data-act="img-alt"]');
  const styleBtn = shadow.querySelector('[data-act="style"]');
  const styleLbl = shadow.querySelector('.style-lbl');
  const moreBtn = shadow.querySelector('[data-act="more"]');
  const askBtn = shadow.querySelector('[data-act="ask"]');
  const askLbl = shadow.querySelector('.ask-lbl');
  const ctxSep = shadow.querySelector('.ctx-sep');

  const toastEl = shadow.querySelector('.toast');
  const toastMsg = shadow.querySelector('.toast-msg');
  const toastUndoBtn = shadow.querySelector('.toast-undo');

  const offerBox = shadow.querySelector('.offer-box');
  const offerEl = shadow.querySelector('.offer');
  const offerQ = shadow.querySelector('.offer-q');

  const linkPop = shadow.querySelector('.link-pop');
  const linkPopTitle = shadow.querySelector('.link-pop-title');
  const linkInput = shadow.querySelector('.link-input');
  const linkNewTab = shadow.querySelector('.link-newtab');
  const linkRemoveBtn = shadow.querySelector('[data-link="remove"]');
  const routeList = shadow.querySelector('.route-list');

  const imgPop = shadow.querySelector('.img-pop');
  const imgPopTitle = shadow.querySelector('.img-pop-title');
  const imgFileInput = shadow.querySelector('.img-file-input');
  const imgSearch = shadow.querySelector('.img-search');
  const imgGrid = shadow.querySelector('.img-grid');

  const altPop = shadow.querySelector('.alt-pop');
  const altPopTitle = shadow.querySelector('.alt-pop-title');
  const altInput = shadow.querySelector('.alt-input');

  const stylePop = shadow.querySelector('.style-pop');
  const stylePopTitle = shadow.querySelector('.style-pop-title');
  const styleCtxNote = shadow.querySelector('.style-ctx-note');
  const inlineStyleBtn = shadow.querySelector('button[data-cmd="inline-style"]');

  const morePop = shadow.querySelector('.more-pop');
  const moreTouchTitle = shadow.querySelector('.more-touch-title');
  const moreSharedNote = shadow.querySelector('.more-shared-note');
  const moreLoopView = shadow.querySelector('.more-loop-view');
  const moreRootView = shadow.querySelector('.more-root-view');
  const moreAddView = shadow.querySelector('.more-add-view');
  const moreAltBtn = shadow.querySelector('[data-more="edit-alt"]');
  const moreAltSep = shadow.querySelector('.more-alt-sep');
  const moreAltPreview = shadow.querySelector('.alt-preview');
  const deleteReasonEl = shadow.querySelector('.delete-reason');

  const allPopovers = {
    link: linkPop,
    image: imgPop,
    alt: altPop,
    style: stylePop,
    more: morePop,
  };

  function syncCloseButtonSlot() {
    // Keep strictly ONE button[data-act="close"] in DOM, moving it between desktop end-cap and narrow-dock top-row!
    if (isNarrowLayout()) {
      if (closeBtn.parentElement !== touchCloseParent) touchCloseParent.appendChild(closeBtn);
    } else {
      if (closeBtn.parentElement !== desktopCloseSlot) desktopCloseSlot.appendChild(closeBtn);
    }
  }

  let toastTimer = null;
  // action: true / 'undo' offers Undo, 'redo' offers Redo (only while there is such a step on this page).
  function showToast(msg, action) {
    toastMsg.textContent = String(msg || '').replace(/\\s+in\\s+(?:src|public)\\/\\S+/i, '');
    const act = action === 'redo' ? 'redo' : (action ? 'undo' : '');
    const available = act === 'redo' ? clientRedoStack.length > 0 : (act === 'undo' && clientUndoStack.length > 0);
    toastUndoBtn.setAttribute('data-act', act || 'undo');
    toastUndoBtn.textContent = act === 'redo' ? 'Redo' : 'Undo';
    toastEl.classList.toggle('has-undo', Boolean(available));
    toastEl.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('visible'), act ? 4500 : 2200);
  }

  function syncPopoverTriggerStates() {
    linkElBtn.classList.toggle('open', openPopover === 'link' && linkPopMode === 'element');
    imgReplaceBtn.classList.toggle('open', openPopover === 'image' && imgPopMode === 'replace');
    imgAltBtn.classList.toggle('open', openPopover === 'alt');
    styleBtn.classList.toggle('open', openPopover === 'style' && stylePopMode === 'element');
    if (inlineStyleBtn) {
      inlineStyleBtn.classList.toggle('open', openPopover === 'style' && stylePopMode === 'inline');
    }
    moreBtn.classList.toggle('open', openPopover === 'more' || (openPopover === 'image' && imgPopMode === 'add-block'));
  }

  function closePopovers() {
    openPopover = null;
    popoverTriggerEl = null;
    moreSubmode = 'root';
    styleSubmode = 'root';
    styleSessionKey = null;
    for (const key of Object.keys(allPopovers)) {
      allPopovers[key].classList.remove('open');
    }
    syncPopoverTriggerStates();
  }

  function showPopover(name, triggerEl) {
    closePopovers();
    const pop = allPopovers[name];
    if (!pop) return;
    openPopover = name;
    popoverTriggerEl = triggerEl || null;
    pop.classList.add('open');
    syncPopoverTriggerStates();
    layout();
  }

  function keyOf(meta) { return meta.file + ':' + meta.loc; }

  function metaOf(el) {
    const meta = sourceMap.get(el);
    if (meta) return meta;
    const file = el.getAttribute && el.getAttribute('data-astro-source-file');
    const loc = el.getAttribute && el.getAttribute('data-astro-source-loc');
    if (file && loc) {
      const m = { file, loc };
      sourceMap.set(el, m);
      return m;
    }
    return null;
  }

  function setElMeta(el, file, loc) {
    const m = { file, loc };
    sourceMap.set(el, m);
    if (el.setAttribute) {
      el.setAttribute('data-astro-source-file', file);
      el.setAttribute('data-astro-source-loc', loc);
    }
    knownEls.set(keyOf(m), el);
  }

  function findAllMatchingElements(file, loc) {
    const matches = [];
    if (!file || !loc || !document.body) return matches;
    const all = document.body.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      const node = all[i];
      if (node === host || host.contains(node)) continue;
      const m = metaOf(node);
      if (m && m.file === file && m.loc === loc) {
        matches.push(node);
      }
    }
    return matches;
  }

  function cloneWithSourceMap(origRoot) {
    const clonedRoot = origRoot.cloneNode(true);
    const syncPair = (origNode, cloneNode) => {
      if (!origNode || !cloneNode || origNode.nodeType !== 1 || cloneNode.nodeType !== 1) return;
      const m = metaOf(origNode);
      if (m) {
        sourceMap.set(cloneNode, { file: m.file, loc: m.loc });
      }
      const origChildren = origNode.children || [];
      const cloneChildren = cloneNode.children || [];
      const len = Math.min(origChildren.length, cloneChildren.length);
      for (let i = 0; i < len; i++) {
        syncPair(origChildren[i], cloneChildren[i]);
      }
    };
    syncPair(origRoot, clonedRoot);
    return clonedRoot;
  }

  function applySubtreeLocs(rootEl, file, locs, includeUnmapped) {
    if (!rootEl || !Array.isArray(locs) || locs.length === 0) return;
    let idx = 0;
    const walk = (node) => {
      if (node.nodeType !== 1) return;
      const m = metaOf(node);
      const belongsToFile = includeUnmapped ? (!m || m.file === file) : Boolean(m && m.file === file);
      if (belongsToFile && idx < locs.length) {
        setElMeta(node, file, locs[idx++]);
      }
      for (let i = 0; i < node.children.length; i++) {
        walk(node.children[i]);
      }
    };
    walk(rootEl);
  }

  function remapSubtreeByLocMap(rootEl, file, prevLocs, nextLocs) {
    if (!rootEl || !Array.isArray(nextLocs) || nextLocs.length === 0) return;
    if (!Array.isArray(prevLocs) || prevLocs.length !== nextLocs.length) {
      applySubtreeLocs(rootEl, file, nextLocs, false);
      return;
    }
    const locMap = new Map();
    for (let i = 0; i < prevLocs.length; i++) {
      locMap.set(prevLocs[i], nextLocs[i]);
    }
    const walk = (node) => {
      if (node.nodeType !== 1) return;
      const m = metaOf(node);
      if (m && m.file === file && locMap.has(m.loc)) {
        setElMeta(node, file, locMap.get(m.loc));
      } else if (node === rootEl && nextLocs[0] && (!m || m.file === file)) {
        setElMeta(node, file, nextLocs[0]);
      }
      for (let i = 0; i < node.children.length; i++) {
        walk(node.children[i]);
      }
    };
    walk(rootEl);
  }

  async function refreshStylesheets(changedFile) {
    const viteStyleEls = Array.from(document.querySelectorAll('style[data-vite-dev-id]'));
    if (viteStyleEls.length > 0) {
      const ids = [];
      for (let i = 0; i < viteStyleEls.length; i++) {
        const devId = viteStyleEls[i].getAttribute('data-vite-dev-id');
        if (devId && !ids.includes(devId)) ids.push(devId);
      }
      if (ids.length > 0) {
        try {
          const res = await fetch(BASE + '/__editor/styles', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file: changedFile || '', ids }),
          });
          if (res.ok) {
            const data = await res.json();
            const styles = Array.isArray(data && data.styles) ? data.styles : [];
            const cssById = new Map();
            for (let i = 0; i < styles.length; i++) {
              const item = styles[i];
              if (item && typeof item.id === 'string' && typeof item.css === 'string') {
                cssById.set(item.id, item.css);
              }
            }
            for (let i = 0; i < viteStyleEls.length; i++) {
              const styleEl = viteStyleEls[i];
              const devId = styleEl.getAttribute('data-vite-dev-id');
              if (devId && cssById.has(devId)) {
                const nextCss = cssById.get(devId);
                if (styleEl.textContent !== nextCss) {
                  styleEl.textContent = nextCss;
                }
              }
            }
          }
        } catch (err) {
          console.warn('[halley-dev-edit] refreshing Vite dev styles failed', err);
        }
      }
    }

    const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
    const ts = String(Date.now());
    for (const oldLink of links) {
      const href = oldLink.getAttribute('href');
      if (!href) continue;
      try {
        const u = new URL(href, window.location.href);
        if (u.origin !== window.location.origin) continue;
        u.searchParams.set('__halley_css', ts);
        const nextLink = oldLink.cloneNode(true);
        nextLink.setAttribute('href', u.pathname + u.search);
        nextLink.addEventListener('load', () => {
          if (oldLink.parentNode) oldLink.parentNode.removeChild(oldLink);
        }, { once: true });
        nextLink.addEventListener('error', () => {
          if (nextLink.parentNode) nextLink.parentNode.removeChild(nextLink);
        }, { once: true });
        if (oldLink.parentNode) {
          oldLink.parentNode.insertBefore(nextLink, oldLink.nextSibling);
        }
      } catch (err) {
        console.warn('[halley-dev-edit] refreshing stylesheet failed', err);
      }
    }
  }

  const INLINE_PHRASING_SET = new Set([
    'span', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'strike',
    'code', 'small', 'sup', 'sub', 'mark', 'abbr', 'cite', 'kbd',
    'q', 'samp', 'time', 'var', 'wbr', 'br',
  ]);
  const TEXT_BLOCK_SET = new Set([
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote',
    'figcaption', 'td', 'th', 'dt', 'dd',
  ]);
  const BLOCK_BOUNDARY_SET = new Set([
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'section',
    'article', 'aside', 'main', 'header', 'footer', 'nav', 'ul',
    'ol', 'li', 'blockquote', 'figure', 'figcaption', 'table', 'form',
  ]);

  function stripContentEditableAttrs(rootEl) {
    if (!rootEl || rootEl.nodeType !== 1) return;
    if (rootEl.hasAttribute && rootEl.hasAttribute('contenteditable')) {
      rootEl.removeAttribute('contenteditable');
    }
    const desc = rootEl.querySelectorAll ? rootEl.querySelectorAll('[contenteditable]') : [];
    for (let i = 0; i < desc.length; i++) {
      desc[i].removeAttribute('contenteditable');
    }
  }

  function copyAstroCid(sourceEl, targetEl) {
    if (!sourceEl || !sourceEl.attributes || !targetEl || !targetEl.setAttribute) return;
    for (let i = 0; i < sourceEl.attributes.length; i++) {
      const a = sourceEl.attributes[i];
      if (a && a.name && a.name.toLowerCase().indexOf('data-astro-cid-') === 0) {
        targetEl.setAttribute(a.name, a.value);
      }
    }
  }

  function countSubtreeElements(rootEl, file, includeUnmapped) {
    if (!rootEl || rootEl.nodeType !== 1) return 0;
    if (!file) {
      const desc = rootEl.querySelectorAll ? rootEl.querySelectorAll('*') : [];
      return 1 + desc.length;
    }
    let count = 0;
    const walk = (node) => {
      if (node.nodeType !== 1) return;
      const m = metaOf(node);
      const belongsToFile = includeUnmapped ? (!m || m.file === file) : Boolean(m && m.file === file);
      if (belongsToFile) count++;
      for (let i = 0; i < node.children.length; i++) {
        walk(node.children[i]);
      }
    };
    walk(rootEl);
    return count;
  }

  function isInsideSvg(node) {
    let cur = node && node.nodeType === 1 ? node : (node ? node.parentElement : null);
    while (cur && cur !== document.documentElement) {
      if (cur.tagName && cur.tagName.toLowerCase() === 'svg') return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function findMappedElement(target) {
    let cur = target;
    const svgRoot = isInsideSvg(cur);
    if (svgRoot && svgRoot.parentElement) {
      cur = svgRoot.parentElement;
    }
    while (cur && cur !== document.documentElement) {
      if (cur === host) return null;
      const meta = cur.nodeType === 1 ? metaOf(cur) : null;
      if (meta) return { el: cur, meta };
      cur = cur.parentElement;
    }
    return null;
  }

  function findByKey(key) {
    const known = knownEls.get(key);
    if (known && known.isConnected) return known;
    const all = document.body ? document.body.querySelectorAll('*') : [];
    for (let i = 0; i < all.length; i++) {
      const m = metaOf(all[i]);
      if (m && keyOf(m) === key) {
        knownEls.set(key, all[i]);
        return all[i];
      }
    }
    return null;
  }

  function friendlyKind(tag) {
    const t = (tag || '').toLowerCase();
    if (t === 'h1' || t === 'h2' || t === 'h3' || t === 'h4' || t === 'h5' || t === 'h6') return 'Heading';
    if (t === 'p' || t === 'span' || t === 'strong' || t === 'em' || t === 'small') return 'Text';
    if (t === 'blockquote') return 'Quote';
    if (t === 'a') return 'Link';
    if (t === 'button') return 'Button';
    if (t === 'img' || t === 'picture' || t === 'svg') return 'Image';
    if (t === 'figure' || t === 'figcaption') return 'Caption';
    if (t === 'ul' || t === 'ol') return 'List';
    if (t === 'li') return 'List item';
    if (t === 'nav') return 'Navigation';
    if (t === 'header') return 'Header';
    if (t === 'footer') return 'Footer';
    if (t === 'table' || t === 'tr' || t === 'td' || t === 'th') return 'Table';
    if (t === 'form' || t === 'input' || t === 'textarea' || t === 'select') return 'Form';
    return 'Section';
  }

  function escapeHtmlText(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function currentRoute() {
    const p = window.location.pathname;
    if (BASE && p.startsWith(BASE)) {
      const rest = p.slice(BASE.length);
      return rest.startsWith('/') ? rest : '/' + rest;
    }
    return p || '/';
  }

  function notifyRoute() {
    window.parent.postMessage({
      type: 'halley:route-changed',
      route: currentRoute(),
      fullPath: window.location.pathname + window.location.search,
      title: document.title,
    }, '*');
  }

  // ---------- Collision-Aware Slot Locking & Layout ----------

  function computeLockedSlot(el) {
    if (!el || isNarrowLayout()) return 'above-left';
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const estW = 410;
    const estH = 36;
    const clampX = (x) => Math.max(8, Math.min(vw - estW - 8, x));

    const obstacles = [];
    const nodes = document.body ? document.body.querySelectorAll('h1, h2, h3, h4, h5, h6, p, a, img, li, figcaption, label, [class*="eyebrow"], [class*="badge"]') : [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n === el || el.contains(n) || n.contains(el)) continue;
      const nr = n.getBoundingClientRect();
      if (nr.width <= 0 || nr.height <= 0) continue;
      if (nr.bottom < r.top - 64 || nr.top > r.bottom + 64) continue;
      let addedLineRects = false;
      if (n.childNodes.length > 0 && n.tagName !== 'IMG' && getComputedStyle(n).display === 'block') {
        try {
          const rng = document.createRange();
          rng.selectNodeContents(n);
          const rects = rng.getClientRects();
          for (let j = 0; j < rects.length; j++) {
            const lr = rects[j];
            if (lr.width > 0 && lr.height > 0) {
              obstacles.push({ left: lr.left, right: lr.right, top: lr.top, bottom: lr.bottom });
              addedLineRects = true;
            }
          }
        } catch (err) {
          console.warn('[halley-dev-edit] measuring obstacle rects failed', err);
        }
      }
      if (!addedLineRects) {
        obstacles.push({ left: nr.left, right: nr.right, top: nr.top, bottom: nr.bottom });
      }
    }

    const overlapArea = (x, y) => {
      let area = 0;
      for (let i = 0; i < obstacles.length; i++) {
        const ob = obstacles[i];
        const ox = Math.max(0, Math.min(x + estW, ob.right + 4) - Math.max(x, ob.left - 4));
        const oy = Math.max(0, Math.min(y + estH, ob.bottom + 4) - Math.max(y, ob.top - 4));
        area += ox * oy;
      }
      return area;
    };

    const aboveY = r.top - estH - 8;
    const belowY = r.bottom + 8;
    const leftX = clampX(r.left);
    const rightX = clampX(r.right - estW);

    const candidates = [];
    if (aboveY >= 8) {
      candidates.push({ slot: 'above-left', score: overlapArea(leftX, aboveY) + 0 });
      if (r.width > 240) candidates.push({ slot: 'above-right', score: overlapArea(rightX, aboveY) + 1 });
    }
    if (belowY + estH <= vh - 8) {
      candidates.push({ slot: 'below-left', score: overlapArea(leftX, belowY) + 2 });
      if (r.width > 240) candidates.push({ slot: 'below-right', score: overlapArea(rightX, belowY) + 3 });
    }
    if (candidates.length === 0) {
      return aboveY >= 8 ? 'above-left' : 'below-left';
    }
    candidates.sort((a, b) => a.score - b.score);
    return candidates[0].slot;
  }

  function place(box, r) {
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }

  function notifySelectionChanged(active) {
    const next = Boolean(active);
    if (next === lastNotifiedSelectionActive) return;
    lastNotifiedSelectionActive = next;
    window.parent.postMessage({ type: 'halley:selection-changed', active: next }, '*');
  }

  function keyboardBottomOffset() {
    const vv = window.visualViewport;
    const localOffset = vv ? Math.max(0, Math.round(window.innerHeight - (vv.offsetTop + vv.height))) : 0;
    return Math.max(localOffset, hostOccludedBottom);
  }

  function effectiveVisibleHeight() {
    const kb = keyboardBottomOffset();
    const localVisible = Math.max(120, window.innerHeight - kb);
    return hostVisibleHeight > 0 ? Math.min(localVisible, hostVisibleHeight) : localVisible;
  }

  function visibleBottomY() {
    const kb = keyboardBottomOffset();
    const barReserve = (mode === 'edit' && selEl && touchLayout) ? (toolbar.offsetHeight || 56) + 12 : 0;
    return Math.max(80, window.innerHeight - kb - barReserve);
  }

  function ensureActiveVisibleAboveKeyboard() {
    if (!touchLayout || !activeEl || !activeEl.isConnected) return;
    const kb = keyboardBottomOffset();
    const barH = toolbar.offsetHeight || 56;
    const availBottom = window.innerHeight - kb - barH - 14;
    if (availBottom <= 60) return;
    let rect = activeEl.getBoundingClientRect();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && activeEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const cr = sel.getRangeAt(0).getBoundingClientRect();
      if (cr.height > 0) rect = cr;
    }
    if (rect.bottom > availBottom) {
      const delta = Math.min(rect.bottom - availBottom, rect.top - 16);
      if (delta > 4) window.scrollBy({ top: delta, behavior: 'smooth' });
    } else if (rect.top < 12) {
      window.scrollBy({ top: rect.top - 16, behavior: 'smooth' });
    }
  }

  function placeToolbar(r) {
    syncCloseButtonSlot();
    const narrow = isNarrowLayout();
    toolbar.classList.toggle('touch', narrow);
    for (const key of Object.keys(allPopovers)) {
      allPopovers[key].classList.toggle('touch', narrow);
    }
    if (narrow) {
      const kb = touchLayout ? keyboardBottomOffset() : 0;
      const floatBottom = touchLayout ? Math.max(26, safeAreaBottom + 10) : 12;
      const isEditingBar = touchLayout && toolbar.classList.contains('editing');
      const snapBarFlush = isEditingBar || kb > 0;
      const barBottom = snapBarFlush ? kb : floatBottom;
      toolbar.style.left = snapBarFlush ? '0px' : '12px';
      toolbar.style.top = '';
      toolbar.style.bottom = barBottom + 'px';
      if (openPopover && allPopovers[openPopover]) {
        const pop = allPopovers[openPopover];
        pop.classList.toggle('kb-open', kb > 0);
        const maxPopH = Math.max(150, effectiveVisibleHeight() - 16);
        pop.style.maxHeight = maxPopH + 'px';
        pop.style.overflowY = 'auto';
        pop.style.left = kb > 0 ? '0px' : '12px';
        pop.style.top = '';
        pop.style.bottom = (kb > 0 ? kb : floatBottom) + 'px';
      }
      const barH = (mode === 'edit' && selEl && toolbar.classList.contains('open'))
        ? (toolbar.offsetHeight || 56) + 10
        : 0;
      placeToast(Math.max(16, barBottom + barH));
      if (touchLayout && kb > lastKbOffset + 40) {
        ensureActiveVisibleAboveKeyboard();
      }
      lastKbOffset = kb;
      return;
    }

    lastKbOffset = 0;
    toolbar.style.bottom = '';
    for (const key of Object.keys(allPopovers)) {
      allPopovers[key].classList.remove('kb-open');
    }
    const tw = toolbar.offsetWidth || 340;
    const th = toolbar.offsetHeight || 36;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clampX = (x) => Math.max(8, Math.min(vw - tw - 8, x));

    const isRightSlot = selSlot === 'above-right' || selSlot === 'below-right';
    const isBelowSlot = selSlot === 'below-left' || selSlot === 'below-right';
    let left = isRightSlot ? clampX(r.right - tw) : clampX(r.left);
    let top;
    if (isBelowSlot) {
      top = r.bottom + 8;
      if (top + th > vh - 8 && r.top - th - 8 >= 8) {
        top = r.top - th - 8;
      }
    } else {
      top = r.top - th - 8;
      if (top < 8) {
        top = r.bottom + 8 <= vh - th - 8 ? r.bottom + 8 : 8;
      }
    }
    top = Math.max(8, Math.min(vh - th - 8, top));
    toolbar.style.left = left + 'px';
    toolbar.style.top = top + 'px';

    if (openPopover && allPopovers[openPopover]) {
      const pop = allPopovers[openPopover];
      pop.style.bottom = '';
      pop.style.maxHeight = '';
      pop.style.overflowY = '';
      const pw = pop.offsetWidth || 296;
      const ph = pop.offsetHeight || 200;
      const trig = (popoverTriggerEl && popoverTriggerEl.isConnected) ? popoverTriggerEl : toolbar;
      const tr = trig.getBoundingClientRect();
      const alignRight = openPopover === 'more' || (openPopover === 'image' && imgPopMode === 'add-block');
      let pLeft = alignRight ? (tr.right - pw) : tr.left;
      pLeft = Math.max(8, Math.min(vw - pw - 8, pLeft));

      const spaceBelow = vh - 8 - (top + th + 6);
      const spaceAbove = (top - 6) - 8;
      let pTop;
      if (ph <= spaceBelow) {
        pTop = top + th + 6;
      } else if (ph <= spaceAbove) {
        pTop = top - ph - 6;
      } else if (spaceBelow >= spaceAbove) {
        pTop = top + th + 6;
        pop.style.maxHeight = Math.max(140, spaceBelow) + 'px';
        pop.style.overflowY = 'auto';
      } else {
        const clampedH = Math.max(140, spaceAbove);
        pop.style.maxHeight = clampedH + 'px';
        pop.style.overflowY = 'auto';
        pTop = Math.max(8, top - Math.min(ph, clampedH) - 6);
      }
      pop.style.left = pLeft + 'px';
      pop.style.top = pTop + 'px';
    }
    placeToast(16);
  }

  // Puts the toast at its resting place, or clear of an open panel that would be under it: the
  // Style panel stays open while it saves, and "Saved · Undo" must not sit on its buttons.
  function placeToast(restBottom) {
    if (!toastEl) return;
    let bottom = restBottom;
    const pop = openPopover ? allPopovers[openPopover] : null;
    if (pop) {
      const vh = window.innerHeight;
      const th = toastEl.offsetHeight || 32;
      const half = (toastEl.offsetWidth || 180) / 2;
      const mid = window.innerWidth / 2;
      // Would the toast, its lower edge this far above the bottom of the window, lie on the box?
      const covers = (r, b) => r.left < mid + half && r.right > mid - half && r.bottom > vh - b - th && r.top < vh - b;
      const pr = pop.getBoundingClientRect();
      if (covers(pr, restBottom)) {
        // A phone's panel is a sheet over the bar, so the toast goes just above the sheet. On a
        // computer the panel hangs off the bar beside what is being styled, so the toast goes to
        // the top of the window instead (and stays put if the bar or the panel is there too).
        const moved = isNarrowLayout() ? vh - pr.top + 8 : vh - 16 - th;
        const free = moved + th <= vh - 8 && !covers(pr, moved) && (isNarrowLayout() || !covers(toolbar.getBoundingClientRect(), moved));
        if (free) bottom = moved;
      }
    }
    toastEl.style.bottom = bottom + 'px';
  }

  function layout() {
    const hasSel = Boolean(mode === 'edit' && selEl && selEl.isConnected);
    if (hasSel) {
      const r = selEl.getBoundingClientRect();
      selBox.style.display = 'block';
      place(selBox, r);
      if (selInspectPending) {
        toolbar.classList.remove('open');
      } else {
        toolbar.classList.add('open');
        placeToolbar(r);
      }
    } else {
      selBox.style.display = 'none';
      toolbar.classList.remove('open');
      closePopovers();
    }
    layoutOffer();
    // An open offer counts as a selection for the editor (on a phone it moves the chat bubble away).
    notifySelectionChanged(hasSel || Boolean(offer));
    const flashEl = flashKey ? findByKey(flashKey) : null;
    if (flashEl) {
      flashBox.style.display = 'block';
      place(flashBox, flashEl.getBoundingClientRect());
    } else {
      flashBox.style.display = 'none';
    }
    const boxes = pinsLayer.children;
    for (let i = 0; i < pins.length; i++) {
      const box = boxes[i];
      if (!box) continue;
      if (mode !== 'edit') { box.style.display = 'none'; continue; }
      const el = findByKey(pins[i].key);
      if (!el || el === selEl) { box.style.display = 'none'; continue; }
      box.style.display = 'block';
      place(box, el.getBoundingClientRect());
    }
  }

  let looping = false;
  function needsLoop() { return Boolean(flashKey) || Boolean(offer) || (mode === 'edit' && (selEl || pins.length > 0)); }
  function tick() {
    layout();
    if (needsLoop()) requestAnimationFrame(tick);
    else looping = false;
  }
  function startLoop() {
    if (looping) { layout(); return; }
    looping = true;
    requestAnimationFrame(tick);
  }

  function renderPins() {
    pinsLayer.innerHTML = '';
    for (const p of pins) {
      const box = document.createElement('div');
      box.className = 'pin-box';
      const badge = document.createElement('div');
      badge.className = 'pin-badge';
      badge.textContent = String(p.n);
      box.appendChild(badge);
      pinsLayer.appendChild(box);
    }
    if (needsLoop()) startLoop();
    else layout();
  }

  // ---------- Toolbar & Capabilities ----------

  function mappedParent(el) {
    return el && el.parentElement ? findMappedElement(el.parentElement) : null;
  }

  function basename(f) { const i = f.lastIndexOf('/'); return i >= 0 ? f.slice(i + 1) : f; }

  function syncActiveFormatButtons() {
    const cmds = [
      ['bold', ['strong', 'b']],
      ['italic', ['em', 'i']],
      ['underline', ['u']],
      ['strike', ['s', 'del', 'strike']],
      ['code', ['code']],
      ['link', ['a']],
    ];
    let anchor = null;
    if (activeEl) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && activeEl.contains(sel.anchorNode)) {
        anchor = sel.anchorNode;
      }
    }
    for (let i = 0; i < cmds.length; i++) {
      const cmd = cmds[i][0];
      const tags = cmds[i][1];
      const btn = shadow.querySelector('button[data-cmd="' + cmd + '"]');
      if (!btn) continue;
      const isActive = Boolean(anchor && findEnclosingTag(anchor, tags, activeEl));
      btn.classList.toggle('active', isActive);
    }
    if (inlineStyleBtn) {
      let hasInlineTypography = false;
      if (anchor && activeEl) {
        const inlineTarget = findEnclosingTag(anchor, ['span', 'a'], activeEl);
        if (inlineTarget) {
          const stCap = selInfo && selInfo.capabilities && selInfo.capabilities.style;
          const presets = (stCap && stCap.presets) || null;
          const state = detectInlineTypographyOnEl(inlineTarget, presets);
          hasInlineTypography = Boolean(
            state.font || state.fontCustom || state.textSize || state.textSizeCustom || state.textColor || state.textColorCustom
          );
        }
      }
      inlineStyleBtn.classList.toggle('active', hasInlineTypography);
    }
  }

  function renderToolbar() {
    if (!selEl) return;
    syncCloseButtonSlot();
    const tag = selEl.tagName.toLowerCase();
    const kind = friendlyKind(tag);
    const caps = (selInfo && selInfo.capabilities) || null;
    const ctx = (selInfo && selInfo.context) || null;
    const editable = Boolean(selInfo && selInfo.editability === 'editable-static');

    let pillHtml = '';
    if (ctx && ctx.inLoopOrConditional) {
      pillHtml = ' <span class="ctx-pill warn" title="Repeated list item — text and style edits apply across this list">Repeated</span>';
    } else if (ctx && ctx.isSharedFile) {
      pillHtml = ' <span class="ctx-pill" title="Shared across pages">Shared</span>';
    }

    labelEl.innerHTML = '<span>' + escapeHtmlText(kind) + '</span>' + pillHtml;
    labelEl.title = selMeta
      ? (basename(selMeta.file) + ':' + selMeta.loc + (selInfo && selInfo.reason ? ' — ' + selInfo.reason : ''))
      : '';
    fmtBackLbl.textContent = kind;

    const narrow = isNarrowLayout();
    const canDirectMutate = Boolean(selInfo && !workspaceLocked && !readOnly);
    const showFormatBtn = Boolean(canDirectMutate && editable && !touchLayout);
    const showLinkEl = Boolean(canDirectMutate && caps && caps.link && caps.link.canEdit);
    const showImgReplace = Boolean(canDirectMutate && caps && caps.image && caps.image.canEditSrc);
    const showImgAlt = Boolean(canDirectMutate && caps && caps.image && caps.image.canEditAlt);
    const showImgAltBtn = Boolean(showImgAlt && !narrow);
    const showStyleRaw = Boolean(canDirectMutate && caps && caps.style && caps.style.canEdit);
    const showStyle = showStyleRaw;
    const compactTouchStyle = Boolean(narrow && editable && showLinkEl);
    styleBtn.classList.toggle('icon-only', compactTouchStyle);
    if (styleLbl) styleLbl.style.display = compactTouchStyle ? 'none' : '';
    const st = caps && caps.structural;
    const hasStruct = Boolean(st && (st.canAddAfter || st.canDuplicate || st.canMoveUp || st.canMoveDown || st.canDelete));
    const showMore = Boolean(canDirectMutate && (hasStruct || (narrow && showImgAlt) || (ctx && ctx.inLoopOrConditional)));
    const presets = caps && caps.style && caps.style.presets;
    const hasAnyInlinePreset = Boolean(
      presets &&
      ((presets.fonts && presets.fonts.length > 0) ||
        (presets.textSizes && presets.textSizes.length > 0) ||
        (presets.textColors && presets.textColors.length > 0))
    );
    if (inlineStyleBtn) {
      inlineStyleBtn.classList.toggle('hidden', !(canDirectMutate && editable && hasAnyInlinePreset));
    }

    formatBtn.classList.toggle('hidden', !showFormatBtn);
    linkElBtn.classList.toggle('hidden', !showLinkEl);
    imgReplaceBtn.classList.toggle('hidden', !showImgReplace);
    imgAltBtn.classList.toggle('hidden', !showImgAltBtn);
    styleBtn.classList.toggle('hidden', !showStyle);
    moreBtn.classList.toggle('hidden', !showMore);

    const hasEditTextCta = Boolean(touchLayout && editable && !workspaceLocked);
    const hasDirectTextAction = hasEditTextCta || showFormatBtn;
    const linkIsPrimary = Boolean(narrow && !hasDirectTextAction && showLinkEl);
    const imgIsPrimary = Boolean(narrow && !hasDirectTextAction && !showLinkEl && showImgReplace);
    const askIsPrimary = Boolean(narrow && !hasDirectTextAction && !showLinkEl && !showImgReplace);
    linkElBtn.classList.toggle('touch-primary', linkIsPrimary);
    imgReplaceBtn.classList.toggle('touch-primary', imgIsPrimary);
    askBtn.classList.toggle('touch-primary-ask', askIsPrimary);
    if (linkElLbl) linkElLbl.textContent = (narrow && hasDirectTextAction) ? 'URL' : 'Edit link';
    if (askLbl) askLbl.textContent = askIsPrimary ? 'Ask AI to edit' : 'Ask AI';

    const anyTool = showFormatBtn || showLinkEl || showImgReplace || showImgAltBtn || showStyle || showMore;
    ctxSep.style.display = (!narrow && anyTool) ? '' : 'none';

    const inDesktopFormatView = Boolean(
      !touchLayout &&
      canDirectMutate &&
      editable &&
      (manualFormatOpen || (hasHighlightedText && !suppressAutoFormat))
    );

    const isEditingNow = activeEl === selEl;
    toolbar.classList.toggle('touch', narrow);
    toolbar.classList.toggle('can-edit', hasEditTextCta);
    toolbar.classList.toggle('editing', touchLayout && isEditingNow);
    toolbar.classList.toggle('format-view', inDesktopFormatView);

    const anyDirect = editable || showLinkEl || showImgReplace || showImgAlt || showStyleRaw || showMore;
    selBox.classList.toggle('editable', Boolean(anyDirect));
    selBox.classList.toggle('editing', isEditingNow);

    const hasParent = Boolean(mappedParent(selEl));
    parentBtn.disabled = !hasParent;
    parentBtn.classList.toggle('hidden', narrow && !hasParent);
    if (touchNavSep) touchNavSep.classList.toggle('hidden', !hasParent);

    syncActiveFormatButtons();
    syncPopoverTriggerStates();
    startLoop();
  }

  function getCachedInspect(meta) {
    if (!meta || !meta.file || !meta.loc) return null;
    const key = keyOf(meta);
    const entry = inspectCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > INSPECT_CACHE_TTL_MS) {
      inspectCache.delete(key);
      return null;
    }
    return entry.info;
  }

  function invalidateInspectCache(targetFile) {
    if (!targetFile) {
      inspectCache.clear();
      inspectInFlight.clear();
      return;
    }
    const exactPrefix = targetFile + ':';
    let trimmed = targetFile;
    while (trimmed.startsWith('/')) trimmed = trimmed.slice(1);
    const relSuffix = '/' + trimmed + ':';
    const matchesFile = (k) => k.startsWith(exactPrefix) || k.includes(relSuffix);
    for (const k of Array.from(inspectCache.keys())) {
      if (matchesFile(k)) inspectCache.delete(k);
    }
    for (const k of Array.from(inspectInFlight.keys())) {
      if (matchesFile(k)) inspectInFlight.delete(k);
    }
  }

  function clearToolbarGraceTimer() {
    if (selToolbarGraceTimer) {
      clearTimeout(selToolbarGraceTimer);
      selToolbarGraceTimer = null;
    }
  }

  async function inspect(meta, opts) {
    if (!meta || !meta.file || !meta.loc) {
      return { editability: 'dynamic', reason: 'Could not check this item' };
    }
    const force = Boolean(opts && opts.force);
    const key = keyOf(meta);
    if (!force) {
      const cached = getCachedInspect(meta);
      if (cached) return cached;
      const pending = inspectInFlight.get(key);
      if (pending) return pending;
    }

    const reqPromise = (async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), INSPECT_TIMEOUT_MS) : null;
      try {
        const res = await fetch(BASE + '/__editor/inspect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ file: meta.file, loc: meta.loc }),
          signal: controller ? controller.signal : undefined,
        });
        const data = await res.json();
        if (data && data.editability) {
          if (inspectCache.size >= 80) {
            const oldestKey = inspectCache.keys().next().value;
            if (oldestKey) inspectCache.delete(oldestKey);
          }
          inspectCache.set(key, { info: data, ts: Date.now() });
          return data;
        }
      } catch (err) {
        if (!err || err.name !== 'AbortError') {
          console.warn('[halley-dev-edit] inspect request failed', err);
        }
      } finally {
        if (timer) clearTimeout(timer);
        if (inspectInFlight.get(key) === reqPromise) {
          inspectInFlight.delete(key);
        }
      }
      return { editability: 'dynamic', reason: 'Could not check this item' };
    })();

    inspectInFlight.set(key, reqPromise);
    return reqPromise;
  }

  function prefetchMeta(meta) {
    if (mode !== 'edit' || readOnly || workspaceLocked || !meta || !meta.file || !meta.loc) return;
    if (getCachedInspect(meta) || inspectInFlight.has(keyOf(meta))) return;
    if (activePrefetchCount >= 2) return;
    activePrefetchCount++;
    void inspect(meta).finally(() => {
      activePrefetchCount = Math.max(0, activePrefetchCount - 1);
    });
  }

  function resolveClickTarget(rawTarget) {
    const inner = findMappedElement(rawTarget);
    if (!inner) return null;
    const innerTag = inner.el.tagName ? inner.el.tagName.toLowerCase() : '';
    let linkPromote = null;
    let blockPromote = null;
    if (INLINE_PHRASING_SET.has(innerTag)) {
      let cur = inner.el.parentElement;
      while (cur && cur !== document.documentElement && cur !== host) {
        const t = cur.tagName ? cur.tagName.toLowerCase() : '';
        const m = metaOf(cur);
        if (!linkPromote && (t === 'a' || t === 'button') && m) {
          linkPromote = { el: cur, meta: m };
          break;
        }
        if (TEXT_BLOCK_SET.has(t) && m) {
          blockPromote = { el: cur, meta: m };
          break;
        }
        if (BLOCK_BOUNDARY_SET.has(t)) {
          break;
        }
        cur = cur.parentElement;
      }
    }
    return { inner, linkPromote, blockPromote };
  }

  function prefetchTarget(rawTarget) {
    if (mode !== 'edit' || readOnly || workspaceLocked) return;
    if (!rawTarget || rawTarget === host || (host.contains && host.contains(rawTarget))) return;
    const resolved = resolveClickTarget(rawTarget);
    if (!resolved) return;
    if (resolved.linkPromote) {
      prefetchMeta(resolved.linkPromote.meta);
    } else if (resolved.blockPromote) {
      prefetchMeta(resolved.blockPromote.meta);
    } else {
      prefetchMeta(resolved.inner.meta);
    }
  }

  function prefetchParent(el) {
    const p = mappedParent(el);
    if (p && p.meta) prefetchMeta(p.meta);
  }

  function placeCaret(el, point) {
    if (!point) return;
    let range = null;
    if (document.caretRangeFromPoint) {
      range = document.caretRangeFromPoint(point.x, point.y);
    } else if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(point.x, point.y);
      if (pos) {
        range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      }
    }
    if (!range || !el.contains(range.startContainer)) return;
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function beginEditing(el, meta, info, point, initialHtml) {
    stripContentEditableAttrs(el);
    activeEl = el;
    activeMeta = meta;
    originalHtml = typeof initialHtml === 'string' ? initialHtml : el.innerHTML;
    expectedHash = (info && info.snapshotHash) || '';
    expectedFileHash = (info && info.fileHash) || '';
    expectedContentHash = (info && info.contentHash) || '';
    el.contentEditable = 'true';
    el.focus();
    placeCaret(el, point);
    if (touchLayout) {
      setTimeout(() => ensureActiveVisibleAboveKeyboard(), 120);
    }
  }

  async function selectElement(el, meta, opts) {
    if (activeEl && activeEl !== el) await finishEditing(true);
    closePopovers();
    clearToolbarGraceTimer();
    hasHighlightedText = false;
    manualFormatOpen = false;
    suppressAutoFormat = false;
    stripContentEditableAttrs(el);
    const preInspectHtml = el.innerHTML;
    meta = metaOf(el) || meta;
    selEl = el;
    selMeta = meta;
    selSlot = computeLockedSlot(el);
    knownEls.set(keyOf(meta), el);
    const token = ++selToken;

    const cached = (opts && opts.prefetchedInfo) ? opts.prefetchedInfo : getCachedInspect(meta);
    if (cached) {
      selInfo = cached;
      selInspectPending = false;
      if (opts && opts.allowEdit && cached.editability === 'editable-static') {
        if (workspaceLocked) showToast('Halley is updating files — you can still ask about this');
        else beginEditing(el, meta, cached, opts.point, preInspectHtml);
      }
      renderToolbar();
      prefetchParent(el);
      return;
    }

    selInfo = null;
    selInspectPending = true;
    renderToolbar();
    selToolbarGraceTimer = setTimeout(() => {
      selToolbarGraceTimer = null;
      if (token === selToken && selInspectPending) {
        selInspectPending = false;
        renderToolbar();
      }
    }, INSPECT_GRACE_MS);

    const info = await inspect(meta);
    if (token !== selToken) return;
    clearToolbarGraceTimer();
    selInspectPending = false;
    selInfo = info;
    if (opts && opts.allowEdit && info.editability === 'editable-static') {
      if (workspaceLocked) showToast('Halley is updating files — you can still ask about this');
      else beginEditing(el, meta, info, opts.point, preInspectHtml);
    }
    renderToolbar();
    prefetchParent(el);
  }

  async function selectFromClick(rawTarget, opts) {
    const resolved = resolveClickTarget(rawTarget);
    if (!resolved) {
      await clearSelection(true);
      return;
    }
    const { inner, linkPromote, blockPromote } = resolved;
    if (linkPromote) {
      // Second click on text inside an already-selected non-editable composite link (e.g. <a><span>Label</span><svg/></a>)
      // drills into the static <span> so the button text can also be edited directly!
      const drillIntoSpan = selEl === linkPromote.el && selInfo && selInfo.editability !== 'editable-static';
      if (!drillIntoSpan) {
        await selectElement(linkPromote.el, linkPromote.meta, opts);
        return;
      }
    } else if (blockPromote) {
      // Promote to the enclosing heading/paragraph/list-item WHEN that block is static-editable.
      // If the parent block has dynamic expressions (e.g. <p>{item.time} — <span>Worship</span></p>),
      // fall back cleanly to selecting the static <span>!
      const clickToken = ++selToken;
      const blockInfo = await inspect(blockPromote.meta);
      if (clickToken !== selToken) return;
      if (blockInfo && blockInfo.editability === 'editable-static') {
        await selectElement(
          blockPromote.el,
          blockPromote.meta,
          Object.assign({}, opts, { prefetchedInfo: blockInfo }),
        );
        return;
      }
    }
    await selectElement(inner.el, inner.meta, opts);
  }

  async function clearSelection(save) {
    selToken++;
    clearToolbarGraceTimer();
    selInspectPending = false;
    if (activeEl) await finishEditing(save);
    selEl = null;
    selMeta = null;
    selInfo = null;
    hasHighlightedText = false;
    manualFormatOpen = false;
    suppressAutoFormat = false;
    closePopovers();
    notifySelectionChanged(false);
    layout();
  }

  async function selectParent() {
    const p = mappedParent(selEl);
    if (!p) return;
    await selectElement(p.el, p.meta, { allowEdit: false });
  }

  async function askHalley() {
    if (!selEl || !selMeta) return;
    const el = selEl;
    const meta = selMeta;
    const info = selInfo;
    let selectedText = '';
    let rect = el.getBoundingClientRect();
    const s = window.getSelection();
    if (s && s.rangeCount && !s.isCollapsed && el.contains(s.getRangeAt(0).commonAncestorContainer)) {
      selectedText = s.toString().trim().slice(0, 500);
      const rr = s.getRangeAt(0).getBoundingClientRect();
      if (rr.width > 0 && rr.height > 0) rect = rr;
    } else if (savedRange && !savedRange.collapsed && el.contains(savedRange.commonAncestorContainer)) {
      selectedText = savedRange.toString().trim().slice(0, 500);
      const rr = savedRange.getBoundingClientRect();
      if (rr.width > 0 && rr.height > 0) rect = rr;
    }
    await clearSelection(true);
    postElementContext(el, meta, info, selectedText, rect);
  }

  /** Attaches a piece of the page to the chat ("Ask AI"). */
  function postElementContext(el, meta, info, selectedText, rect) {
    knownEls.set(keyOf(meta), el);
    const imgAlt = el.tagName === 'IMG' ? (el.getAttribute('alt') || '') : '';
    window.parent.postMessage({
      type: 'halley:element-context',
      context: {
        file: meta.file,
        loc: meta.loc,
        route: currentRoute(),
        tagName: el.tagName.toLowerCase(),
        renderedText: ((el.innerText || imgAlt || '').trim()).slice(0, 300),
        outerHTML: el.outerHTML.slice(0, 1200),
        reason: info && info.editability === 'editable-static' ? 'selected' : 'dynamic',
        selectedText: selectedText || undefined,
      },
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    }, '*');
  }

  // ---------- Browse: the offer at a click on plain text or a picture ----------
  //
  // In Browse a click on a heading, a paragraph or a picture does nothing of its own, which left
  // people thinking the preview could not be edited. That click now answers: it outlines the piece
  // and offers "Edit it" (the editor switches to Edit with the piece selected, the caret where the
  // click was) and "Ask AI" (the piece is attached to the chat). Links, buttons, form fields and
  // anything else the page reacts to are left alone, and so is a click that selects text.

  const OFFER_SKIP_SELECTOR = 'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [onclick], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

  function hasOwnText(el) {
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) return true;
    }
    return false;
  }

  function hasTextSelection() {
    const s = window.getSelection();
    return Boolean(s && !s.isCollapsed && String(s).trim());
  }

  /** The piece a click in Browse is about, or null when the click is not an invitation to edit. */
  function offerCandidate(target) {
    if (!target || target.nodeType !== 1) return null;
    if (target.closest && target.closest(OFFER_SKIP_SELECTOR)) return null;
    const tag = target.tagName.toLowerCase();
    const isPicture = tag === 'img' || tag === 'picture';
    if (!isPicture && !hasOwnText(target)) return null;
    // The page made this clickable by its own means (a card that opens, a menu that toggles).
    if (getComputedStyle(target).cursor === 'pointer') return null;
    const resolved = resolveClickTarget(target);
    if (!resolved) return null;
    const first = resolved.blockPromote || resolved.inner;
    return { rawTarget: target, el: first.el, meta: first.meta };
  }

  /** What Edit would select for a click on rawTarget (the same choice as selectFromClick). */
  async function resolveOfferElement(rawTarget) {
    const resolved = resolveClickTarget(rawTarget);
    if (!resolved) return null;
    if (resolved.linkPromote) {
      return { el: resolved.linkPromote.el, meta: resolved.linkPromote.meta, info: await inspect(resolved.linkPromote.meta) };
    }
    if (resolved.blockPromote) {
      const blockInfo = await inspect(resolved.blockPromote.meta);
      if (blockInfo && blockInfo.editability === 'editable-static') {
        return { el: resolved.blockPromote.el, meta: resolved.blockPromote.meta, info: blockInfo };
      }
    }
    return { el: resolved.inner.el, meta: resolved.inner.meta, info: await inspect(resolved.inner.meta) };
  }

  function offerWord(el) {
    const kind = friendlyKind(el.tagName);
    if (kind === 'Heading') return 'heading';
    if (kind === 'Image') return 'picture';
    if (kind === 'List item') return 'list item';
    if (kind === 'Quote') return 'quote';
    if (kind === 'Caption') return 'caption';
    return 'text';
  }

  function openOffer(cand, clientX, clientY) {
    const token = ++offerToken;
    offer = {
      rawTarget: cand.rawTarget,
      el: cand.el,
      meta: cand.meta,
      px: clientX + window.scrollX,
      py: clientY + window.scrollY,
      token,
    };
    renderOffer();
    // Settle on the piece Edit would select: the whole heading when it can be typed in, else the part clicked.
    void resolveOfferElement(cand.rawTarget).then((res) => {
      if (!offer || offer.token !== token || !res) return;
      offer.el = res.el;
      offer.meta = res.meta;
      renderOffer();
    });
  }

  function renderOffer() {
    if (!offer) return;
    const question = 'Change this ' + offerWord(offer.el) + '?';
    offerQ.textContent = question;
    offerEl.setAttribute('aria-label', question);
    offerEl.classList.add('open');
    // placed now, not on the next frame: it must never show for a moment where the last one was
    layoutOffer();
    startLoop();
  }

  function closeOffer() {
    if (!offer) return;
    offer = null;
    offerToken++;
    layout();
  }

  function layoutOffer() {
    if (offer && (mode !== 'browse' || readOnly || !offer.el.isConnected)) offer = null;
    if (offer) {
      const r = offer.el.getBoundingClientRect();
      // scrolled out of sight: the offer has nothing to point at any more
      if (r.bottom < 0 || r.top > window.innerHeight || r.width <= 0) offer = null;
    }
    if (!offer) {
      offerBox.style.display = 'none';
      offerEl.classList.remove('open');
      return;
    }
    const r = offer.el.getBoundingClientRect();
    offerBox.style.display = 'block';
    place(offerBox, { left: r.left - 4, top: r.top - 3, width: r.width + 8, height: r.height + 6 });

    const narrow = isNarrowLayout();
    offerEl.classList.toggle('touch', narrow);
    if (narrow) {
      // docked above the bottom edge, where the selection bar sits in Edit
      offerEl.style.left = '';
      offerEl.style.top = '';
      offerEl.style.bottom = (touchLayout ? Math.max(26, safeAreaBottom + 10) : 12) + 'px';
      return;
    }
    offerEl.style.bottom = '';
    const pw = offerEl.offsetWidth || 300;
    const ph = offerEl.offsetHeight || 38;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cx = offer.px - window.scrollX;
    const cy = offer.py - window.scrollY;
    // Just under the piece when it ends near the click, else just under the click; above when there is no room below.
    let top = r.bottom - cy <= 120 ? r.bottom + 10 : cy + 18;
    if (top + ph > vh - 8) top = (cy - r.top <= 120 ? r.top : cy) - ph - 10;
    top = Math.max(8, Math.min(vh - ph - 8, top));
    const left = Math.max(8, Math.min(vw - pw - 8, cx - 28));
    offerEl.style.left = left + 'px';
    offerEl.style.top = top + 'px';
  }

  async function askFromOffer(cur) {
    const res = await resolveOfferElement(cur.rawTarget);
    const el = (res && res.el) || cur.el;
    const meta = (res && res.meta) || cur.meta;
    if (offer && offer.token === cur.token) closeOffer();
    if (!el || !meta || !el.isConnected) return;
    postElementContext(el, meta, res ? res.info : null, '', el.getBoundingClientRect());
  }

  // ---------- Range/Selection Controller ----------

  function handleSelectionChange() {
    if (!activeEl) {
      if (hasHighlightedText) {
        hasHighlightedText = false;
        if (selEl) renderToolbar();
      }
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!activeEl.contains(range.commonAncestorContainer)) return;

    savedRange = range.cloneRange();
    const nextHighlighted = !range.collapsed && range.toString().length > 0;
    if (nextHighlighted !== hasHighlightedText) {
      hasHighlightedText = nextHighlighted;
      if (nextHighlighted) {
        suppressAutoFormat = false;
        if (!touchLayout && openPopover && openPopover !== 'link' && !(openPopover === 'style' && stylePopMode === 'inline')) {
          closePopovers();
        }
      }
    }
    if (selEl) renderToolbar();
  }

  function restoreSelection() {
    if (!savedRange) return null;
    const sel = window.getSelection();
    if (!sel) return null;
    sel.removeAllRanges();
    sel.addRange(savedRange);
    return savedRange;
  }

  function unwrapNode(node) {
    const parent = node.parentNode;
    if (!parent) return;
    const first = node.firstChild;
    const last = node.lastChild;
    while (node.firstChild) {
      parent.insertBefore(node.firstChild, node);
    }
    parent.removeChild(node);
    if (first && last) {
      const r = document.createRange();
      r.setStartBefore(first);
      r.setEndAfter(last);
      const sel = window.getSelection();
      if (sel) { sel.removeAllRanges(); sel.addRange(r); }
      savedRange = r.cloneRange();
    }
  }

  function findEnclosingTag(node, tagNames, root) {
    if (!node || !root) return null;
    let cur = node.nodeType === 1 ? node : node.parentElement;
    while (cur && cur !== root && root.contains(cur)) {
      if (tagNames.includes(cur.tagName.toLowerCase())) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function cloneFormatShell(el) {
    const shell = el.cloneNode(false);
    if (shell.removeAttribute) {
      shell.removeAttribute('id');
      shell.removeAttribute('data-astro-source-file');
      shell.removeAttribute('data-astro-source-loc');
      shell.removeAttribute('contenteditable');
    }
    return shell;
  }

  function hasCustomInlineAttrs(el) {
    if (!el || !el.attributes) return false;
    for (let i = 0; i < el.attributes.length; i++) {
      const n = el.attributes[i].name.toLowerCase();
      if (n.indexOf('data-astro-') === 0 || n === 'contenteditable' || n === 'spellcheck') continue;
      return true;
    }
    return false;
  }

  function flattenMatchingInlineTags(frag, matchTags) {
    if (!frag || !frag.querySelectorAll) return;
    const nested = Array.from(frag.querySelectorAll(matchTags.join(',')));
    for (let i = 0; i < nested.length; i++) {
      const node = nested[i];
      if (hasCustomInlineAttrs(node)) continue;
      const parent = node.parentNode;
      if (!parent) continue;
      while (node.firstChild) {
        parent.insertBefore(node.firstChild, node);
      }
      parent.removeChild(node);
    }
  }

  function toggleInlineTag(tagName, aliases) {
    if (!activeEl) return;
    activeEl.focus();
    const range = restoreSelection() || (window.getSelection() && window.getSelection().rangeCount ? window.getSelection().getRangeAt(0) : null);
    if (!range || !activeEl.contains(range.commonAncestorContainer)) return;

    const matchTags = [tagName].concat(aliases || []);
    const existing = findEnclosingTag(range.commonAncestorContainer, matchTags, activeEl);
    if (existing) {
      if (range.collapsed || range.toString() === existing.textContent) {
        unwrapNode(existing);
        syncActiveFormatButtons();
        return;
      }
      // Partial selection inside an existing tag (e.g. "middle" inside <strong>first middle last</strong>):
      // split existing into [before][unformatted selection][after]!
      const parent = existing.parentNode;
      if (!parent) return;
      const beforeRange = document.createRange();
      beforeRange.setStart(existing, 0);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      const afterRange = document.createRange();
      afterRange.setStart(range.endContainer, range.endOffset);
      afterRange.setEnd(existing, existing.childNodes.length);

      const beforeFrag = beforeRange.extractContents();
      const midFrag = range.extractContents();
      const afterFrag = afterRange.extractContents();
      flattenMatchingInlineTags(midFrag, matchTags);

      if (beforeFrag.textContent.length > 0 || (beforeFrag.querySelector && beforeFrag.querySelector('br'))) {
        const beforeEl = cloneFormatShell(existing);
        beforeEl.appendChild(beforeFrag);
        parent.insertBefore(beforeEl, existing);
      }
      const firstMid = midFrag.firstChild;
      const lastMid = midFrag.lastChild;
      parent.insertBefore(midFrag, existing);
      if (afterFrag.textContent.length > 0 || (afterFrag.querySelector && afterFrag.querySelector('br'))) {
        const afterEl = cloneFormatShell(existing);
        afterEl.appendChild(afterFrag);
        parent.insertBefore(afterEl, existing);
      }
      parent.removeChild(existing);
      if (firstMid && lastMid) {
        const nextR = document.createRange();
        nextR.setStartBefore(firstMid);
        nextR.setEndAfter(lastMid);
        const sel = window.getSelection();
        if (sel) { sel.removeAllRanges(); sel.addRange(nextR); }
        savedRange = nextR.cloneRange();
      }
      syncActiveFormatButtons();
      return;
    }
    if (range.collapsed) return;

    const wrapper = document.createElement(tagName);
    copyAstroCid(activeEl, wrapper);
    const frag = range.extractContents();
    flattenMatchingInlineTags(frag, matchTags);
    wrapper.appendChild(frag);
    wrapper.normalize();
    range.insertNode(wrapper);

    const nextRange = document.createRange();
    nextRange.selectNodeContents(wrapper);
    const sel = window.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(nextRange); }
    savedRange = nextRange.cloneRange();
    syncActiveFormatButtons();
  }

  function applyInlineLink(rawHref, openNewTab) {
    if (!activeEl) return;
    activeEl.focus();
    const range = restoreSelection() || (window.getSelection() && window.getSelection().rangeCount ? window.getSelection().getRangeAt(0) : null);
    if (!range || !activeEl.contains(range.commonAncestorContainer)) return;
    const href = rawHref.startsWith('/') && !rawHref.startsWith('//') ? (BASE + rawHref) : rawHref;

    const existing = findEnclosingTag(range.commonAncestorContainer, ['a'], activeEl);
    if (existing) {
      existing.setAttribute('href', href);
      if (openNewTab) {
        existing.setAttribute('target', '_blank');
        existing.setAttribute('rel', 'noopener noreferrer');
      } else {
        existing.removeAttribute('target');
        existing.removeAttribute('rel');
      }
      syncActiveFormatButtons();
      return;
    }
    if (range.collapsed) return;

    const a = document.createElement('a');
    copyAstroCid(activeEl, a);
    a.setAttribute('href', href);
    if (openNewTab) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
    a.appendChild(range.extractContents());
    range.insertNode(a);

    const nextRange = document.createRange();
    nextRange.selectNodeContents(a);
    const sel = window.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(nextRange); }
    savedRange = nextRange.cloneRange();
    syncActiveFormatButtons();
  }

  function removeInlineLink() {
    if (!activeEl) return;
    activeEl.focus();
    const range = restoreSelection() || (window.getSelection() && window.getSelection().rangeCount ? window.getSelection().getRangeAt(0) : null);
    if (!range || !activeEl.contains(range.commonAncestorContainer)) return;
    const existing = findEnclosingTag(range.commonAncestorContainer, ['a'], activeEl);
    if (existing) unwrapNode(existing);
    syncActiveFormatButtons();
  }

  function insertLineBreakAtCaret() {
    if (!activeEl) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!activeEl.contains(range.commonAncestorContainer)) return;
    range.deleteContents();
    const br = document.createElement('br');
    range.insertNode(br);
    const next = document.createRange();
    next.setStartAfter(br);
    next.collapse(true);
    sel.removeAllRanges();
    sel.addRange(next);
    savedRange = next.cloneRange();
  }

  const PASTE_ALLOWED = {
    strong: 'strong', b: 'strong',
    em: 'em', i: 'em',
    u: 'u',
    s: 's', del: 's', strike: 's',
    code: 'code', small: 'small', sup: 'sup', sub: 'sub',
    br: 'br', a: 'a',
  };

  function sanitizePastedNode(node) {
    if (node.nodeType === 3) {
      return document.createTextNode(node.nodeValue || '');
    }
    if (node.nodeType !== 1) return null;
    const tag = node.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
      return null;
    }
    const mapped = PASTE_ALLOWED[tag];
    if (mapped === 'br') return document.createElement('br');
    if (mapped) {
      const el = document.createElement(mapped);
      if (mapped === 'a') {
        const href = (node.getAttribute('href') || '').trim();
        const lower = href.toLowerCase();
        if (href && !lower.startsWith('javascript:') && !lower.startsWith('data:') && !lower.startsWith('vbscript:')) {
          el.setAttribute('href', href);
        }
      }
      for (let i = 0; i < node.childNodes.length; i++) {
        const clean = sanitizePastedNode(node.childNodes[i]);
        if (clean) el.appendChild(clean);
      }
      return el;
    }
    const frag = document.createDocumentFragment();
    for (let i = 0; i < node.childNodes.length; i++) {
      const clean = sanitizePastedNode(node.childNodes[i]);
      if (clean) frag.appendChild(clean);
    }
    if ((tag === 'p' || tag === 'div' || tag === 'li') && node.nextSibling) {
      frag.appendChild(document.createElement('br'));
    }
    return frag;
  }

  document.addEventListener('paste', (e) => {
    if (!activeEl) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!activeEl.contains(range.commonAncestorContainer)) return;
    e.preventDefault();
    const dt = e.clipboardData;
    if (!dt) return;
    const html = dt.getData('text/html');
    const text = dt.getData('text/plain');
    const frag = document.createDocumentFragment();
    if (html) {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      for (let i = 0; i < tpl.content.childNodes.length; i++) {
        const clean = sanitizePastedNode(tpl.content.childNodes[i]);
        if (clean) frag.appendChild(clean);
      }
    } else if (text) {
      const lines = text.split(/\\r?\\n/);
      for (let i = 0; i < lines.length; i++) {
        if (i > 0) frag.appendChild(document.createElement('br'));
        frag.appendChild(document.createTextNode(lines[i]));
      }
    }
    range.deleteContents();
    const last = frag.lastChild;
    range.insertNode(frag);
    if (last) {
      const next = document.createRange();
      next.setStartAfter(last);
      next.collapse(true);
      sel.removeAllRanges();
      sel.addRange(next);
      savedRange = next.cloneRange();
    }
  });

  // ---------- Routes & Images Loaders ----------

  function displayRouteTitle(item) {
    const rawLabel = String(item.label || '').trim();
    const suffix = ' (' + item.route + ')';
    if (rawLabel && rawLabel !== item.route) {
      return rawLabel.endsWith(suffix) ? rawLabel.slice(0, -suffix.length) : rawLabel;
    }
    if (item.route === '/') return 'Home';
    const seg = item.route.split('/').filter(Boolean).pop() || item.route;
    if (seg.toLowerCase() === 'im-new') return "I'm New";
    return seg
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }

  function humanizeImageName(filename) {
    const dot = filename.lastIndexOf('.');
    const stem = (dot > 0 ? filename.slice(0, dot) : filename)
      .replace(/[-_]+/g, ' ')
      .trim();
    if (!stem) return filename;
    return stem.charAt(0).toUpperCase() + stem.slice(1);
  }

  async function loadRoutes() {
    if (cachedRoutes) return cachedRoutes;
    try {
      const res = await fetch(BASE + '/__editor/routes');
      const data = await res.json();
      cachedRoutes = Array.isArray(data.routes) ? data.routes : [];
    } catch (err) {
      console.warn('[halley-dev-edit] loading routes for the link picker failed', err);
      cachedRoutes = [];
    }
    return cachedRoutes;
  }

  function renderRoutes(filter) {
    const q = (filter || '').toLowerCase().trim();
    const items = (cachedRoutes || []).filter((r) =>
      r.route.toLowerCase().includes(q) || String(r.label || '').toLowerCase().includes(q)
    ).slice(0, 8);
    routeList.innerHTML = '';
    for (const item of items) {
      const btn = document.createElement('button');
      btn.className = 'route-item';
      btn.type = 'button';
      const titleSpan = document.createElement('span');
      titleSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      titleSpan.textContent = displayRouteTitle(item);
      const slugSpan = document.createElement('span');
      slugSpan.className = 'route-slug';
      slugSpan.textContent = item.route;
      btn.appendChild(titleSpan);
      btn.appendChild(slugSpan);
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        linkInput.value = item.route;
        applyLinkFromPop();
      });
      routeList.appendChild(btn);
    }
  }

  async function loadImages(force) {
    if (cachedImages && !force) return cachedImages;
    try {
      const res = await fetch(BASE + '/__editor/images');
      const data = await res.json();
      cachedImages = Array.isArray(data.images) ? data.images : [];
    } catch (err) {
      console.warn('[halley-dev-edit] loading site images failed', err);
      cachedImages = [];
    }
    return cachedImages;
  }

  function renderImageGrid(filter) {
    const q = (filter || '').toLowerCase().trim();
    const items = (cachedImages || []).filter((img) =>
      img.path.toLowerCase().includes(q) || img.filename.toLowerCase().includes(q)
    ).slice(0, 30);
    imgGrid.innerHTML = '';
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'grid-column:1/-1;font-size:11.5px;color:#A1A1AA;padding:8px 2px;';
      empty.textContent = 'No matching photos in the library';
      imgGrid.appendChild(empty);
      return;
    }
    for (const item of items) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'img-tile';
      tile.title = item.path;
      const im = document.createElement('img');
      im.src = BASE + item.path;
      im.alt = humanizeImageName(item.filename);
      im.loading = 'lazy';
      const cap = document.createElement('span');
      cap.textContent = humanizeImageName(item.filename);
      tile.appendChild(im);
      tile.appendChild(cap);
      tile.addEventListener('click', () => {
        void handleChosenImage(item.path, '');
      });
      imgGrid.appendChild(tile);
    }
  }

  // ---------- Source Map Shifting & Undo Helper ----------

  function snapshotFileLocs(targetFile) {
    const entries = [];
    const all = document.body ? document.body.querySelectorAll('*') : [];
    for (let i = 0; i < all.length; i++) {
      const m = metaOf(all[i]);
      if (m && m.file === targetFile) {
        entries.push({ el: all[i], loc: m.loc });
      }
    }
    return entries;
  }

  function restoreFileLocs(targetFile, entries) {
    for (const item of entries) {
      if (item.el) setElMeta(item.el, targetFile, item.loc);
    }
  }

  function shiftSourceMapLines(
    targetFile,
    topLineDelta,
    afterLine,
    afterLineDelta,
    sameLineEndCol,
    sameLineByteDelta,
    skipSet,
  ) {
    if (!topLineDelta && !afterLineDelta && !sameLineByteDelta) return;
    const all = document.body ? document.body.querySelectorAll('*') : [];
    const remapLoc = (loc) => {
      const parts = String(loc || '').split(':');
      const line = parseInt(parts[0], 10);
      const col = parts.length > 1 ? parseInt(parts[1], 10) : NaN;
      if (Number.isNaN(line)) return loc;
      let nextLine = line;
      let nextCol = col;
      if (line === afterLine && !Number.isNaN(col) && sameLineEndCol > 0 && col > sameLineEndCol) {
        nextCol = Math.max(1, col + sameLineByteDelta);
        if (afterLineDelta) nextLine += afterLineDelta;
      } else if (afterLineDelta && line > afterLine) {
        nextLine += afterLineDelta;
      }
      if (topLineDelta) nextLine += topLineDelta;
      if (!Number.isNaN(nextCol)) {
        const rest = parts.length > 2 ? ':' + parts.slice(2).join(':') : '';
        return nextLine + ':' + nextCol + rest;
      }
      return nextLine + (parts.length > 1 ? ':' + parts.slice(1).join(':') : '');
    };
    const nextKnown = new Map();
    for (let i = 0; i < all.length; i++) {
      const node = all[i];
      if (skipSet && skipSet.has(node)) continue;
      const m = metaOf(node);
      if (!m || m.file !== targetFile) continue;
      const nextLoc = remapLoc(m.loc);
      if (nextLoc !== m.loc) {
        const updated = { file: m.file, loc: nextLoc };
        sourceMap.set(node, updated);
        if (node.hasAttribute && node.hasAttribute('data-astro-source-loc')) {
          node.setAttribute('data-astro-source-loc', nextLoc);
        }
        nextKnown.set(keyOf(updated), node);
      }
    }
    if (selMeta && selMeta.file === targetFile && (!skipSet || !skipSet.has(selEl))) {
      selMeta = { file: selMeta.file, loc: remapLoc(selMeta.loc) };
    }
    for (const [k, v] of nextKnown.entries()) {
      knownEls.set(k, v);
    }
  }

  function pushClientUndo(entry) {
    // No id: the server recorded nothing for this save (no source change or coalesced back to original).
    if (!entry.id) {
      if (entry.coalesceKey && clientUndoStack.length > 0) {
        const top = clientUndoStack[clientUndoStack.length - 1];
        if (top && top.coalesceKey === entry.coalesceKey) {
          clientUndoStack.pop();
          clientRedoStack.length = 0;
        }
      }
      return;
    }
    const top = clientUndoStack[clientUndoStack.length - 1];
    if (top && top.id === entry.id) {
      top.summary = entry.summary;
      top.redoDom = entry.redoDom;
      clientRedoStack.length = 0;
      return;
    }
    clientUndoStack.push(entry);
    if (clientUndoStack.length > 40) clientUndoStack.shift();
    clientRedoStack.length = 0;
  }

  function pageRendersFile(relFile) {
    if (!relFile) return true;
    let trimmed = String(relFile);
    while (trimmed.startsWith('/')) trimmed = trimmed.slice(1);
    const all = document.body ? document.body.querySelectorAll('*') : [];
    for (let i = 0; i < all.length; i++) {
      const m = metaOf(all[i]);
      if (m && m.file && (m.file === trimmed || m.file.endsWith('/' + trimmed))) return true;
    }
    return false;
  }

  function tellReloading(cause) {
    window.parent.postMessage({ type: 'halley:reloading', cause }, window.location.origin);
  }

  function reloadWithToast(msg) {
    tellReloading('edit');
    try {
      sessionStorage.setItem('__halley_scroll_y', String(window.scrollY));
      sessionStorage.setItem('__halley_toast', String(msg || ''));
      if (hot) hot.rememberShown();
    } catch (err) {
      // Expected when storage is blocked (sandbox / privacy mode / quota): scroll and toast are not restored.
      if (!(err instanceof DOMException)) console.warn('[halley-dev-edit] saving reload state failed', err);
    }
    window.location.reload();
  }

  // Runs one DOM undo/redo step and scrolls what it changed into view when that is off screen.
  function runDomStep(step) {
    let records = [];
    const obs = typeof MutationObserver === 'function' ? new MutationObserver(() => {}) : null;
    if (obs && document.body) {
      obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    }
    try {
      step();
    } finally {
      if (obs) { records = obs.takeRecords(); obs.disconnect(); }
    }
    let target = null;
    for (let i = 0; i < records.length && !target; i++) {
      const r = records[i];
      if (r.type === 'attributes' && String(r.attributeName || '').indexOf('data-astro-source') === 0) continue;
      let node = r.type === 'childList' && r.addedNodes.length > 0 ? r.addedNodes[0] : r.target;
      if (node && node.nodeType !== 1) node = node.parentElement;
      if (node && node.isConnected && node !== host && !host.contains(node)) target = node;
    }
    if (!target || !target.getBoundingClientRect) return;
    const rect = target.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > visibleBottomY()) {
      target.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }

  // Undo/redo requests run strictly one after another so each DOM step pairs with its own server step.
  let undoRedoChain = Promise.resolve();
  function queueUndoRedo(direction) {
    undoRedoChain = undoRedoChain
      .then(() => applyUndoRedo(direction))
      .catch((err) => console.warn('[halley-dev-edit] ' + direction + ' failed', err));
    return undoRedoChain;
  }
  function performUndo() { return queueUndoRedo('undo'); }
  function performRedo() { return queueUndoRedo('redo'); }

  function formatUndoSummary(rawSummary) {
    const raw = String(rawSummary || '').trim();
    if (!raw) return 'edit';
    const base = raw.replace(/\s+in\s+[^\s]+$/, '');
    if (/^Inline edit$/i.test(base)) return 'text edit';
    if (/^Updated link$/i.test(base)) return 'link change';
    if (/^Replaced image$/i.test(base)) return 'image change';
    if (/^Updated image alt(?:\s+text)?$/i.test(base)) return 'alt text change';
    if (/^Updated style$/i.test(base)) return 'style change';
    let m = /^Duplicated\s+(.+)$/i.exec(base);
    if (m) return m[1] + ' copy';
    m = /^Deleted\s+(.+)$/i.exec(base);
    if (m) return m[1] + ' deletion';
    m = /^Moved\s+(.+)$/i.exec(base);
    if (m) return 'move ' + m[1];
    m = /^Added\s+(.+)$/i.exec(base);
    if (m) return 'new ' + m[1];
    return base;
  }

  async function applyUndoRedo(direction) {
    if (workspaceLocked || readOnly) return;
    if (activeEl) await finishEditing(true);
    const isUndo = direction === 'undo';
    const from = isUndo ? clientUndoStack : clientRedoStack;
    const to = isUndo ? clientRedoStack : clientUndoStack;
    const hotDone = beginHotEdit();
    try {
      const res = await fetch(BASE + (isUndo ? '/__editor/undo' : '/__editor/redo'), { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        const message = data.error || (isUndo ? 'Nothing to undo' : 'Nothing to redo');
        if (res.status === 404 && from.length > 0) {
          // The server has no such step although this page remembers one: its history was consumed
          // elsewhere (another tab or device), so what is on screen may be stale.
          clientUndoStack.length = 0;
          clientRedoStack.length = 0;
          reloadWithToast(message);
          return;
        }
        showToast(message);
        return;
      }
      hotDone({ file: data.relFile, hash: data.newFileHash });
      const summaryPhrase = formatUndoSummary(data.summary);
      const label = (isUndo ? 'Undid: ' : 'Redid: ') + summaryPhrase;
      const notifyParent = () => {
        window.parent.postMessage({
          type: 'halley:patch-saved',
          file: data.relFile || '',
          loc: '',
          summary: (isUndo ? 'Undid ' : 'Redid ') + summaryPhrase,
        }, window.location.origin);
      };
      const entry = from[from.length - 1];
      if (!entry || entry.id !== data.id) {
        // The server restored a step this page holds no DOM step for: it was made before a reload,
        // on another page, or in another tab. Never pop an unrelated local step for it.
        clientUndoStack.length = 0;
        clientRedoStack.length = 0;
        invalidateInspectCache(data.relFile || undefined);
        notifyParent();
        if (pageRendersFile(data.relFile)) {
          reloadWithToast(label);
          return;
        }
        showToast(label + ' (on another page)');
        return;
      }
      from.pop();
      runDomStep(isUndo ? entry.undoDom : entry.redoDom);
      to.push(entry);
      invalidateInspectCache(data.relFile || undefined);
      closePopovers();
      layout();
      showToast(label, isUndo ? 'redo' : 'undo');
      notifyParent();
      if (selEl && !selEl.isConnected) {
        selEl = null; selMeta = null; selInfo = null;
      } else if (selEl && selMeta) {
        selMeta = metaOf(selEl) || selMeta;
        selInfo = await inspect(selMeta, { force: true });
        renderToolbar();
        layout();
      }
    } catch (err) {
      console.warn('[halley-dev-edit] ' + direction + ' request failed', err);
      showToast(isUndo ? 'Could not undo' : 'Could not redo');
    } finally {
      hotDone();
    }
  }

  // ---------- Server Mutations ----------

  async function runMutation(mutation, opts) {
    const keepPopoverOpen = Boolean(opts && opts.keepPopoverOpen);
    if (activeEl) await finishEditing(true, { keepPopoverOpen });
    if (!selEl || !selMeta || !selInfo) return null;
    if (workspaceLocked || readOnly) return null;
    const el = selEl;
    const meta = selMeta;
    const expectedOuterHash = selInfo.outerSnapshotHash || selInfo.snapshotHash || '';
    const coalesceKey = opts && opts.coalesceKey ? String(opts.coalesceKey) : undefined;

    const beforeLocs = snapshotFileLocs(meta.file);
    const hotDone = beginHotEdit(selInfo.fileHash);

    try {
      const res = await fetch(BASE + '/__editor/mutate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file: meta.file,
          loc: meta.loc,
          expectedOuterHash,
          fileHash: selInfo.fileHash || undefined,
          coalesceKey,
          mutation,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 409) invalidateInspectCache(meta.file);
        showToast(data.error || 'Could not apply change');
        window.parent.postMessage({ type: 'halley:edit-error', message: data.error || 'Could not apply change' }, window.location.origin);
        return null;
      }

      hotDone({ file: data.relFile, hash: data.newFileHash, previousHash: data.previousFileHash });

      const file = meta.file;
      invalidateInspectCache(file);
      const peers = findAllMatchingElements(file, meta.loc);
      if (!peers.includes(el)) peers.unshift(el);

      if (mutation.kind === 'set-link') {
        const prevAttrs = peers.map((node) => ({
          node,
          href: node.getAttribute('href'),
          target: node.getAttribute('target'),
          rel: node.getAttribute('rel'),
        }));
        const applyDom = () => {
          for (let i = 0; i < peers.length; i++) {
            const p = peers[i];
            if (data.resolvedHref !== undefined) p.setAttribute('href', data.resolvedHref);
            if (data.appliedTarget) {
              p.setAttribute('target', data.appliedTarget);
              p.setAttribute('rel', data.appliedRel || 'noopener noreferrer');
            } else if (mutation.openInNewTab === false) {
              p.removeAttribute('target');
              p.removeAttribute('rel');
            }
          }
        };
        applyDom();
        shiftSourceMapLines(file, Number(data.topLineDelta || 0), Number(data.afterLine || 0), Number(data.afterLineDelta || 0), Number(data.sameLineEndCol || 0), Number(data.sameLineByteDelta || 0));
        if (data.newLoc) {
          for (let i = 0; i < peers.length; i++) setElMeta(peers[i], file, data.newLoc);
        }
        const afterLocs = snapshotFileLocs(file);
        pushClientUndo({
          id: data.undoId,
          coalesceKey,
          summary: data.summary,
          undoDom: () => {
            for (let i = 0; i < prevAttrs.length; i++) {
              const item = prevAttrs[i];
              if (item.href === null) item.node.removeAttribute('href'); else item.node.setAttribute('href', item.href);
              if (item.target === null) item.node.removeAttribute('target'); else item.node.setAttribute('target', item.target);
              if (item.rel === null) item.node.removeAttribute('rel'); else item.node.setAttribute('rel', item.rel);
            }
            restoreFileLocs(file, beforeLocs);
          },
          redoDom: () => { applyDom(); restoreFileLocs(file, afterLocs); },
        });
      } else if (mutation.kind === 'set-image') {
        const prevAttrs = peers.map((node) => ({
          node,
          src: node.getAttribute('src'),
          alt: node.getAttribute('alt'),
        }));
        const applyDom = () => {
          for (let i = 0; i < peers.length; i++) {
            const p = peers[i];
            if (data.resolvedSrc !== undefined) p.setAttribute('src', data.resolvedSrc);
            if (data.appliedAlt !== undefined) p.setAttribute('alt', data.appliedAlt);
          }
        };
        applyDom();
        shiftSourceMapLines(file, Number(data.topLineDelta || 0), Number(data.afterLine || 0), Number(data.afterLineDelta || 0), Number(data.sameLineEndCol || 0), Number(data.sameLineByteDelta || 0));
        if (data.newLoc) {
          for (let i = 0; i < peers.length; i++) setElMeta(peers[i], file, data.newLoc);
        }
        const afterLocs = snapshotFileLocs(file);
        pushClientUndo({
          id: data.undoId,
          coalesceKey,
          summary: data.summary,
          undoDom: () => {
            for (let i = 0; i < prevAttrs.length; i++) {
              const item = prevAttrs[i];
              if (item.src === null) item.node.removeAttribute('src'); else item.node.setAttribute('src', item.src);
              if (item.alt === null) item.node.removeAttribute('alt'); else item.node.setAttribute('alt', item.alt);
            }
            restoreFileLocs(file, beforeLocs);
          },
          redoDom: () => { applyDom(); restoreFileLocs(file, afterLocs); },
        });
      } else if (mutation.kind === 'set-style') {
        const prevAttrs = peers.map((node) => ({
          node,
          cls: node.getAttribute('class'),
        }));
        const applyDom = () => {
          for (let i = 0; i < peers.length; i++) {
            const p = peers[i];
            if (data.appliedClass) p.setAttribute('class', data.appliedClass);
            else p.removeAttribute('class');
          }
        };
        applyDom();
        await refreshStylesheets(file);
        shiftSourceMapLines(file, Number(data.topLineDelta || 0), Number(data.afterLine || 0), Number(data.afterLineDelta || 0), Number(data.sameLineEndCol || 0), Number(data.sameLineByteDelta || 0));
        if (data.newLoc) {
          for (let i = 0; i < peers.length; i++) setElMeta(peers[i], file, data.newLoc);
        }
        const afterLocs = snapshotFileLocs(file);
        pushClientUndo({
          id: data.undoId,
          coalesceKey,
          summary: data.summary,
          undoDom: () => {
            for (let i = 0; i < prevAttrs.length; i++) {
              const item = prevAttrs[i];
              if (item.cls === null) item.node.removeAttribute('class'); else item.node.setAttribute('class', item.cls);
            }
            restoreFileLocs(file, beforeLocs);
            void refreshStylesheets(file);
          },
          redoDom: () => {
            applyDom();
            restoreFileLocs(file, afterLocs);
            void refreshStylesheets(file);
          },
        });
      } else if (mutation.kind === 'duplicate') {
        const parent = el.parentNode;
        const clone = cloneWithSourceMap(el);
        stripContentEditableAttrs(clone);
        if (clone.removeAttribute) clone.removeAttribute('id');
        const idNodes = clone.querySelectorAll ? clone.querySelectorAll('[id]') : [];
        for (let i = 0; i < idNodes.length; i++) idNodes[i].removeAttribute('id');
        if (parent) parent.insertBefore(clone, el.nextSibling);
        const skipSet = new Set([clone]);
        const cloneDesc = clone.querySelectorAll ? clone.querySelectorAll('*') : [];
        for (let i = 0; i < cloneDesc.length; i++) skipSet.add(cloneDesc[i]);
        shiftSourceMapLines(file, Number(data.topLineDelta || 0), Number(data.afterLine || 0), Number(data.afterLineDelta || 0), Number(data.sameLineEndCol || 0), Number(data.sameLineByteDelta || 0), skipSet);
        remapSubtreeByLocMap(clone, file, data.prevSubtreeLocs, data.subtreeLocs || [data.newLoc]);
        const afterLocs = snapshotFileLocs(file);
        pushClientUndo({
          id: data.undoId,
          coalesceKey,
          summary: data.summary,
          undoDom: () => {
            if (clone.parentNode) clone.parentNode.removeChild(clone);
            restoreFileLocs(file, beforeLocs);
          },
          redoDom: () => {
            if (parent) parent.insertBefore(clone, el.nextSibling);
            restoreFileLocs(file, afterLocs);
          },
        });
        await selectElement(clone, { file, loc: data.newLoc }, { allowEdit: false });
      } else if (mutation.kind === 'delete') {
        const parent = el.parentNode;
        const nextSib = el.nextSibling;
        if (parent) parent.removeChild(el);
        shiftSourceMapLines(file, Number(data.topLineDelta || 0), Number(data.afterLine || 0), Number(data.afterLineDelta || 0), Number(data.sameLineEndCol || 0), Number(data.sameLineByteDelta || 0));
        const afterLocs = snapshotFileLocs(file);
        pushClientUndo({
          id: data.undoId,
          coalesceKey,
          summary: data.summary,
          undoDom: () => {
            if (parent) parent.insertBefore(el, nextSib);
            restoreFileLocs(file, beforeLocs);
          },
          redoDom: () => {
            if (el.parentNode) el.parentNode.removeChild(el);
            restoreFileLocs(file, afterLocs);
          },
        });
        selEl = null; selMeta = null; selInfo = null;
        closePopovers();
        layout();
      } else if (mutation.kind === 'move') {
        const parent = el.parentNode;
        const sib = mutation.direction === 'up' ? el.previousElementSibling : el.nextElementSibling;
        if (parent && sib) {
          if (mutation.direction === 'up') {
            parent.insertBefore(el, sib);
          } else {
            parent.insertBefore(sib, el);
          }
          remapSubtreeByLocMap(el, file, data.prevSubtreeLocs, data.subtreeLocs || [data.newLoc]);
          if (data.swappedSubtreeLocs) {
            remapSubtreeByLocMap(sib, file, data.prevSwappedSubtreeLocs, data.swappedSubtreeLocs);
          }
          const afterLocs = snapshotFileLocs(file);
          pushClientUndo({
            id: data.undoId,
            coalesceKey,
            summary: data.summary,
            undoDom: () => {
              if (mutation.direction === 'up') parent.insertBefore(sib, el);
              else parent.insertBefore(el, sib);
              restoreFileLocs(file, beforeLocs);
            },
            redoDom: () => {
              if (mutation.direction === 'up') parent.insertBefore(el, sib);
              else parent.insertBefore(sib, el);
              restoreFileLocs(file, afterLocs);
            },
          });
          selMeta = { file, loc: data.newLoc };
        }
      } else if (mutation.kind === 'add-block') {
        const parent = el.parentNode;
        const tpl = document.createElement('template');
        tpl.innerHTML = data.insertedHtml || '';
        const inserted = tpl.content.firstElementChild;
        if (parent && inserted) {
          copyAstroCid(el, inserted);
          parent.insertBefore(inserted, el.nextSibling);
          const skipSet = new Set([inserted]);
          const insDesc = inserted.querySelectorAll ? inserted.querySelectorAll('*') : [];
          for (let i = 0; i < insDesc.length; i++) skipSet.add(insDesc[i]);
          shiftSourceMapLines(file, Number(data.topLineDelta || 0), Number(data.afterLine || 0), Number(data.afterLineDelta || 0), Number(data.sameLineEndCol || 0), Number(data.sameLineByteDelta || 0), skipSet);
          applySubtreeLocs(inserted, file, data.subtreeLocs || [data.newLoc], true);
          await refreshStylesheets(file);
          const afterLocs = snapshotFileLocs(file);
          pushClientUndo({
            id: data.undoId,
            coalesceKey,
            summary: data.summary,
            undoDom: () => {
              if (inserted.parentNode) inserted.parentNode.removeChild(inserted);
              restoreFileLocs(file, beforeLocs);
            },
            redoDom: () => {
              if (parent) parent.insertBefore(inserted, el.nextSibling);
              restoreFileLocs(file, afterLocs);
              void refreshStylesheets(file);
            },
          });
          const allowEdit = !touchLayout && mutation.blockKind !== 'image';
          await selectElement(inserted, { file, loc: data.newLoc }, { allowEdit });
        }
      }

      if (selEl === el && selMeta) {
        selMeta = metaOf(el) || selMeta;
        selInfo = await inspect(selMeta);
        renderToolbar();
        if (keepPopoverOpen && openPopover === 'style') {
          renderStylePopoverContent();
          layout();
        }
      }
      // Also while the Style panel stays open: on a phone this toast is the quick way to undo.
      showToast('Saved', true);
      window.parent.postMessage({
        type: 'halley:patch-saved',
        file,
        loc: data.newLoc || meta.loc,
        summary: data.summary || ('Edited ' + file),
      }, window.location.origin);
      return data;
    } catch (err) {
      console.warn('[halley-dev-edit] saving element change failed', err);
      showToast('Network error while saving');
      return null;
    } finally {
      hotDone();
    }
  }

  // ---------- Popover Openers & Handlers ----------

  async function openLinkPopover(modeKind, triggerEl) {
    linkPopMode = modeKind;
    await loadRoutes();
    let existingHref = '';
    let existingNewTab = false;
    setSheetTitle(linkPopTitle, 'Page or URL');
    if (modeKind === 'element' && selInfo && selInfo.capabilities && selInfo.capabilities.link) {
      existingHref = selInfo.capabilities.link.href || '';
      existingNewTab = selInfo.capabilities.link.target === '_blank';
      linkRemoveBtn.style.display = 'none';
    } else {
      linkRemoveBtn.style.display = '';
      const sel = window.getSelection();
      if (sel && sel.anchorNode && activeEl) {
        const a = findEnclosingTag(sel.anchorNode, ['a'], activeEl);
        if (a) {
          existingHref = a.getAttribute('href') || '';
          if (BASE && existingHref.startsWith(BASE)) existingHref = existingHref.slice(BASE.length) || '/';
          existingNewTab = a.getAttribute('target') === '_blank';
        }
      }
    }
    linkInput.value = existingHref;
    linkNewTab.checked = existingNewTab;
    linkPopInitialHref = existingHref;
    linkPopInitialNewTab = existingNewTab;
    renderRoutes('');
    showPopover('link', triggerEl);
    setTimeout(() => linkInput.focus(), 10);
  }

  function applyLinkFromPop() {
    const raw = linkInput.value.trim();
    const openNewTab = Boolean(linkNewTab.checked);
    closePopovers();
    if (!raw) return;
    if (linkPopMode === 'element') {
      void runMutation({ kind: 'set-link', href: raw, openInNewTab: openNewTab });
    } else {
      applyInlineLink(raw, openNewTab);
    }
  }

  function setSheetTitle(titleEl, suffix) {
    if (!titleEl) return;
    if (isNarrowLayout() && selEl) {
      const kind = friendlyKind(selEl.tagName.toLowerCase());
      titleEl.innerHTML = '<span class="pop-ctx-prefix">' + escapeHtmlText(kind) + ' &middot; </span>' + escapeHtmlText(suffix);
    } else {
      titleEl.textContent = suffix;
    }
  }

  async function openImagePopover(modeKind, triggerEl) {
    imgPopMode = modeKind;
    setSheetTitle(imgPopTitle, modeKind === 'add-block' ? 'Insert photo' : 'Replace photo');
    imgSearch.value = '';
    showPopover('image', triggerEl);
    await loadImages(false);
    renderImageGrid('');
  }

  async function handleChosenImage(publicPath, altText) {
    closePopovers();
    if (imgPopMode === 'add-block') {
      await runMutation({ kind: 'add-block', blockKind: 'image', imageSrc: publicPath, imageAlt: altText || '' });
    } else {
      await runMutation({ kind: 'set-image', src: publicPath });
    }
  }

  async function handleUploadFile(file) {
    if (!file) return;
    showToast('Uploading photo…');
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (selInfo && selInfo.capabilities && selInfo.capabilities.image && selInfo.capabilities.image.src) {
        fd.append('existingSrc', selInfo.capabilities.image.src);
      }
      const res = await fetch(BASE + '/__editor/upload-image', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok || !data.publicPath) {
        showToast(data.error || 'Photo upload failed');
        return;
      }
      cachedImages = null;
      await handleChosenImage(data.publicPath, '');
    } catch (err) {
      console.warn('[halley-dev-edit] uploading image failed', err);
      showToast('Network error uploading photo');
    }
  }

  function openAltPopover(triggerEl) {
    const curAlt = (selInfo && selInfo.capabilities && selInfo.capabilities.image && selInfo.capabilities.image.alt) || (selEl && selEl.getAttribute('alt')) || '';
    setSheetTitle(altPopTitle, 'Alt text');
    altInput.value = curAlt;
    altPopInitial = curAlt;
    showPopover('alt', triggerEl);
    setTimeout(() => altInput.focus(), 10);
  }

  function saveAltFromPop() {
    const val = altInput.value;
    closePopovers();
    void runMutation({ kind: 'set-image', alt: val });
  }

  // "Done" in a panel's header (phones). On the link and alt-text panels it keeps what was typed,
  // as Apply and Save do: tapping Done must not throw the typing away. A field left as it was
  // (or an empty address) has nothing to save, so the panel just closes, as it does elsewhere.
  function donePopover() {
    if (openPopover === 'link') {
      const raw = linkInput.value.trim();
      const changed = raw !== linkPopInitialHref || Boolean(linkNewTab.checked) !== linkPopInitialNewTab;
      if (raw && changed) {
        applyLinkFromPop();
        return;
      }
    } else if (openPopover === 'alt' && altInput.value !== altPopInitial) {
      saveAltFromPop();
      return;
    }
    closePopovers();
  }

  // ---------- Curated Typography Helpers (Client Parity + Contrast + Inline Spans) ----------

  const CLIENT_FONT_WEIGHT_SET = new Set([
    'font-thin', 'font-extralight', 'font-light', 'font-normal', 'font-medium',
    'font-semibold', 'font-bold', 'font-extrabold', 'font-black',
    'font-stretch-ultra-condensed', 'font-stretch-extra-condensed', 'font-stretch-condensed',
    'font-stretch-semi-condensed', 'font-stretch-normal', 'font-stretch-semi-expanded',
    'font-stretch-expanded', 'font-stretch-extra-expanded', 'font-stretch-ultra-expanded',
  ]);

  const CLIENT_NON_COLOR_TEXT_SET = new Set([
    'text-left', 'text-center', 'text-right', 'text-justify', 'text-start', 'text-end',
    'text-wrap', 'text-nowrap', 'text-balance', 'text-pretty', 'text-ellipsis', 'text-clip',
    'text-xs', 'text-sm', 'text-base', 'text-lg', 'text-xl',
    'text-2xl', 'text-3xl', 'text-4xl', 'text-5xl', 'text-6xl', 'text-7xl', 'text-8xl', 'text-9xl',
  ]);

  const CLIENT_SIZE_SUFFIX_SET = new Set([
    'text-xs', 'text-sm', 'text-base', 'text-lg', 'text-xl',
    'text-2xl', 'text-3xl', 'text-4xl', 'text-5xl', 'text-6xl', 'text-7xl', 'text-8xl', 'text-9xl',
  ]);

  function splitClassTokens(raw) {
    return String(raw || '').trim().split(/\\s+/).filter(Boolean);
  }

  function stripVariantPrefix(tok) {
    const idx = tok.lastIndexOf(':');
    return idx >= 0 ? tok.slice(idx + 1) : tok;
  }

  function buildPresetTokenSets(presets) {
    const fontTokens = new Set();
    const sizeTokens = new Set();
    const colorTokens = new Set();
    if (presets) {
      const fonts = presets.fonts || [];
      for (let i = 0; i < fonts.length; i++) {
        splitClassTokens(fonts[i].className).forEach((t) => fontTokens.add(t));
      }
      const sizes = presets.textSizes || [];
      for (let i = 0; i < sizes.length; i++) {
        splitClassTokens(sizes[i].className).forEach((t) => sizeTokens.add(t));
      }
      const colors = presets.textColors || [];
      for (let i = 0; i < colors.length; i++) {
        splitClassTokens(colors[i].className).forEach((t) => colorTokens.add(t));
      }
    }
    return { fontTokens, sizeTokens, colorTokens };
  }

  function isClientFontClass(tok, known) {
    const base = stripVariantPrefix(tok);
    if (known && (known.has(tok) || known.has(base))) return true;
    if (!base.startsWith('font-')) return false;
    if (CLIENT_FONT_WEIGHT_SET.has(base)) return false;
    if (/^font-\\[\\d+\\]$/.test(base)) return false;
    return /^font-[a-z][a-z0-9-]*$/.test(base);
  }

  function isClientSizeClass(tok, known) {
    if (known && known.has(tok)) return true;
    const base = stripVariantPrefix(tok);
    if (CLIENT_SIZE_SUFFIX_SET.has(base)) return true;
    if (base.startsWith('text-[') && base.endsWith(']')) {
      const inner = base.slice(6, -1).toLowerCase();
      return (
        inner.startsWith('clamp(') ||
        inner.startsWith('length:') ||
        /^[0-9.]+(?:px|rem|em|vw|vh|ch|%)$/.test(inner)
      );
    }
    return false;
  }

  function isClientColorClass(tok, known) {
    if (known && known.has(tok)) return true;
    const base = stripVariantPrefix(tok);
    if (!base.startsWith('text-')) return false;
    if (CLIENT_NON_COLOR_TEXT_SET.has(base)) return false;
    if (isClientSizeClass(tok, null)) return false;
    if (base.startsWith('text-[') && base.endsWith(']')) {
      const inner = base.slice(6, -1).toLowerCase();
      return (
        inner.startsWith('#') ||
        inner.startsWith('rgb(') ||
        inner.startsWith('rgba(') ||
        inner.startsWith('hsl(') ||
        inner.startsWith('hsla(') ||
        inner.startsWith('oklch(') ||
        inner.startsWith('oklab(') ||
        inner.startsWith('color(') ||
        inner.startsWith('var(')
      );
    }
    return /^text-[a-z][a-z0-9-]*$/.test(base.split('/')[0]);
  }

  function matchPresetId(tokens, presetsList) {
    if (!Array.isArray(presetsList) || presetsList.length === 0) return null;
    const set = new Set(tokens);
    let best = null;
    let bestLen = 0;
    for (let i = 0; i < presetsList.length; i++) {
      const p = presetsList[i];
      const pTokens = splitClassTokens(p.className);
      if (pTokens.length === 0) continue;
      let allMatch = true;
      for (let j = 0; j < pTokens.length; j++) {
        if (!set.has(pTokens[j])) { allMatch = false; break; }
      }
      if (allMatch && pTokens.length > bestLen) {
        best = p.id;
        bestLen = pTokens.length;
      }
    }
    return best;
  }

  function detectInlineTypographyOnEl(el, presets) {
    const tokens = splitClassTokens(el && el.getAttribute ? el.getAttribute('class') : '');
    const sets = buildPresetTokenSets(presets);
    const font = matchPresetId(tokens, presets && presets.fonts);
    const textSize = matchPresetId(tokens, presets && presets.textSizes);
    const textColor = matchPresetId(tokens, presets && presets.textColors);
    const fontCustom = !font && tokens.some((t) => isClientFontClass(t, sets.fontTokens));
    const textSizeCustom = !textSize && tokens.some((t) => isClientSizeClass(t, sets.sizeTokens));
    const textColorCustom = !textColor && tokens.some((t) => isClientColorClass(t, sets.colorTokens));
    return { font, textSize, textColor, fontCustom, textSizeCustom, textColorCustom };
  }

  function parseCssColorToRgba(cssStr) {
    const s = String(cssStr || '').trim();
    if (!s || s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const rgbMatch = s.match(/^rgba?\\(\\s*([0-9.]+)[,\\s]+([0-9.]+)[,\\s]+([0-9.]+)(?:\\s*[,/]\\s*([0-9.]+%?))?\\s*\\)$/i);
    if (rgbMatch) {
      let a = 1;
      if (rgbMatch[4] !== undefined) {
        a = rgbMatch[4].endsWith('%') ? parseFloat(rgbMatch[4]) / 100 : parseFloat(rgbMatch[4]);
      }
      return {
        r: Math.max(0, Math.min(255, parseFloat(rgbMatch[1]))),
        g: Math.max(0, Math.min(255, parseFloat(rgbMatch[2]))),
        b: Math.max(0, Math.min(255, parseFloat(rgbMatch[3]))),
        a: Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1,
      };
    }
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        return {
          r: parseInt(hex[0] + hex[0], 16),
          g: parseInt(hex[1] + hex[1], 16),
          b: parseInt(hex[2] + hex[2], 16),
          a: 1,
        };
      }
      if (hex.length === 6 || hex.length === 8) {
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
          a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
      }
    }
    try {
      const probe = document.createElement('span');
      probe.style.color = s;
      probe.style.display = 'none';
      document.body.appendChild(probe);
      const resolved = getComputedStyle(probe).color;
      document.body.removeChild(probe);
      if (resolved && resolved !== s) return parseCssColorToRgba(resolved);
    } catch (err) {
      console.warn('[halley-dev-edit] color probe failed', err);
    }
    return null;
  }

  function relativeLuminance(r, g, b) {
    const lin = (c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function contrastRatio(l1, l2) {
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function estimateBackdropLuminance(el) {
    if (!el || !el.getBoundingClientRect) return null;
    const targetRect = el.getBoundingClientRect();
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        return null;
      }
      // Check for overlapping media (hero <img>/<video>/<picture>) or positioned scrim siblings behind text
      if (cur !== el && cur.children && cur.children.length > 1) {
        for (let i = 0; i < cur.children.length; i++) {
          const sib = cur.children[i];
          if (sib === el || sib.contains(el)) continue;
          const tag = sib.tagName;
          const scs = getComputedStyle(sib);
          const isBgMedia = tag === 'IMG' || tag === 'VIDEO' || tag === 'PICTURE' || (scs.position === 'absolute' && (scs.backgroundImage !== 'none' || sib.querySelector('img, video')));
          if (isBgMedia) {
            const sr = sib.getBoundingClientRect();
            if (sr.width > 0 && sr.height > 0 && rectsOverlap(targetRect, sr)) {
              return null;
            }
          }
        }
      }
      const rgba = parseCssColorToRgba(cs.backgroundColor);
      if (rgba && rgba.a > 0.01) {
        layers.push(rgba);
        if (rgba.a >= 0.99) break;
      }
      cur = cur.parentElement;
    }
    // Composite from bottom (white page default) to top
    let r = 255, g = 255, b = 255;
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      const a = l.a;
      r = l.r * a + r * (1 - a);
      g = l.g * a + g * (1 - a);
      b = l.b * a + b * (1 - a);
    }
    return relativeLuminance(r, g, b);
  }

  function computeNextInlineClassString(currentClass, update, presets) {
    const sets = buildPresetTokenSets(presets);
    let tokens = splitClassTokens(currentClass);
    if (update.font !== undefined) {
      tokens = tokens.filter((t) => !isClientFontClass(t, sets.fontTokens));
      if (update.font) {
        const p = (presets.fonts || []).find((x) => x.id === update.font);
        if (p) tokens = tokens.concat(splitClassTokens(p.className));
      }
    }
    if (update.textSize !== undefined) {
      tokens = tokens.filter((t) => !isClientSizeClass(t, sets.sizeTokens));
      if (update.textSize) {
        const p = (presets.textSizes || []).find((x) => x.id === update.textSize);
        if (p) tokens = tokens.concat(splitClassTokens(p.className));
      }
    }
    if (update.textColor !== undefined) {
      tokens = tokens.filter((t) => !isClientColorClass(t, sets.colorTokens));
      if (update.textColor) {
        const p = (presets.textColors || []).find((x) => x.id === update.textColor);
        if (p) tokens = tokens.concat(splitClassTokens(p.className));
      }
    }
    return tokens.join(' ').trim();
  }

  function applyClassesToInlineEl(el, update, presets) {
    const nextCls = computeNextInlineClassString(el.getAttribute('class') || '', update, presets);
    if (nextCls) {
      el.setAttribute('class', nextCls);
    } else {
      el.removeAttribute('class');
    }
    if (el.tagName.toLowerCase() === 'span' && !hasCustomInlineAttrs(el)) {
      unwrapNode(el);
      return null;
    }
    return el;
  }

  function stripManagedFromNestedSpans(frag, update, presets) {
    if (!frag || !frag.querySelectorAll) return;
    const nested = Array.from(frag.querySelectorAll('span'));
    const clearUpdate = {};
    if (update.font !== undefined) clearUpdate.font = null;
    if (update.textSize !== undefined) clearUpdate.textSize = null;
    if (update.textColor !== undefined) clearUpdate.textColor = null;
    for (let i = 0; i < nested.length; i++) {
      const node = nested[i];
      const nextCls = computeNextInlineClassString(node.getAttribute('class') || '', clearUpdate, presets);
      if (nextCls) node.setAttribute('class', nextCls);
      else node.removeAttribute('class');
      if (!hasCustomInlineAttrs(node) && node.parentNode) {
        const parent = node.parentNode;
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        parent.removeChild(node);
      }
    }
  }

  function mergeAdjacentIdenticalSpans(spanEl) {
    if (!spanEl || !spanEl.parentNode || spanEl.tagName.toLowerCase() !== 'span') return spanEl;
    const cls = spanEl.getAttribute('class') || '';
    const prev = spanEl.previousSibling;
    if (prev && prev.nodeType === 1 && prev.tagName.toLowerCase() === 'span' && (prev.getAttribute('class') || '') === cls) {
      while (spanEl.firstChild) prev.appendChild(spanEl.firstChild);
      spanEl.parentNode.removeChild(spanEl);
      spanEl = prev;
    }
    const next = spanEl.nextSibling;
    if (next && next.nodeType === 1 && next.tagName.toLowerCase() === 'span' && (next.getAttribute('class') || '') === cls) {
      while (next.firstChild) spanEl.appendChild(next.firstChild);
      next.parentNode.removeChild(next);
    }
    spanEl.normalize();
    return spanEl;
  }

  function applyInlineTypography(update) {
    if (!activeEl) return;
    const st = selInfo && selInfo.capabilities && selInfo.capabilities.style;
    const presets = (st && st.presets) || null;
    if (!presets) return;
    activeEl.focus();
    const range = restoreSelection() || (window.getSelection() && window.getSelection().rangeCount ? window.getSelection().getRangeAt(0) : null);
    if (!range || !activeEl.contains(range.commonAncestorContainer)) return;

    const existingSpan = findEnclosingTag(range.commonAncestorContainer, ['span'], activeEl);
    const existingLink = findEnclosingTag(range.commonAncestorContainer, ['a'], activeEl);

    if (range.collapsed) {
      if (existingSpan) {
        applyClassesToInlineEl(existingSpan, update, presets);
      } else if (existingLink) {
        applyClassesToInlineEl(existingLink, update, presets);
      } else {
        showToast('Highlight text to style specific words');
        return;
      }
      syncActiveFormatButtons();
      void refreshStylesheets(selMeta && selMeta.file);
      return;
    }

    if (existingLink && range.toString() === existingLink.textContent) {
      applyClassesToInlineEl(existingLink, update, presets);
      syncActiveFormatButtons();
      void refreshStylesheets(selMeta && selMeta.file);
      return;
    }

    if (existingSpan && range.toString() === existingSpan.textContent) {
      const updated = applyClassesToInlineEl(existingSpan, update, presets);
      if (updated) {
        const merged = mergeAdjacentIdenticalSpans(updated);
        const nr = document.createRange();
        nr.selectNodeContents(merged);
        const sel = window.getSelection();
        if (sel) { sel.removeAllRanges(); sel.addRange(nr); }
        savedRange = nr.cloneRange();
      }
      syncActiveFormatButtons();
      void refreshStylesheets(selMeta && selMeta.file);
      return;
    }

    if (existingSpan) {
      // Partial selection inside an existing styled <span>: split into [before][mid][after]
      const parent = existingSpan.parentNode;
      if (!parent) return;
      const beforeRange = document.createRange();
      beforeRange.setStart(existingSpan, 0);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      const afterRange = document.createRange();
      afterRange.setStart(range.endContainer, range.endOffset);
      afterRange.setEnd(existingSpan, existingSpan.childNodes.length);

      const beforeFrag = beforeRange.extractContents();
      const midFrag = range.extractContents();
      const afterFrag = afterRange.extractContents();
      stripManagedFromNestedSpans(midFrag, update, presets);

      if (beforeFrag.textContent.length > 0 || (beforeFrag.querySelector && beforeFrag.querySelector('br'))) {
        const beforeEl = cloneFormatShell(existingSpan);
        beforeEl.appendChild(beforeFrag);
        parent.insertBefore(beforeEl, existingSpan);
      }

      const nextMidCls = computeNextInlineClassString(existingSpan.getAttribute('class') || '', update, presets);
      let focusStart = null;
      let focusEnd = null;
      if (nextMidCls) {
        const midEl = cloneFormatShell(existingSpan);
        midEl.setAttribute('class', nextMidCls);
        midEl.appendChild(midFrag);
        parent.insertBefore(midEl, existingSpan);
        focusStart = midEl;
        focusEnd = midEl;
      } else {
        focusStart = midFrag.firstChild;
        focusEnd = midFrag.lastChild;
        parent.insertBefore(midFrag, existingSpan);
      }

      if (afterFrag.textContent.length > 0 || (afterFrag.querySelector && afterFrag.querySelector('br'))) {
        const afterEl = cloneFormatShell(existingSpan);
        afterEl.appendChild(afterFrag);
        parent.insertBefore(afterEl, existingSpan);
      }
      parent.removeChild(existingSpan);

      if (focusStart && focusEnd) {
        const nextR = document.createRange();
        if (focusStart === focusEnd && focusStart.nodeType === 1) {
          nextR.selectNodeContents(focusStart);
        } else {
          nextR.setStartBefore(focusStart);
          nextR.setEndAfter(focusEnd);
        }
        const sel = window.getSelection();
        if (sel) { sel.removeAllRanges(); sel.addRange(nextR); }
        savedRange = nextR.cloneRange();
      }
      syncActiveFormatButtons();
      void refreshStylesheets(selMeta && selMeta.file);
      return;
    }

    // Plain selection not enclosed by an existing styled <span>
    const nextCls = computeNextInlineClassString('', update, presets);
    const frag = range.extractContents();
    stripManagedFromNestedSpans(frag, update, presets);
    if (!nextCls) {
      const first = frag.firstChild;
      const last = frag.lastChild;
      range.insertNode(frag);
      if (first && last) {
        const nr = document.createRange();
        nr.setStartBefore(first);
        nr.setEndAfter(last);
        const sel = window.getSelection();
        if (sel) { sel.removeAllRanges(); sel.addRange(nr); }
        savedRange = nr.cloneRange();
      }
      syncActiveFormatButtons();
      return;
    }

    const wrapper = document.createElement('span');
    copyAstroCid(activeEl, wrapper);
    wrapper.setAttribute('class', nextCls);
    wrapper.appendChild(frag);
    wrapper.normalize();
    range.insertNode(wrapper);
    const merged = mergeAdjacentIdenticalSpans(wrapper);

    const nextRange = document.createRange();
    nextRange.selectNodeContents(merged);
    const sel = window.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(nextRange); }
    savedRange = nextRange.cloneRange();
    syncActiveFormatButtons();
    void refreshStylesheets(selMeta && selMeta.file);
  }

  const TAILWIND_SIZE_PX = {
    'text-xs': 12,
    'text-sm': 14,
    'text-base': 16,
    'text-lg': 18,
    'text-xl': 20,
    'text-2xl': 24,
    'text-3xl': 30,
    'text-4xl': 36,
    'text-5xl': 48,
    'text-6xl': 60,
    'text-7xl': 72,
    'text-8xl': 96,
    'text-9xl': 128,
  };

  const TAILWIND_BP_MIN_W = {
    sm: 640,
    md: 768,
    lg: 1024,
    xl: 1280,
    '2xl': 1536,
  };

  function parseSingleSizeTokenPx(base) {
    if (Object.prototype.hasOwnProperty.call(TAILWIND_SIZE_PX, base)) {
      return TAILWIND_SIZE_PX[base];
    }
    const m = base.match(/^text-\\[([0-9.]+)(px|rem)\\]$/i);
    if (m) {
      const val = parseFloat(m[1]);
      if (Number.isFinite(val)) {
        return Math.round(m[2].toLowerCase() === 'rem' ? val * 16 : val);
      }
    }
    return null;
  }

  function estimatePresetPx(className) {
    const tokens = splitClassTokens(className);
    const vw = window.innerWidth || 1280;
    let bestBp = -1;
    let bestPx = null;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const colonIdx = tok.lastIndexOf(':');
      let bpW = 0;
      let base = tok;
      if (colonIdx >= 0) {
        const prefix = tok.slice(0, colonIdx);
        base = tok.slice(colonIdx + 1);
        if (Object.prototype.hasOwnProperty.call(TAILWIND_BP_MIN_W, prefix)) {
          bpW = TAILWIND_BP_MIN_W[prefix];
          if (vw < bpW) continue;
        } else {
          continue;
        }
      }
      const px = parseSingleSizeTokenPx(base);
      if (px !== null && bpW >= bestBp) {
        bestBp = bpW;
        bestPx = px;
      }
    }
    return bestPx;
  }

  function getStyleTargetEl(isInline) {
    if (isInline && activeEl) {
      const sel = window.getSelection();
      const anchor = (sel && sel.rangeCount && activeEl.contains(sel.anchorNode))
        ? sel.anchorNode
        : (savedRange && activeEl.contains(savedRange.commonAncestorContainer) ? savedRange.commonAncestorContainer : null);
      const inlineEl = anchor ? findEnclosingTag(anchor, ['span', 'a'], activeEl) : null;
      return inlineEl || activeEl;
    }
    return selEl;
  }

  function getStyleMeasuredPx(isInline) {
    const target = getStyleTargetEl(isInline);
    if (!target || typeof getComputedStyle !== 'function') return null;
    const raw = parseFloat(getComputedStyle(target).fontSize);
    return Number.isFinite(raw) ? Math.round(raw) : null;
  }

  function stepSizePreset(dir, activeSizeId, presetsList, isInline) {
    if (!Array.isArray(presetsList) || presetsList.length === 0) return undefined;
    if (activeSizeId) {
      const idx = presetsList.findIndex((p) => p.id === activeSizeId);
      if (idx >= 0) {
        const nextIdx = idx + dir;
        if (nextIdx < 0 || nextIdx >= presetsList.length) return undefined;
        return presetsList[nextIdx].id;
      }
    }
    const measuredPx = getStyleMeasuredPx(isInline);
    const items = [];
    for (let i = 0; i < presetsList.length; i++) {
      const px = estimatePresetPx(presetsList[i].className);
      if (px !== null) items.push({ id: presetsList[i].id, px, idx: i });
    }
    if (measuredPx !== null && items.length > 0) {
      items.sort((a, b) => a.px - b.px);
      if (dir < 0) {
        let best = null;
        for (let i = 0; i < items.length; i++) {
          if (items[i].px < measuredPx - 0.5) best = items[i];
        }
        return best ? best.id : undefined;
      } else {
        for (let i = 0; i < items.length; i++) {
          if (items[i].px > measuredPx + 0.5) return items[i].id;
        }
        return undefined;
      }
    }
    return dir > 0 ? presetsList[0].id : presetsList[presetsList.length - 1].id;
  }

  function buildLockedRowEl() {
    const row = document.createElement('div');
    row.className = 'style-locked-row';
    const left = document.createElement('span');
    left.className = 'style-locked-left';
    left.innerHTML = SVG.lock + '<span>Set by page styles</span>';
    const askMini = document.createElement('button');
    askMini.type = 'button';
    askMini.className = 'style-ask-mini';
    askMini.setAttribute('data-style-ask', '1');
    askMini.innerHTML = SVG.sparkle + '<span>Ask AI</span>';
    row.appendChild(left);
    row.appendChild(askMini);
    return row;
  }

  let styleColorReadoutDefault = { text: 'Default', warn: false };

  function setColorReadout(text, isWarn) {
    const el = stylePop.querySelector('[data-color-readout]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('warn', Boolean(isWarn));
    el.title = text;
  }

  function getStyleState() {
    const st = selInfo && selInfo.capabilities && selInfo.capabilities.style;
    if (!st) return null;
    const isInline = stylePopMode === 'inline';
    const presets = st.presets || { fonts: [], textSizes: [], textColors: [] };
    let activeFont = st.font || null;
    let activeSize = st.textSize || null;
    let activeColor = st.textColor || null;
    let fontCustom = Boolean(st.fontCustom);
    let sizeCustom = Boolean(st.textSizeCustom);
    let colorCustom = Boolean(st.textColorCustom);

    if (isInline && activeEl) {
      const sel = window.getSelection();
      const anchor = (sel && sel.rangeCount && activeEl.contains(sel.anchorNode))
        ? sel.anchorNode
        : (savedRange && activeEl.contains(savedRange.commonAncestorContainer) ? savedRange.commonAncestorContainer : null);
      const inlineTarget = anchor ? findEnclosingTag(anchor, ['span', 'a'], activeEl) : null;
      if (inlineTarget) {
        const inlineState = detectInlineTypographyOnEl(inlineTarget, presets);
        activeFont = inlineState.font;
        activeSize = inlineState.textSize;
        activeColor = inlineState.textColor;
        fontCustom = inlineState.fontCustom;
        sizeCustom = inlineState.textSizeCustom;
        colorCustom = inlineState.textColorCustom;
      } else {
        activeFont = null;
        activeSize = null;
        activeColor = null;
        fontCustom = false;
        sizeCustom = false;
        colorCustom = false;
      }
    }

    const fontLocked = !isInline && Boolean(st.fontLocked);
    const sizeLocked = !isInline && Boolean(st.textSizeLocked);
    const colorLocked = !isInline && Boolean(st.textColorLocked);
    const hasAnyOverride = Boolean(
      (!fontLocked && (activeFont || fontCustom)) ||
      (!sizeLocked && (activeSize || sizeCustom)) ||
      (!colorLocked && (activeColor || colorCustom))
    );

    return {
      st,
      presets,
      isInline,
      activeFont,
      activeSize,
      activeColor,
      fontCustom,
      sizeCustom,
      colorCustom,
      fontLocked,
      sizeLocked,
      colorLocked,
      hasAnyOverride,
    };
  }

  function renderStylePopoverContent() {
    const state = getStyleState();
    if (!state) return;
    const {
      st, presets, isInline,
      activeFont, activeSize, activeColor,
      fontCustom, sizeCustom, colorCustom,
      fontLocked, sizeLocked, colorLocked,
      hasAnyOverride,
    } = state;
    const ctx = (selInfo && selInfo.context) || null;

    const rootHead = stylePop.querySelector('.style-root-head');
    const drillHead = stylePop.querySelector('.style-drill-head');
    const drillTitle = stylePop.querySelector('.style-drill-title');
    const rootView = stylePop.querySelector('.style-root-view');
    const drillView = stylePop.querySelector('.style-drill-view');
    const resetBtn = stylePop.querySelector('[data-style-reset]');

    const inDrill = styleSubmode === 'size' || styleSubmode === 'font';
    rootHead.classList.toggle('hidden', inDrill);
    drillHead.classList.toggle('hidden', !inDrill);
    rootView.classList.toggle('hidden', inDrill);
    drillView.classList.toggle('hidden', !inDrill);

    setSheetTitle(stylePopTitle, isInline ? 'Text style' : 'Style');
    if (resetBtn) resetBtn.classList.toggle('hidden', !hasAnyOverride);

    if (isInline || inDrill) {
      styleCtxNote.classList.add('hidden');
    } else if (ctx && ctx.inLoopOrConditional) {
      styleCtxNote.textContent = 'Applies across all items in this repeated list';
      styleCtxNote.classList.remove('hidden');
    } else if (ctx && ctx.isSharedFile) {
      styleCtxNote.textContent = 'Shared · style updates across all pages';
      styleCtxNote.classList.remove('hidden');
    } else {
      styleCtxNote.classList.add('hidden');
    }

    if (inDrill) {
      const drillSlot = stylePop.querySelector('[data-slot="drill"]');
      drillSlot.innerHTML = '';
      if (styleSubmode === 'size') {
        if (drillTitle) drillTitle.textContent = 'Text size';
        const sizes = presets.textSizes || [];
        const defRow = document.createElement('button');
        defRow.type = 'button';
        const isDefActive = !activeSize && !sizeCustom;
        defRow.className = 'style-drill-row' + (isDefActive ? ' active' : '');
        defRow.setAttribute('data-size', '');
        defRow.innerHTML = '<span class="style-drill-left"><span class="style-drill-name" style="font-size:13px;">Default</span><span class="style-drill-meta">Site default</span></span>' + (isDefActive ? '<span class="style-drill-check">' + SVG.check + '</span>' : '');
        drillSlot.appendChild(defRow);
        for (let i = 0; i < sizes.length; i++) {
          const sp = sizes[i];
          const isAct = activeSize === sp.id;
          const px = estimatePresetPx(sp.className);
          const previewPx = px !== null ? Math.max(11, Math.min(22, Math.round(px * 0.68))) : 13;
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'style-drill-row' + (isAct ? ' active' : '');
          row.setAttribute('data-size', sp.id);
          row.title = sp.label;
          const left = document.createElement('span');
          left.className = 'style-drill-left';
          const name = document.createElement('span');
          name.className = 'style-drill-name';
          name.style.fontSize = previewPx + 'px';
          name.textContent = sp.label;
          left.appendChild(name);
          if (px !== null) {
            const meta = document.createElement('span');
            meta.className = 'style-drill-meta';
            meta.textContent = px + 'px';
            left.appendChild(meta);
          }
          row.appendChild(left);
          if (isAct) {
            const chk = document.createElement('span');
            chk.className = 'style-drill-check';
            chk.innerHTML = SVG.check;
            row.appendChild(chk);
          }
          drillSlot.appendChild(row);
        }
      } else if (styleSubmode === 'font') {
        if (drillTitle) drillTitle.textContent = 'Font';
        const fonts = presets.fonts || [];
        const defRow = document.createElement('button');
        defRow.type = 'button';
        const isDefActive = !activeFont && !fontCustom;
        defRow.className = 'style-drill-row' + (isDefActive ? ' active' : '');
        defRow.setAttribute('data-font', '');
        defRow.innerHTML = '<span class="style-drill-left"><span class="style-drill-name" style="font-size:13px;">Default</span><span class="style-drill-meta">Site default</span></span>' + (isDefActive ? '<span class="style-drill-check">' + SVG.check + '</span>' : '');
        drillSlot.appendChild(defRow);
        for (let i = 0; i < fonts.length; i++) {
          const fp = fonts[i];
          const isAct = activeFont === fp.id;
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'style-drill-row' + (isAct ? ' active' : '');
          row.setAttribute('data-font', fp.id);
          row.title = fp.label;
          const left = document.createElement('span');
          left.className = 'style-drill-left';
          const name = document.createElement('span');
          name.className = 'style-drill-name';
          name.style.fontSize = '14px';
          if (fp.cssFamily) name.style.fontFamily = fp.cssFamily;
          name.textContent = fp.label;
          left.appendChild(name);
          row.appendChild(left);
          if (isAct) {
            const chk = document.createElement('span');
            chk.className = 'style-drill-check';
            chk.innerHTML = SVG.check;
            row.appendChild(chk);
          }
          drillSlot.appendChild(row);
        }
      }
      requestAnimationFrame(() => {
        const activeRow = drillSlot.querySelector('.style-drill-row.active');
        if (activeRow && activeRow.scrollIntoView) {
          activeRow.scrollIntoView({ block: 'nearest' });
        }
      });
      return;
    }

    const fontGroup = stylePop.querySelector('[data-sg="font"]');
    const sizeGroup = stylePop.querySelector('[data-sg="size"]');
    const colorGroup = stylePop.querySelector('[data-sg="color"]');
    const fontSlot = stylePop.querySelector('[data-slot="font"]');
    const sizeSlot = stylePop.querySelector('[data-slot="size"]');
    const colorSlot = stylePop.querySelector('[data-slot="color"]');

    const showFont = Boolean((isInline || st.supportsFont) && presets.fonts && presets.fonts.length > 0);
    const showSize = Boolean((isInline || st.supportsSize) && presets.textSizes && presets.textSizes.length > 0);
    const showColor = Boolean((isInline || st.supportsColor) && presets.textColors && presets.textColors.length > 0);

    // 1. Adaptive Font Picker
    fontGroup.style.display = showFont ? '' : 'none';
    if (showFont) {
      fontSlot.innerHTML = '';
      if (fontLocked) {
        fontSlot.appendChild(buildLockedRowEl());
      } else {
        const fonts = presets.fonts;
        if (fonts.length <= 3) {
          const grid = document.createElement('div');
          grid.className = 'font-cards' + (fonts.length === 1 ? ' one-col' : (fonts.length === 2 ? ' two-col' : ''));
          for (let i = 0; i < fonts.length; i++) {
            const fp = fonts[i];
            const isAct = activeFont === fp.id;
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'font-card' + (isAct ? ' active' : '');
            b.setAttribute('data-font', fp.id);
            b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
            b.title = fp.label;
            const aa = document.createElement('span');
            aa.className = 'font-aa';
            aa.textContent = 'Aa';
            if (fp.cssFamily) aa.style.fontFamily = fp.cssFamily;
            const nm = document.createElement('span');
            nm.className = 'font-name';
            nm.textContent = fp.label;
            b.appendChild(aa);
            b.appendChild(nm);
            grid.appendChild(b);
          }
          fontSlot.appendChild(grid);
        } else if (fonts.length <= 5) {
          const wrap = document.createElement('div');
          wrap.className = 'font-rail-wrap';
          const rail = document.createElement('div');
          rail.className = 'font-rail';
          for (let i = 0; i < fonts.length; i++) {
            const fp = fonts[i];
            const isAct = activeFont === fp.id;
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'font-card' + (isAct ? ' active' : '');
            b.setAttribute('data-font', fp.id);
            b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
            b.title = fp.label;
            const aa = document.createElement('span');
            aa.className = 'font-aa';
            aa.textContent = 'Aa';
            if (fp.cssFamily) aa.style.fontFamily = fp.cssFamily;
            const nm = document.createElement('span');
            nm.className = 'font-name';
            nm.textContent = fp.label;
            b.appendChild(aa);
            b.appendChild(nm);
            rail.appendChild(b);
          }
          const fade = document.createElement('div');
          fade.className = 'font-rail-fade';
          fade.setAttribute('aria-hidden', 'true');
          wrap.appendChild(rail);
          wrap.appendChild(fade);
          fontSlot.appendChild(wrap);
        } else {
          const activeFp = fonts.find((f) => f.id === activeFont) || null;
          const dd = document.createElement('button');
          dd.type = 'button';
          dd.className = 'font-dd-btn';
          dd.setAttribute('data-font-drill', '1');
          dd.title = activeFp ? activeFp.label : (fontCustom ? 'Custom font' : 'Default font');
          const left = document.createElement('span');
          left.className = 'font-dd-left';
          const aa = document.createElement('span');
          aa.className = 'font-dd-aa';
          aa.textContent = 'Aa';
          if (activeFp && activeFp.cssFamily) aa.style.fontFamily = activeFp.cssFamily;
          const lbl = document.createElement('span');
          lbl.className = 'font-dd-lbl';
          if (activeFp && activeFp.cssFamily) lbl.style.fontFamily = activeFp.cssFamily;
          lbl.textContent = activeFp ? activeFp.label : (fontCustom ? 'Custom' : 'Default');
          left.appendChild(aa);
          left.appendChild(lbl);
          const chev = document.createElement('span');
          chev.className = 'step-chev';
          chev.textContent = '▾';
          dd.appendChild(left);
          dd.appendChild(chev);
          fontSlot.appendChild(dd);
        }
      }
    }

    // 2. 1-Row Size Stepper
    sizeGroup.style.display = showSize ? '' : 'none';
    if (showSize) {
      sizeSlot.innerHTML = '';
      if (sizeLocked) {
        sizeSlot.appendChild(buildLockedRowEl());
      } else {
        const sizes = presets.textSizes;
        const activeSp = sizes.find((s) => s.id === activeSize) || null;
        const prevId = stepSizePreset(-1, activeSize, sizes, isInline);
        const nextId = stepSizePreset(1, activeSize, sizes, isInline);
        const stepper = document.createElement('div');
        stepper.className = 'size-stepper';

        const decBtn = document.createElement('button');
        decBtn.type = 'button';
        decBtn.className = 'step-btn step-dec';
        decBtn.setAttribute('data-size-step', '-1');
        decBtn.setAttribute('aria-label', 'Smaller text size');
        decBtn.textContent = '−';
        decBtn.disabled = prevId === undefined;

        const midBtn = document.createElement('button');
        midBtn.type = 'button';
        midBtn.className = 'step-mid' + (!activeSp && sizeCustom ? ' custom' : '');
        midBtn.setAttribute('data-size-drill', '1');
        const midLbl = document.createElement('span');
        midLbl.className = 'step-mid-lbl';
        let pxHint = null;
        if (activeSp) {
          midLbl.textContent = activeSp.label;
          midBtn.title = activeSp.label;
          pxHint = estimatePresetPx(activeSp.className);
        } else if (sizeCustom) {
          midLbl.textContent = 'Custom';
          midBtn.title = 'Custom text size';
          pxHint = getStyleMeasuredPx(isInline);
        } else {
          midLbl.textContent = 'Default';
          midBtn.title = 'Default (from site)';
          pxHint = getStyleMeasuredPx(isInline);
        }
        midBtn.appendChild(midLbl);
        if (pxHint !== null) {
          const pxEl = document.createElement('span');
          pxEl.className = 'step-px';
          pxEl.textContent = pxHint + 'px';
          midBtn.appendChild(pxEl);
        }
        const chev = document.createElement('span');
        chev.className = 'step-chev';
        chev.textContent = '▾';
        midBtn.appendChild(chev);

        const incBtn = document.createElement('button');
        incBtn.type = 'button';
        incBtn.className = 'step-btn step-inc';
        incBtn.setAttribute('data-size-step', '1');
        incBtn.setAttribute('aria-label', 'Larger text size');
        incBtn.textContent = '+';
        incBtn.disabled = nextId === undefined;

        stepper.appendChild(decBtn);
        stepper.appendChild(midBtn);
        stepper.appendChild(incBtn);
        sizeSlot.appendChild(stepper);
      }
    }

    // 3. Pure Circular Color Swatch Grid
    colorGroup.style.display = showColor ? '' : 'none';
    if (showColor) {
      colorSlot.innerHTML = '';
      const backdropLum = selEl ? estimateBackdropLuminance(selEl) : null;
      const colors = presets.textColors;
      let activeLabel = colorCustom ? 'Custom' : 'Default';
      let activeWarn = false;

      if (colorLocked) {
        styleColorReadoutDefault = { text: 'Locked', warn: false };
        setColorReadout('Locked', false);
        colorSlot.appendChild(buildLockedRowEl());
      } else {
        const grid = document.createElement('div');
        grid.className = 'swatch-grid';

        const defBtn = document.createElement('button');
        defBtn.type = 'button';
        defBtn.className = 'swatch-hit' + (!activeColor && !colorCustom ? ' active' : '');
        defBtn.setAttribute('data-color', '');
        defBtn.setAttribute('data-color-label', 'Default');
        defBtn.title = 'Default (from site)';
        defBtn.setAttribute('aria-label', 'Default color');
        const defCircle = document.createElement('span');
        defCircle.className = 'swatch-circle default';
        defBtn.appendChild(defCircle);
        grid.appendChild(defBtn);

        for (let i = 0; i < colors.length; i++) {
          const cp = colors[i];
          const isAct = activeColor === cp.id;
          let lowContrast = false;
          if (backdropLum !== null) {
            const rgba = parseCssColorToRgba(cp.swatch);
            if (rgba && rgba.a > 0.5) {
              const lum = relativeLuminance(rgba.r, rgba.g, rgba.b);
              if (contrastRatio(lum, backdropLum) < 3) {
                lowContrast = true;
              }
            }
          }
          if (isAct) {
            activeLabel = cp.label + (lowContrast ? ' · Low contrast' : '');
            activeWarn = lowContrast;
          }
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'swatch-hit' + (isAct ? ' active' : '') + (lowContrast ? ' low-contrast' : '');
          b.setAttribute('data-color', cp.id);
          b.setAttribute('data-color-label', cp.label);
          if (lowContrast) b.setAttribute('data-low-contrast', '1');
          b.title = lowContrast ? (cp.label + ' — low contrast against this background') : cp.label;
          b.setAttribute('aria-label', cp.label);
          const circle = document.createElement('span');
          circle.className = 'swatch-circle';
          circle.style.backgroundColor = cp.swatch;
          b.appendChild(circle);
          if (lowContrast) {
            const warn = document.createElement('span');
            warn.className = 'swatch-warn-dot';
            warn.setAttribute('aria-hidden', 'true');
            b.appendChild(warn);
          }
          grid.appendChild(b);
        }
        styleColorReadoutDefault = { text: activeLabel, warn: activeWarn };
        setColorReadout(activeLabel, activeWarn);
        colorSlot.appendChild(grid);
      }
    }

    // 4. Photo Focus & Unified Bottom Align + Spacing Row (element-level only)
    const showFocal = Boolean(!isInline && st.supportsFocal);
    const showAlign = Boolean(!isInline && st.supportsAlign);
    const showSpacing = Boolean(!isInline && st.supportsSpacing);
    const showLayout = showAlign || showSpacing;

    const focalGroup = stylePop.querySelector('[data-sg="focal"]');
    const layoutGroup = stylePop.querySelector('[data-sg="layout"]');
    const layoutRow = stylePop.querySelector('[data-layout-row]');
    const alignCol = stylePop.querySelector('[data-sg="align"]');
    const spacingCol = stylePop.querySelector('[data-sg="spacing"]');

    if (focalGroup) focalGroup.style.display = showFocal ? '' : 'none';
    if (layoutGroup) layoutGroup.style.display = showLayout ? '' : 'none';
    if (alignCol) alignCol.style.display = showAlign ? '' : 'none';
    if (spacingCol) spacingCol.style.display = showSpacing ? '' : 'none';
    if (layoutRow) layoutRow.classList.toggle('single-col', !(showAlign && showSpacing));

    if (!isInline) {
      const alignBtns = stylePop.querySelectorAll('[data-align]');
      for (let i = 0; i < alignBtns.length; i++) {
        alignBtns[i].classList.toggle('active', alignBtns[i].getAttribute('data-align') === st.align);
      }
      const focalBtns = stylePop.querySelectorAll('[data-focal]');
      for (let i = 0; i < focalBtns.length; i++) {
        focalBtns[i].classList.toggle('active', focalBtns[i].getAttribute('data-focal') === st.objectPosition);
      }
      const spacingBtns = stylePop.querySelectorAll('[data-spacing]');
      for (let i = 0; i < spacingBtns.length; i++) {
        const val = spacingBtns[i].getAttribute('data-spacing') || null;
        spacingBtns[i].classList.toggle('active', val === st.spacing);
      }
    }
  }

  function openStylePopover(triggerEl, modeKind) {
    const st = selInfo && selInfo.capabilities && selInfo.capabilities.style;
    const isInline = modeKind === 'inline';
    if (!st) return;
    if (!isInline && !st.canEdit) return;
    stylePopMode = isInline ? 'inline' : 'element';
    showPopover('style', triggerEl);
    styleSubmode = 'root';
    styleSessionKey = 'style:' + (++styleSessionSeq) + ':' + (selMeta ? keyOf(selMeta) : 'none');
    renderStylePopoverContent();
    layout();
  }

  function syncMoreSubmode() {
    const ctx = (selInfo && selInfo.context) || null;
    const caps = (selInfo && selInfo.capabilities) || null;
    const st = (caps && caps.structural) || null;
    const isLoop = Boolean(ctx && ctx.inLoopOrConditional);
    const isShared = Boolean(ctx && ctx.isSharedFile && !isLoop);
    const showAltRow = Boolean(isNarrowLayout() && !isLoop && caps && caps.image && caps.image.canEditAlt);

    setSheetTitle(moreTouchTitle, 'Actions');
    moreSharedNote.classList.toggle('hidden', !isShared);
    moreLoopView.classList.toggle('hidden', !isLoop);
    moreRootView.classList.toggle('hidden', isLoop || moreSubmode !== 'root');
    moreAddView.classList.toggle('hidden', isLoop || moreSubmode !== 'add');

    if (moreAltBtn && moreAltSep) {
      moreAltBtn.classList.toggle('hidden', !showAltRow);
      moreAltSep.classList.toggle('hidden', !showAltRow);
      if (showAltRow && moreAltPreview) {
        const curAlt = String((caps.image && caps.image.alt) || (selEl && selEl.getAttribute('alt')) || '').trim();
        if (curAlt) {
          moreAltPreview.textContent = '"' + curAlt + '"';
          moreAltPreview.classList.remove('missing');
        } else {
          moreAltPreview.textContent = 'Add alt text';
          moreAltPreview.classList.add('missing');
        }
      }
    }

    if (!isLoop && st) {
      const allowedKinds = Array.isArray(st.allowedAddKinds)
        ? st.allowedAddKinds
        : ['paragraph', 'heading', 'list-item', 'image'];
      const addBtns = moreAddView.querySelectorAll('button[data-add]');
      for (let i = 0; i < addBtns.length; i++) {
        const k = addBtns[i].getAttribute('data-add');
        addBtns[i].classList.toggle('hidden', !allowedKinds.includes(k));
      }
      morePop.querySelector('[data-more="add-drill"]').disabled = !st.canAddAfter || allowedKinds.length === 0;
      morePop.querySelector('[data-more="duplicate"]').disabled = !st.canDuplicate;
      morePop.querySelector('[data-more="move-up"]').disabled = !st.canMoveUp;
      morePop.querySelector('[data-more="move-down"]').disabled = !st.canMoveDown;
      morePop.querySelector('[data-more="delete"]').disabled = !st.canDelete;
      const tag = selEl ? selEl.tagName.toLowerCase() : '';
      deleteReasonEl.textContent = (!st.canDelete && tag === 'h1') ? 'Required page title' : '';
    }
  }

  function openMorePopover(triggerEl) {
    moreSubmode = 'root';
    syncMoreSubmode();
    showPopover('more', triggerEl);
  }

  // ---------- Toolbar & Popover Events ----------

  toolbar.addEventListener('pointerdown', (e) => { e.preventDefault(); });
  toolbar.addEventListener('click', (e) => {
    const act = e.target.closest && e.target.closest('button[data-act]');
    if (!act || act.disabled) return;
    const which = act.getAttribute('data-act');
    if (which === 'ask') void askHalley();
    else if (which === 'parent') void selectParent();
    else if (which === 'edit') {
      if (selEl && selMeta && selInfo && selInfo.editability === 'editable-static' && !workspaceLocked) {
        beginEditing(selEl, selMeta, selInfo, null, selEl.innerHTML);
        renderToolbar();
      }
    } else if (which === 'format') {
      if (selEl && selMeta && selInfo && selInfo.editability === 'editable-static' && !workspaceLocked) {
        closePopovers();
        if (!activeEl) beginEditing(selEl, selMeta, selInfo, null, selEl.innerHTML);
        manualFormatOpen = true;
        suppressAutoFormat = false;
        renderToolbar();
      }
    } else if (which === 'format-back') {
      closePopovers();
      manualFormatOpen = false;
      suppressAutoFormat = true;
      renderToolbar();
    } else if (which === 'done' || which === 'close') void clearSelection(true);
    else if (which === 'link-el') {
      if (openPopover === 'link' && linkPopMode === 'element') closePopovers();
      else void openLinkPopover('element', linkElBtn);
    } else if (which === 'img-replace') {
      if (openPopover === 'image' && imgPopMode === 'replace') closePopovers();
      else void openImagePopover('replace', imgReplaceBtn);
    } else if (which === 'img-alt') {
      if (openPopover === 'alt') closePopovers();
      else openAltPopover(imgAltBtn);
    } else if (which === 'style') {
      if (openPopover === 'style' && stylePopMode === 'element') closePopovers();
      else openStylePopover(styleBtn, 'element');
    } else if (which === 'more') {
      if (openPopover === 'more') closePopovers();
      else openMorePopover(moreBtn);
    }
  });

  offerEl.addEventListener('pointerdown', (e) => { e.preventDefault(); });
  offerEl.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('button[data-offer]');
    if (!btn || !offer) return;
    const cur = offer;
    const which = btn.getAttribute('data-offer');
    if (which === 'edit') {
      // The editor owns the mode: ask it to switch, then select the piece when it has (halley:set-mode).
      pendingEditRequest = { rawTarget: cur.rawTarget, px: cur.px, py: cur.py, at: Date.now() };
      closeOffer();
      window.parent.postMessage({ type: 'halley:request-mode', mode: 'edit' }, '*');
    } else if (which === 'ask') {
      void askFromOffer(cur);
    } else {
      closeOffer();
    }
  });

  shadow.addEventListener('click', (e) => {
    const closePop = e.target.closest && e.target.closest('button[data-pop-close]');
    if (closePop) {
      e.preventDefault();
      donePopover();
    }
  });

  toastUndoBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (toastUndoBtn.getAttribute('data-act') === 'redo') void performRedo();
    else void performUndo();
  });

  shadow.querySelector('.fmt').addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('button[data-cmd]');
    if (!btn || !activeEl) return;
    const cmd = btn.getAttribute('data-cmd');
    if (cmd === 'bold') toggleInlineTag('strong', ['b']);
    else if (cmd === 'italic') toggleInlineTag('em', ['i']);
    else if (cmd === 'underline') toggleInlineTag('u');
    else if (cmd === 'strike') toggleInlineTag('s', ['del', 'strike']);
    else if (cmd === 'code') toggleInlineTag('code');
    else if (cmd === 'inline-style') {
      if (openPopover === 'style' && stylePopMode === 'inline') closePopovers();
      else openStylePopover(btn, 'inline');
    } else if (cmd === 'link') void openLinkPopover('inline', btn);
  });

  linkInput.addEventListener('input', () => renderRoutes(linkInput.value));
  linkInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); applyLinkFromPop(); }
    else if (e.key === 'Escape') { e.preventDefault(); closePopovers(); if (activeEl) activeEl.focus(); }
  });
  shadow.querySelector('[data-link="apply"]').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    applyLinkFromPop();
  });
  linkRemoveBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    closePopovers();
    removeInlineLink();
  });

  shadow.querySelector('[data-img="upload"]').addEventListener('click', () => {
    imgFileInput.value = '';
    imgFileInput.click();
  });
  imgFileInput.addEventListener('change', () => {
    const f = imgFileInput.files && imgFileInput.files[0];
    if (f) void handleUploadFile(f);
  });
  imgSearch.addEventListener('input', () => renderImageGrid(imgSearch.value));

  altInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveAltFromPop();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePopovers();
    }
  });
  shadow.querySelector('[data-alt="save"]').addEventListener('click', () => saveAltFromPop());
  shadow.querySelector('[data-alt="cancel"]').addEventListener('click', () => closePopovers());

  stylePop.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('button');
    if (!btn || btn.disabled || btn.hasAttribute('data-pop-close')) return;
    const state = getStyleState();
    if (!state) return;
    const { st, presets, isInline, activeFont, activeSize } = state;

    if (btn.hasAttribute('data-style-back')) {
      styleSubmode = 'root';
      renderStylePopoverContent();
      layout();
      return;
    }
    if (btn.hasAttribute('data-style-ask')) {
      closePopovers();
      void askHalley();
      return;
    }
    if (btn.hasAttribute('data-style-reset')) {
      if (isInline) {
        applyInlineTypography({ font: null, textSize: null, textColor: null });
        renderStylePopoverContent();
        layout();
      } else {
        const resetMutation = { kind: 'set-style' };
        if (!state.fontLocked) resetMutation.font = null;
        if (!state.sizeLocked) resetMutation.textSize = null;
        if (!state.colorLocked) resetMutation.textColor = null;
        void runMutation(resetMutation, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
      }
      return;
    }
    if (btn.hasAttribute('data-font-drill')) {
      styleSubmode = 'font';
      renderStylePopoverContent();
      layout();
      return;
    }
    if (btn.hasAttribute('data-size-drill')) {
      styleSubmode = 'size';
      renderStylePopoverContent();
      layout();
      return;
    }
    if (btn.hasAttribute('data-size-step')) {
      const dir = Number(btn.getAttribute('data-size-step'));
      const nextId = stepSizePreset(dir, activeSize, presets.textSizes || [], isInline);
      if (nextId === undefined) return;
      if (isInline) {
        applyInlineTypography({ textSize: nextId });
        renderStylePopoverContent();
        layout();
      } else {
        void runMutation({ kind: 'set-style', textSize: nextId }, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
      }
      return;
    }
    if (btn.hasAttribute('data-font')) {
      const raw = btn.getAttribute('data-font') || '';
      const nextVal = (styleSubmode === 'root' && raw && raw === activeFont) ? null : (raw || null);
      if (styleSubmode === 'font') styleSubmode = 'root';
      if (isInline) {
        applyInlineTypography({ font: nextVal });
        renderStylePopoverContent();
        layout();
      } else {
        void runMutation({ kind: 'set-style', font: nextVal }, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
      }
      return;
    }
    if (btn.hasAttribute('data-size')) {
      const raw = btn.getAttribute('data-size') || '';
      const nextVal = raw || null;
      if (styleSubmode === 'size') styleSubmode = 'root';
      if (isInline) {
        applyInlineTypography({ textSize: nextVal });
        renderStylePopoverContent();
        layout();
      } else {
        void runMutation({ kind: 'set-style', textSize: nextVal }, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
      }
      return;
    }
    if (btn.hasAttribute('data-color')) {
      const raw = btn.getAttribute('data-color') || '';
      const nextVal = raw || null;
      if (isInline) {
        applyInlineTypography({ textColor: nextVal });
        renderStylePopoverContent();
        layout();
      } else {
        void runMutation({ kind: 'set-style', textColor: nextVal }, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
      }
      return;
    }
    if (btn.hasAttribute('data-align')) {
      const val = btn.getAttribute('data-align');
      void runMutation({ kind: 'set-style', align: st.align === val ? null : val }, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
      return;
    }
    if (btn.hasAttribute('data-focal')) {
      const val = btn.getAttribute('data-focal');
      void runMutation({ kind: 'set-style', objectPosition: st.objectPosition === val ? null : val }, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
      return;
    }
    if (btn.hasAttribute('data-spacing')) {
      const raw = btn.getAttribute('data-spacing');
      void runMutation({ kind: 'set-style', spacing: raw ? raw : null }, { coalesceKey: styleSessionKey, keepPopoverOpen: true });
    }
  });

  function previewColorSwatch(target) {
    const sw = target && target.closest && target.closest('button[data-color]');
    if (!sw) return;
    const lbl = sw.getAttribute('data-color-label') || 'Default';
    const isLow = sw.getAttribute('data-low-contrast') === '1';
    setColorReadout(isLow ? (lbl + ' · Low contrast') : lbl, isLow);
  }
  stylePop.addEventListener('pointerover', (e) => previewColorSwatch(e.target));
  stylePop.addEventListener('focusin', (e) => previewColorSwatch(e.target));
  stylePop.addEventListener('pointerout', (e) => {
    const sw = e.target && e.target.closest && e.target.closest('button[data-color]');
    if (!sw) return;
    const related = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('button[data-color]');
    if (!related) setColorReadout(styleColorReadoutDefault.text, styleColorReadoutDefault.warn);
  });
  stylePop.addEventListener('focusout', (e) => {
    const sw = e.target && e.target.closest && e.target.closest('button[data-color]');
    if (!sw) return;
    const related = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('button[data-color]');
    if (!related) setColorReadout(styleColorReadoutDefault.text, styleColorReadoutDefault.warn);
  });
  stylePop.addEventListener('pointerdown', (e) => { e.preventDefault(); });
  morePop.addEventListener('pointerdown', (e) => { e.preventDefault(); });

  morePop.addEventListener('click', (e) => {
    const addBtnEl = e.target.closest && e.target.closest('button[data-add]');
    if (addBtnEl) {
      const kind = addBtnEl.getAttribute('data-add');
      if (kind === 'image') {
        void openImagePopover('add-block', moreBtn);
        return;
      }
      closePopovers();
      void runMutation({ kind: 'add-block', blockKind: kind });
      return;
    }

    const btn = e.target.closest && e.target.closest('button[data-more]');
    if (!btn || btn.disabled) return;
    const act = btn.getAttribute('data-more');
    if (act === 'edit-alt') {
      openAltPopover(moreBtn);
      return;
    }
    if (act === 'add-drill') {
      moreSubmode = 'add';
      syncMoreSubmode();
      layout();
      return;
    }
    if (act === 'add-back') {
      moreSubmode = 'root';
      syncMoreSubmode();
      layout();
      return;
    }
    if (act === 'ask-loop') {
      closePopovers();
      void askHalley();
      return;
    }
    closePopovers();
    if (act === 'duplicate') void runMutation({ kind: 'duplicate' });
    else if (act === 'move-up') void runMutation({ kind: 'move', direction: 'up' });
    else if (act === 'move-down') void runMutation({ kind: 'move', direction: 'down' });
    else if (act === 'delete') void runMutation({ kind: 'delete' });
  });

  // ---------- Inline Text Save ----------

  async function finishEditing(save, opts) {
    if (!activeEl || !activeMeta) return;
    const el = activeEl;
    const meta = activeMeta;
    const prevHtml = originalHtml;
    const newHtml = el.innerHTML;
    el.removeAttribute('contenteditable');
    activeEl = null;
    activeMeta = null;
    savedRange = null;
    hasHighlightedText = false;
    manualFormatOpen = false;
    suppressAutoFormat = false;
    if (!(opts && opts.keepPopoverOpen)) {
      closePopovers();
    }
    if (selEl === el) renderToolbar();

    if (!save || newHtml === prevHtml) {
      if (!save) el.innerHTML = prevHtml;
      return;
    }

    const peers = findAllMatchingElements(meta.file, meta.loc);
    if (!peers.includes(el)) peers.unshift(el);
    const peerPrevHtmls = peers.map((node) => ({
      node,
      html: node === el ? prevHtml : node.innerHTML,
    }));
    const beforeLocs = snapshotFileLocs(meta.file);
    const hotDone = beginHotEdit(expectedFileHash);
    try {
      const res = await fetch(BASE + '/__editor/patch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file: meta.file,
          loc: meta.loc,
          expectedHash,
          fileHash: expectedFileHash || undefined,
          contentHash: expectedContentHash || undefined,
          newHtml,
        }),
      });
      const data = await res.json();
      if (res.status === 409) {
        // Stale snapshot: the file (or the element's position) changed since inspect, so this
        // element's source loc may now point elsewhere. Never retry with the old loc — reload to
        // get fresh locs; the next click re-inspects.
        el.innerHTML = prevHtml;
        if (selEl === el) selInfo = null;
        showToast('This text was updated elsewhere — refreshing…');
        window.parent.postMessage({ type: 'halley:edit-error', message: data.error || 'Edit conflict' }, window.location.origin);
        setTimeout(() => {
          if (activeEl) return; // user started another edit; the next save will 409 again if stale
          tellReloading('edit_conflict');
          try {
            sessionStorage.setItem('__halley_scroll_y', String(window.scrollY));
          } catch (storageErr) {
            if (!(storageErr instanceof DOMException)) console.warn('[halley-dev-edit] saving scroll position failed', storageErr);
          }
          window.location.reload();
        }, 1200);
        return;
      }
      if (!res.ok) {
        if (res.status === 409) invalidateInspectCache(meta.file);
        el.innerHTML = prevHtml;
        showToast(data.error || 'Could not save edit');
        window.parent.postMessage({ type: 'halley:edit-error', message: data.error || 'Save failed' }, window.location.origin);
        return;
      }
      hotDone({ file: data.relFile, hash: data.newFileHash, previousHash: data.previousFileHash });
      invalidateInspectCache(meta.file);
      for (let i = 0; i < peers.length; i++) {
        if (peers[i] !== el) {
          peers[i].innerHTML = newHtml;
        }
      }
      if (newHtml.includes('class=')) {
        await refreshStylesheets(meta.file);
      }
      if (data.newHash) {
        expectedHash = data.newHash;
        expectedFileHash = data.newFileHash || '';
        expectedContentHash = data.newContentHash || '';
        if (selEl === el && selInfo) {
          selInfo = Object.assign({}, selInfo, {
            snapshotHash: data.newHash,
            fileHash: data.newFileHash,
            contentHash: data.newContentHash,
            outerSnapshotHash: data.newOuterHash || selInfo.outerSnapshotHash,
          });
        }
      }
      const subtreeLocs = Array.isArray(data.subtreeLocs) ? data.subtreeLocs : null;
      const applyLocsToPeers = () => {
        for (let i = 0; i < peers.length; i++) {
          const p = peers[i];
          if (subtreeLocs && subtreeLocs.length === countSubtreeElements(p, meta.file, true)) {
            applySubtreeLocs(p, meta.file, subtreeLocs, true);
          } else if (data.newLoc) {
            setElMeta(p, meta.file, data.newLoc);
          }
        }
      };
      if (data.relocated && data.newLoc) {
        // The file changed under us and the server found this element elsewhere: the page's
        // other locs are stale relative to disk anyway (live refresh reloads the page for them), so only re-point
        // this element (and its matching subtree) instead of shifting everything by deltas.
        applyLocsToPeers();
        if (selEl && peers.includes(selEl)) selMeta = { file: meta.file, loc: data.newLoc };
      } else {
        const skipSet = new Set();
        for (let i = 0; i < peers.length; i++) {
          const p = peers[i];
          skipSet.add(p);
          const pDesc = p.querySelectorAll ? p.querySelectorAll('*') : [];
          for (let j = 0; j < pDesc.length; j++) skipSet.add(pDesc[j]);
        }
        shiftSourceMapLines(
          meta.file,
          Number(data.topLineDelta || 0),
          Number(data.afterLine || 0),
          Number(data.afterLineDelta || 0),
          Number(data.sameLineEndCol || 0),
          Number(data.sameLineByteDelta || 0),
          skipSet,
        );
        applyLocsToPeers();
        if (selEl && peers.includes(selEl) && data.newLoc) selMeta = { file: meta.file, loc: data.newLoc };
      }
      const afterLocs = snapshotFileLocs(meta.file);
      pushClientUndo({
        id: data.undoId,
        summary: 'Edited ' + meta.file,
        undoDom: () => {
          for (let i = 0; i < peerPrevHtmls.length; i++) {
            peerPrevHtmls[i].node.innerHTML = peerPrevHtmls[i].html;
          }
          restoreFileLocs(meta.file, beforeLocs);
        },
        redoDom: () => {
          for (let i = 0; i < peers.length; i++) {
            peers[i].innerHTML = newHtml;
          }
          restoreFileLocs(meta.file, afterLocs);
          applyLocsToPeers();
        },
      });
      showToast('Saved', true);
      window.parent.postMessage({
        type: 'halley:patch-saved',
        file: meta.file,
        loc: data.newLoc || meta.loc,
        summary: 'Edited ' + meta.file,
      }, window.location.origin);
    } catch (err) {
      console.warn('[halley-dev-edit] saving inline edit failed', err);
      el.innerHTML = prevHtml;
      showToast('Network error while saving');
    } finally {
      hotDone();
    }
  }

  // ---------- Pointer & Keyboard Handling ----------

  document.addEventListener('pointerover', (e) => {
    if (mode !== 'edit' || readOnly || touchLayout || workspaceLocked) return;
    if (e.pointerType === 'touch') return;
    const target = e.target;
    if (!target || target === host || (host.contains && host.contains(target))) return;
    if (hoverPrefetchTimer) clearTimeout(hoverPrefetchTimer);
    hoverPrefetchTimer = setTimeout(() => {
      hoverPrefetchTimer = null;
      prefetchTarget(target);
    }, 65);
  }, { capture: true, passive: true });

  document.addEventListener('pointerdown', (e) => {
    window.parent.postMessage({ type: 'halley:preview-pointerdown' }, window.location.origin);
    if (mode === 'edit' && !readOnly && !workspaceLocked) {
      if (hoverPrefetchTimer) {
        clearTimeout(hoverPrefetchTimer);
        hoverPrefetchTimer = null;
      }
      prefetchTarget(e.target);
    }
  }, { capture: true, passive: true });

  document.addEventListener('click', (e) => {
    if (mode !== 'edit' || readOnly) return;
    if (e.target === host || host.contains(e.target)) return;
    if (!touchLayout && (e.metaKey || e.ctrlKey) && e.target.closest && e.target.closest('a[href]')) return;
    e.preventDefault();
    e.stopPropagation();
    if (activeEl && activeEl.contains(e.target)) {
      if (openPopover) closePopovers();
      return;
    }
    if (!touchLayout && selEl && selEl === e.target && selInfo && selInfo.editability === 'editable-static' && !activeEl && !workspaceLocked) {
      closePopovers();
      beginEditing(selEl, selMeta, selInfo, { x: e.clientX, y: e.clientY }, selEl.innerHTML);
      renderToolbar();
      return;
    }
    void selectFromClick(e.target, { allowEdit: !touchLayout, point: { x: e.clientX, y: e.clientY } });
  }, true);

  document.addEventListener('click', (e) => {
    if (mode !== 'browse' || readOnly || !hostKnown) return;
    if (e.target === host || (host.contains && host.contains(e.target))) return;
    // Not a plain click, something on the page handled it, or the person is selecting text to copy
    const plain = e.button === 0 && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
    const cand = plain && !hasTextSelection() ? offerCandidate(e.target) : null;
    if (!cand) {
      closeOffer();
      return;
    }
    openOffer(cand, e.clientX, e.clientY);
  });

  document.addEventListener('selectionchange', handleSelectionChange);
  // A double-click selects a word: that is someone copying text, so the offer steps aside.
  document.addEventListener('selectionchange', () => {
    if (offer && hasTextSelection()) closeOffer();
  });
  // The person went on to something outside the preview (the chat, the toolbar).
  window.addEventListener('blur', () => closeOffer());

  document.addEventListener('beforeinput', (e) => {
    if (!activeEl) return;
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && activeEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        e.preventDefault();
        insertLineBreakAtCaret();
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (offer && e.key === 'Escape') {
      e.preventDefault();
      closeOffer();
      return;
    }
    if (mode !== 'edit') return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();

    if (e.key === 'Escape') {
      if (openPopover) {
        e.preventDefault();
        closePopovers();
        if (activeEl) activeEl.focus();
        return;
      }
      if (manualFormatOpen) {
        e.preventDefault();
        manualFormatOpen = false;
        suppressAutoFormat = true;
        renderToolbar();
        return;
      }
      e.preventDefault();
      if (selEl) {
        void clearSelection(true);
        return;
      }
      // Nothing open and nothing selected: Esc leaves Edit, as "Done editing (Esc)" promises.
      // The editor owns the mode, so ask it; it answers with halley:set-mode. A held-down key
      // that just closed the selection does not count as asking to leave.
      if (!e.repeat) window.parent.postMessage({ type: 'halley:request-mode', mode: 'browse' }, '*');
      return;
    }

    // Duplicate shortcut (Cmd+D) when an element is selected
    if (mod && k === 'd' && selEl && selInfo && selInfo.capabilities && selInfo.capabilities.structural && selInfo.capabilities.structural.canDuplicate && !shadow.activeElement) {
      e.preventDefault();
      closePopovers();
      void runMutation({ kind: 'duplicate' });
      return;
    }

    // Global Edit Mode Undo/Redo. Also while a text edit is open but still untouched: clicking the
    // next piece of text saves the previous edit and opens a new one, and the browser's own undo
    // history is empty there, so Ctrl+Z would otherwise do nothing.
    const untouchedEdit = Boolean(activeEl) && activeEl.innerHTML === originalHtml;
    if ((!activeEl || untouchedEdit) && !shadow.activeElement && mod && (k === 'z' || k === 'y')) {
      e.preventDefault();
      if (k === 'y' || e.shiftKey) void performRedo();
      else void performUndo();
      return;
    }

    if (!activeEl) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      insertLineBreakAtCaret();
      return;
    }
    if (mod && k === 's') {
      e.preventDefault();
      void finishEditing(true);
    } else if (mod && k === 'b') {
      e.preventDefault();
      toggleInlineTag('strong', ['b']);
    } else if (mod && k === 'i') {
      e.preventDefault();
      toggleInlineTag('em', ['i']);
    } else if (mod && k === 'u') {
      e.preventDefault();
      toggleInlineTag('u');
    } else if (mod && k === 'k') {
      e.preventDefault();
      const linkBtn = shadow.querySelector('button[data-cmd="link"]');
      void openLinkPopover('inline', linkBtn);
    }
  });

  document.addEventListener('focusout', () => {
    if (!activeEl) return;
    setTimeout(() => {
      if (!activeEl || openPopover) return;
      const focused = document.activeElement;
      if (focused === activeEl || activeEl.contains(focused) || focused === host || shadow.activeElement) return;
      void finishEditing(true);
    }, 120);
  });

  function handleViewportResize() {
    const nextNarrow = isNarrowLayout();
    if (nextNarrow !== lastNarrowLayout) {
      lastNarrowLayout = nextNarrow;
      if (selEl) {
        selSlot = computeLockedSlot(selEl);
        renderToolbar();
        if (openPopover === 'style') renderStylePopoverContent();
        else if (openPopover === 'more') syncMoreSubmode();
      }
    }
    layout();
  }

  window.addEventListener('resize', handleViewportResize);
  window.addEventListener('scroll', () => layout(), { capture: true, passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', handleViewportResize);
    window.visualViewport.addEventListener('scroll', () => layout());
  }

  window.addEventListener('message', (e) => {
    if (e.source && e.source !== window.parent) return;
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'halley:set-mode') {
      hostKnown = true;
      readOnly = Boolean(msg.readOnly);
      if (typeof msg.touchLayout === 'boolean') touchLayout = msg.touchLayout;
      lastNarrowLayout = isNarrowLayout();
      if (typeof msg.safeAreaBottom === 'number' && Number.isFinite(msg.safeAreaBottom)) {
        safeAreaBottom = Math.max(0, Math.round(msg.safeAreaBottom));
      }
      mode = readOnly ? 'browse' : (msg.mode || 'browse');
      // which mode the editor last asked for (tests wait on it; handy when looking at the page)
      host.setAttribute('data-mode', mode);
      syncCursorStyle();
      if (mode === 'browse') void clearSelection(true);
      else if (selEl) {
        selSlot = computeLockedSlot(selEl);
        renderToolbar();
      }
      if (needsLoop()) startLoop(); else layout();
      // "Edit it" on the offer: the editor has switched to Edit, so select what was clicked.
      // (A set-mode for another reason may arrive first, still saying Browse: keep waiting for a moment.)
      const req = pendingEditRequest;
      const fresh = Boolean(req && Date.now() - req.at < 4000);
      if (mode === 'edit' || !fresh) pendingEditRequest = null;
      if (mode === 'edit' && req && fresh && req.rawTarget.isConnected) {
        void selectFromClick(req.rawTarget, {
          allowEdit: !touchLayout,
          point: { x: req.px - window.scrollX, y: req.py - window.scrollY },
        });
      }
    } else if (msg.type === 'halley:viewport') {
      if (typeof msg.occludedBottom === 'number' && Number.isFinite(msg.occludedBottom)) {
        hostOccludedBottom = Math.max(0, Math.round(msg.occludedBottom));
      }
      if (typeof msg.visibleHeight === 'number' && Number.isFinite(msg.visibleHeight)) {
        hostVisibleHeight = Math.max(0, Math.round(msg.visibleHeight));
      }
      layout();
    } else if (msg.type === 'halley:lock') {
      workspaceLocked = Boolean(msg.locked);
      invalidateInspectCache();
      if (workspaceLocked && activeEl) {
        void finishEditing(false);
        showToast('Halley is editing this page…');
      }
      if (workspaceLocked) {
        clientUndoStack.length = 0;
        clientRedoStack.length = 0;
      }
      if (selEl) renderToolbar();
    } else if (msg.type === 'halley:pins') {
      pins = Array.isArray(msg.pins) ? msg.pins : [];
      renderPins();
    } else if (msg.type === 'halley:capture-mode') {
      host.classList.toggle('capture-hide', Boolean(msg.active));
    } else if (msg.type === 'halley:highlight') {
      flashKey = msg.key || null;
      if (flashKey) {
        const el = findByKey(flashKey);
        if (el) {
          const r = el.getBoundingClientRect();
          if (r.bottom < 0 || r.top > visibleBottomY()) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      }
      if (needsLoop()) startLoop(); else layout();
    } else if (msg.type === 'halley:page-progress') {
      const statusEl = document.querySelector('[data-halley-placeholder-status]');
      if (statusEl && typeof msg.message === 'string' && msg.message.trim()) {
        statusEl.textContent = msg.message;
      }
    } else if (msg.type === 'halley:undo' || msg.type === 'halley:redo') {
      // Ctrl/Cmd+Z pressed while keyboard focus was in the host app rather than in this frame.
      if (mode !== 'edit') return;
      if (activeEl && activeEl.innerHTML !== originalHtml) return;
      if (msg.type === 'halley:redo') void performRedo();
      else void performUndo();
    } else if (msg.type === 'halley:refresh') {
      if (!hot) {
        if (activeEl) return;
        tellReloading('turn_end');
        window.location.reload();
        return;
      }
      hot.refresh().then(() => {
        window.parent.postMessage({ type: 'halley:refresh-current', id: msg.id }, window.location.origin);
      }).catch((err) => {
        console.warn('[halley-dev-edit] checking for changes failed; reloading', err);
        if (activeEl) return;
        tellReloading('turn_end');
        window.location.reload();
      });
    } else if (msg.type === 'halley:reload') {
      if (activeEl && !msg.force) return;
      tellReloading(msg.cause || 'other');
      try {
        sessionStorage.setItem('__halley_scroll_y', String(window.scrollY));
      } catch (err) {
        // Expected when storage is blocked (sandbox / privacy mode / quota): scroll is not restored.
        if (!(err instanceof DOMException)) console.warn('[halley-dev-edit] saving scroll position failed', err);
      }
      if (hot) hot.rememberShown();
      window.location.reload();
    }
  });

  // Keep preview navigations out of the editor tab's session history. A same-origin iframe shares
  // the top-level joint history, so every link click here used to become a Back step in the editor
  // (and the editor's Back then left the app). The editor mirrors the route into its own URL
  // instead (halley:route-changed), so in-frame navigations replace the current entry.
  if (window.parent !== window) {
    document.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a || typeof a.href !== 'string') return;
      const target = (a.getAttribute('target') || '').toLowerCase();
      if (target && target !== '_self') return;
      if (a.hasAttribute('download')) return;
      let url;
      try {
        url = new URL(a.href, window.location.href);
      } catch (err) {
        console.warn('[halley-dev-edit] unparsable link href', err);
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      e.preventDefault();
      const here = new URL(window.location.href);
      if (url.pathname === here.pathname && url.search === here.search) {
        // Same page (e.g. a #section link): no new editor step.
        if (url.href.indexOf('#') < 0) tellReloading('navigate');
        window.location.replace(url.href);
        return;
      }
      // Let the editor add the history step first and then navigate this frame: browsers store the
      // frame URL per history entry, so navigating here first would rewrite the previous entry.
      const nextHref = url.href;
      window.parent.postMessage({ type: 'halley:navigate-request', href: nextHref }, '*');
      // No editor answering (e.g. the preview opened on its own): navigate directly.
      setTimeout(() => {
        if (window.location.href !== nextHref) window.location.replace(nextHref);
      }, 1500);
    });
    // Client-side routers (e.g. Astro's ClientRouter) push history entries of their own.
    const replaceState = history.replaceState.bind(history);
    history.pushState = function (state, unused, url) {
      replaceState(state, unused, url);
      setTimeout(notifyRoute, 0);
    };
  }

  window.addEventListener('popstate', () => { invalidateInspectCache(); notifyRoute(); });
  document.addEventListener('astro:page-load', () => { invalidateInspectCache(); notifyRoute(); });
  notifyRoute();
  try {
    const savedY = sessionStorage.getItem('__halley_scroll_y');
    if (savedY !== null) {
      sessionStorage.removeItem('__halley_scroll_y');
      const y = parseInt(savedY, 10);
      if (!Number.isNaN(y) && y > 0) {
        requestAnimationFrame(() => window.scrollTo(0, y));
      }
    }
  } catch (err) {
    // Expected when storage is blocked (sandbox / privacy mode): nothing to restore.
    if (!(err instanceof DOMException)) console.warn('[halley-dev-edit] restoring scroll position failed', err);
  }
  try {
    const pendingToast = sessionStorage.getItem('__halley_toast');
    if (pendingToast !== null) {
      sessionStorage.removeItem('__halley_toast');
      if (pendingToast) showToast(pendingToast);
    }
  } catch (err) {
    // Expected when storage is blocked (sandbox / privacy mode): nothing to show.
    if (!(err instanceof DOMException)) console.warn('[halley-dev-edit] restoring toast failed', err);
  }
  window.parent.postMessage({ type: 'halley:ready', route: currentRoute() }, '*');
  if (hot) {
    hot.setGuards({ isBusy: () => Boolean(activeEl || openPopover), isLocked: () => workspaceLocked });
    hot.announce();
  }
})();
`;
}
