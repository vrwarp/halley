/**
 * The replay in Halley (slice 6): one scrubber over the step strip, the storyboard, replay B (Halley's
 * screen rebuilt from its recorded state) and replay A (the masked recording of the Halley page), with
 * the server's lines beside each step (joined by request id, on Halley's clock).
 *
 * Words: the people who may watch (the person, Joy, admins) get them from the server; the masked
 * recording still starts with every word as a grey block ("Show words" to see them). Halley's own
 * labels (from its code) show either way.
 */
import { PREVIEW_NOT_RECORDED_NOTE, labelKnown, labelWords, storyboard, type HelpDomEvent, type HelpReplay, type HelpReplayLayer, type HelpStateEvent } from '@halley/shared';
import { ArrowDown, ArrowLeft } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { helpApi, plainHelpError } from '../api.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', accentSoft: '#E3EEE7', note: '#FCEFD6', noteInk: '#7A4B00', fail: '#B42318', block: '#C9D3CD' };

const OPEN_KEY = 'halley.help.openReplay';

/** The next case page opened should start at its replay (Help's "See the full replay"). */
export function openReplayNext(code: string): void {
  try {
    sessionStorage.setItem(OPEN_KEY, code);
  } catch (err) {
    console.warn('[halley] help: could not remember to open the replay', err);
  }
}

function takeOpenReplay(code: string): boolean {
  try {
    const want = sessionStorage.getItem(OPEN_KEY);
    if (want && want === code) {
      sessionStorage.removeItem(OPEN_KEY);
      return true;
    }
  } catch (err) {
    console.warn('[halley] help: could not read whether to open the replay', err);
  }
  return typeof window !== 'undefined' && window.location.hash === '#replay';
}

const SCREEN_WORDS: Record<string, string> = { dashboard: 'The list of drafts', editor: 'The editor', 'sign-in': 'Sign in', signin: 'Sign in', admin: 'Admin', help: 'My help', 'help-admin': 'Help board', unknown: 'Halley' };

function clock(at: number): string {
  return at ? new Date(at).toISOString().slice(11, 23) : '';
}

// ---------------------------------------------------------------------------------------------
// Replay A: a masked frame
// ---------------------------------------------------------------------------------------------

export function FrameView({ frame, words, ring, width, failure, testId, plain }: { frame: HelpDomEvent; words: boolean; ring?: { x: number; y: number; w: number; h: number } | null; width: number; failure?: boolean; testId?: string; plain?: boolean }) {
  const scale = frame.vw > 0 ? width / frame.vw : 1;
  const height = Math.max(40, Math.round(frame.vh * scale));
  const texts = frame.inside?.texts ?? [];
  return (
    <div data-testid={testId} className="relative overflow-hidden rounded-lg border bg-white" style={{ width, height, borderColor: failure ? C.fail : C.border }}>
      {frame.nodes.map((n, i) => {
        if (n.p === -1 && !n.bg) return null;
        const style = { left: n.x * scale, top: n.y * scale, width: Math.max(1, n.w * scale), height: Math.max(1, n.h * scale), background: n.bg ?? undefined } as const;
        if (n.frame) {
          return (
            <div key={i} className="absolute flex items-center justify-center text-center" style={{ ...style, background: 'repeating-linear-gradient(45deg,#E7ECE9,#E7ECE9 6px,#DCE3DF 6px,#DCE3DF 12px)', fontSize: Math.max(8, 11 * scale * 2) }} data-replay-preview>
              {width > 200 && <span style={{ color: C.soft }}>{n.frame === 'preview' ? "Site preview (can't be recorded)" : 'Embedded frame'}</span>}
            </div>
          );
        }
        if (n.img) return <div key={i} className="absolute" style={{ ...style, background: '#D9DEDB' }} />;
        const word = words && n.ti !== undefined ? texts[n.ti] : undefined;
        // Decision 78: the person's boxes show Halley's own fixed labels (from its code, never page
        // content or anything typed), but never Help's own internal names (fix round 3: "answer what now")
        const label = n.label && (plain ? !HELP_OWN.test(n.label) && labelKnown(n.label) : n.role === 'button' || n.tag === 'button') ? labelWords(n.label) : null;
        const labelSize = plain ? Math.max(7, Math.min(12, n.h * scale * 0.7)) : Math.max(6, 10 * scale * 1.5);
        // The person's thumbnail draws a label only where it fits its box, never cut to "That …" (fix round 9)
        const labelFits = Boolean(label) && (plain ? width >= 100 && n.w * scale >= label!.length * labelSize * 0.55 : width > 300);
        return (
          <div key={i} className="absolute overflow-hidden" style={{ ...style, border: n.input ? `1px solid ${C.border}` : n.label ? `1px dashed ${C.border}` : undefined, opacity: n.disabled ? 0.5 : 1 }}>
            {word ? (
              <span className="block truncate leading-none" style={{ fontSize: Math.max(6, Math.min(14, n.h * scale * 0.7)), color: C.ink }}>
                {word}
              </span>
            ) : labelFits ? (
              <span className="block truncate leading-none" style={{ fontSize: labelSize, color: C.soft }}>
                {label}
              </span>
            ) : n.text && !plain ? (
              // Decision 78: no grey bars in the person's view (their page's words are never drawn there)
              <span className="block rounded-sm" style={{ width: Math.min(n.w * scale, n.text * 6 * scale), height: Math.max(2, Math.min(8, n.h * scale * 0.5)), marginTop: 1, background: C.block }} />
            ) : null}
          </div>
        );
      })}
      {ring && <div className="pointer-events-none absolute rounded-full" style={{ left: ring.x * scale - 4, top: ring.y * scale - 4, width: ring.w * scale + 8, height: ring.h * scale + 8, border: `3px solid ${C.fail}` }} data-testid={testId ? 'replay-ring' : 'replay-thumb-ring'} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Replay B: Halley's screen rebuilt from its state
// ---------------------------------------------------------------------------------------------

const PUBLISH_WORDS: Record<string, string> = { idle: 'Not publishing', building: 'Publishing…', checking: 'Checking…', failed_checks: 'Publish stopped at the checks', failed: 'Publish failed', failed_conflict: 'Publish stopped (a conflict)', failed_ci: 'Publish stopped (the build)', live: 'Published' };

/** Help's own panels, notices and buttons (folded into "Help was open" in the person's view). */
const HELP_OWN = /^(help[-._ ]|didnt-work[-.]|error-card\.)|^help$/;
/** Labels only the help page at /help carries. */
const HELP_PAGE = /^(help-lite|case-form)/;

export function StateView({ state, words, compact, plain, noHelp }: { state: HelpStateEvent; words: boolean; compact?: boolean; plain?: boolean; noHelp?: boolean }) {
  const d = state.draft;
  const turns = state.inside?.turns ?? [];
  const chip = (text: string, tone: 'ok' | 'warn' | 'plain' = 'plain') => (
    <span className="rounded-full px-2 py-0.5 text-xs" style={{ background: tone === 'ok' ? C.accentSoft : tone === 'warn' ? C.note : '#F4F4F2', color: tone === 'warn' ? C.noteInk : C.ink }}>
      {text}
    </span>
  );
  return (
    <div data-testid={compact ? 'replay-state-thumb' : 'replay-state'} className="overflow-hidden rounded-lg border bg-[#FAF9F7] text-sm" style={{ borderColor: C.border, color: C.ink }}>
      <div className="flex items-center justify-between px-3 py-2 text-xs font-semibold text-white" style={{ background: C.accent }}>
        <span>{SCREEN_WORDS[state.screen] ?? state.screen}</span>
        {!plain && <span className="font-mono font-normal opacity-80">{state.route}</span>}
      </div>
      <div className={`flex flex-col gap-2 ${compact ? 'p-2' : 'p-3'}`}>
        {words && state.inside?.title && <p className="font-semibold">{state.inside.title}</p>}
        {d && (
          <div className="flex flex-wrap gap-1.5">
            {d.status && chip(`Draft ${d.status}`, d.status === 'running' ? 'ok' : 'warn')}
            {d.preview && chip(d.preview === 'ready' ? 'Preview ready' : d.preview === 'starting' ? 'Preview starting' : d.preview === 'stopped' ? 'Preview stopped' : 'Preview unknown', d.preview === 'ready' ? 'ok' : 'warn')}
            {typeof d.changes === 'number' && chip(`${d.changes} ${d.changes === 1 ? 'change' : 'changes'}`)}
            {d.publish && chip(PUBLISH_WORDS[d.publish] ?? `Publish: ${d.publish}`, /fail/.test(d.publish) ? 'warn' : 'plain')}
            {d.busy && chip('Assistant working…')}
          </div>
        )}
        {state.panel && !HELP_OWN.test(state.panel) && <p className="rounded-md border bg-white px-2 py-1 text-xs" style={{ borderColor: C.border }}>Open: {labelWords(state.panel)}</p>}
        {state.notices
          ?.filter((n) => !HELP_OWN.test(n))
          .map((n) => (
            <p key={n} className="rounded-md px-2 py-1 text-xs" style={{ background: C.note, color: C.noteInk }}>
              {/* The person's view in plain words (fix round 4: never "Notice: load error") */}
              {plain ? (/error|fail/.test(n) ? "Something here didn't load." : `Halley showed: ${labelWords(n)}.`) : `Notice: ${labelWords(n)}`}
            </p>
          ))}
        {!compact && state.controls && state.controls.length > 0 && <ScreenSketch state={state} />}
        {(turns.length > 0 || (state.turns ?? 0) > 0) && !compact && (
          <div className="flex flex-col gap-1">
            {(turns.length ? turns : Array.from({ length: Math.min(state.turns ?? 0, 4) }, () => null)).slice(-4).map((t, i) => (
              <div key={i} className={`max-w-[85%] rounded-xl px-2 py-1 text-xs ${t?.who === 'person' ? 'self-end' : 'self-start'}`} style={{ background: t?.who === 'person' ? C.accentSoft : '#FFFFFF', border: `1px solid ${C.border}` }}>
                {words && t ? t.text : <span className="inline-block h-2 rounded-sm align-middle" style={{ width: Math.min(160, (t?.text.length ?? 20) * 4), background: C.block }} />}
              </div>
            ))}
          </div>
        )}
        {/* Decision 56: Halley as it was underneath, Help folded into one small chip (never its sheet, card ids or internal names) */}
        {!noHelp && (state.help || (state.panel && HELP_OWN.test(state.panel)) || (state.controls ?? []).some((c) => HELP_OWN.test(c.label))) && (
          <p data-testid="replay-state-help" className="rounded-xl border bg-white px-2 py-1 text-xs font-semibold" style={{ borderColor: C.accent, color: C.accent }}>
            Help was open
          </p>
        )}
        {typeof state.scrollPct === 'number' && state.scrollPct > 0 && !compact && <p className="text-xs" style={{ color: C.soft }}>Scrolled {state.scrollPct}% down</p>}
      </div>
    </div>
  );
}

/** One of Halley's controls drawn as it looks (its real label, greyed out when it was). */
function Control({ label, disabled, wide }: { label: string; disabled?: boolean; wide?: boolean }) {
  const primary = /publish|new-edit|send/.test(label);
  return (
    <span
      data-replay-control={label}
      title={disabled ? 'Greyed out' : undefined}
      className={`inline-flex items-center rounded-lg border px-2 py-1 text-xs ${wide ? 'flex-1' : ''}`}
      style={{ borderColor: C.border, background: primary ? (disabled ? '#A8A29E' : '#1C1917') : '#FFFFFF', color: primary ? '#FFFFFF' : C.ink, opacity: disabled ? 0.5 : 1 }}
    >
      {labelWords(label)}
      {disabled ? ' (greyed out)' : ''}
    </span>
  );
}

/**
 * The screen rebuilt from its controls (fix round 1: more than a row of chips, with Halley's real
 * labels): the toolbar, the box and buttons of the list of drafts, the chat with its box and Send,
 * and the preview with what it was doing.
 */
function ScreenSketch({ state }: { state: HelpStateEvent }) {
  const controls = (state.controls ?? []).filter((c) => !HELP_OWN.test(c.label));
  const group = (re: RegExp) => controls.filter((c) => re.test(c.label));
  const toolbar = group(/^(editor\.|preview\.|page\.switcher|publish|chat\.open)/);
  const chat = group(/^(composer|chat\.(?!open))/);
  const main = controls.filter((c) => !toolbar.includes(c) && !chat.includes(c));
  const preview = state.draft?.preview;
  return (
    <div data-testid="replay-sketch" className="flex flex-col gap-2 rounded-lg border bg-white p-2" style={{ borderColor: C.border }}>
      {toolbar.length > 0 && (
        <div className="flex flex-wrap items-center justify-end gap-1 border-b pb-2" style={{ borderColor: C.border }}>
          {toolbar.map((c) => (
            <Control key={c.label} label={c.label} disabled={c.disabled} />
          ))}
        </div>
      )}
      {state.screen === 'dashboard' && (
        <div className="flex flex-col gap-1">
          {main.some((c) => c.label === 'dashboard.title') && <span className="h-7 rounded-lg border" style={{ borderColor: C.border }} aria-label="the box for what to change" />}
          <div className="flex flex-wrap gap-1">
            {main
              .filter((c) => c.label !== 'dashboard.title')
              .map((c) => (
                <Control key={c.label} label={c.label} disabled={c.disabled} />
              ))}
          </div>
          {[0, 1, 2].map((k) => (
            <span key={k} className="h-3 rounded-sm" style={{ background: '#EFECE7', width: `${80 - k * 15}%` }} />
          ))}
        </div>
      )}
      {state.screen !== 'dashboard' && (
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          {(chat.length > 0 || (state.turns ?? 0) > 0) && (
            <div className="flex min-w-0 flex-col justify-end gap-1 rounded-md p-1" style={{ background: '#FAF9F7' }}>
              <span className="text-[10px] font-semibold" style={{ color: C.soft }}>
                The chat
              </span>
              <div className="flex items-center gap-1">
                {chat.some((c) => c.label === 'composer-input') && <span className="h-6 flex-1 rounded-md border bg-white" style={{ borderColor: C.border }} />}
                {chat
                  .filter((c) => c.label !== 'composer-input')
                  .map((c) => (
                    <Control key={c.label} label={c.label} disabled={c.disabled} />
                  ))}
              </div>
            </div>
          )}
          {state.screen === 'editor' && (
            <div className="flex min-h-16 items-center justify-center rounded-md text-xs" style={{ background: 'repeating-linear-gradient(45deg,#F2F5F3,#F2F5F3 6px,#E9EEEB 6px,#E9EEEB 12px)', color: C.soft }}>
              {preview === 'stopped' ? 'The preview had stopped' : preview === 'starting' ? 'The preview was starting' : 'The preview of the site'}
            </div>
          )}
          {main.length > 0 && (
            <div className="flex flex-wrap gap-1 sm:col-span-2">
              {main.map((c) => (
                <Control key={c.label} label={c.label} disabled={c.disabled} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The storyboard
// ---------------------------------------------------------------------------------------------

/** The screen a step was on, in Halley's words ("the list of drafts"), from the last screen step before it. */
function screenOf(replay: HelpReplay, step: number): string | null {
  const s = replay.steps.slice(0, step + 1).reverse().find((x) => x.kind === 'screen');
  return s ? s.line.replace(/^Opened /, '').replace(/\.$/, '') : null;
}

export function Storyboard({ replay, max = 8, words, onPick, current, bigArrow, person }: { replay: HelpReplay; max?: number; words: boolean; onPick?: (step: number) => void; current?: number; bigArrow?: boolean; person?: boolean }) {
  const panels = storyboard(replay, person ? Math.min(max, 5) : max, { person });
  if (panels.length === 0) return <p className="text-sm" style={{ color: C.soft }}>Nothing to show yet.</p>;
  if (person) {
    // The person's own replay (fix round 1): their steps in their words, fitting a phone (no sideways
    // scroll), no times or codes, and a big arrow at the step where Halley stopped
    return (
      <ol data-testid="replay-storyboard" data-person="true" className="flex w-full min-w-0 flex-col gap-2">
        {panels.map((p) => {
          const kept = p.frame !== null ? replay.frames[p.frame]?.ev : undefined;
          // Decision 56 (fix round 7): a picture of the help page (/help) is Help's own, not Halley
          // underneath: it is drawn as Help, never under the last screen of Halley's that was open
          const helpPage = Boolean(kept?.nodes.some((n) => n.label && HELP_PAGE.test(n.label)));
          const frame = helpPage ? undefined : kept;
          const state = helpPage ? undefined : p.state !== null ? replay.states[p.state]?.ev : undefined;
          // Decision 78 (fix round 5): every box carries Halley's own label for what the step touched; the
          // failing one says "That didn't work", the error card's own title
          const s = replay.steps[p.step];
          const caption = p.failure ? "That didn't work" : s?.label && !HELP_OWN.test(s.label) ? labelWords(s.label) : state ? (SCREEN_WORDS[state.screen] ?? null) : null;
          // Under "That didn't work": what was pressed for it ("New edit"), else the screen (fix round 10:
          // Bea's New edit read "the list of drafts")
          const pressed = p.failure ? replay.steps.slice(0, p.step + 1).reverse().find((x) => x.kind === 'tap' && x.label && !HELP_OWN.test(x.label))?.label : undefined;
          const failedOn = pressed ? labelWords(pressed) : screenOf(replay, p.step);
          return (
            <li key={p.step} className="flex min-w-0 items-center gap-3">
              <button type="button" data-testid="replay-panel" data-failure={p.failure ? 'true' : undefined} onClick={() => onPick?.(p.step)} className="relative w-28 shrink-0 text-left">
                {frame ? (
                  <>
                    <FrameView frame={frame} words={false} ring={p.ring} width={112} failure={p.failure} plain />
                    {caption && (
                      // Wraps rather than cut ("the box for what to …", fix round 8)
                      <span data-testid="replay-panel-label" className="mt-0.5 block break-words text-[11px] font-semibold leading-tight" style={{ color: p.failure ? C.fail : C.ink }}>
                        {caption}
                      </span>
                    )}
                    {/* The failing box also names the screen it was on (fix round 6: it carried no label) */}
                    {p.failure && failedOn && (
                      <span data-testid="replay-panel-screen" className="block truncate text-[11px]" style={{ color: C.soft }}>
                        {failedOn}
                      </span>
                    )}
                  </>
                ) : (
                  // No picture kept: a small drawn screen with its name, never an empty box (fix round 3); a
                  // step with only Halley's state is drawn the same way (fix round 10: not a heading block)
                  <>
                    <div data-testid="replay-panel-drawn" className="flex h-16 flex-col overflow-hidden rounded-lg border bg-white" style={{ borderColor: p.failure ? C.fail : C.border }}>
                      <span className="px-1.5 py-0.5 text-[10px] font-semibold text-white" style={{ background: C.accent }}>
                        {helpPage ? 'Help' : 'Halley'}
                      </span>
                      {/* Decision 78: no grey bars; the screen's name, from Halley's own words */}
                      <span className="m-1 truncate text-[10px]" style={{ color: p.failure ? C.fail : C.soft }}>
                        {helpPage ? 'the help page' : state ? (SCREEN_WORDS[state.screen] ?? 'Halley').toLowerCase() : p.line.replace(/^You opened /, '').replace(/\.$/, '')}
                      </span>
                    </div>
                    {!helpPage && caption && caption !== (state && SCREEN_WORDS[state.screen]) && (
                      <span data-testid="replay-panel-label" className="mt-0.5 block break-words text-[11px] font-semibold leading-tight" style={{ color: p.failure ? C.fail : C.ink }}>
                        {caption}
                      </span>
                    )}
                    {/* The help page's box is Help's (decision 56); what stopped was Halley: "Halley didn't answer" (fix round 9) */}
                    {helpPage && p.failure && s?.kind === 'request' && !s.line.startsWith('It failed') && (
                      <span data-testid="replay-panel-label" className="mt-0.5 block text-[11px] font-semibold leading-tight" style={{ color: C.fail }}>
                        {s.line.replace(/\.$/, '')}
                      </span>
                    )}
                  </>
                )}
              </button>
              <div className="min-w-0 flex-1">
                {p.failure && bigArrow && (
                  <span data-testid="replay-failure-arrow" aria-hidden className="mr-1 inline-flex align-middle" style={{ color: C.fail }}>
                    <ArrowLeft className="h-5 w-5" />
                  </span>
                )}
                <span className="text-base leading-snug" style={{ color: p.failure ? C.fail : C.ink, fontWeight: p.failure ? 700 : 400 }}>
                  {p.line}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    );
  }
  return (
    <ol data-testid="replay-storyboard" className="flex gap-2 overflow-x-auto pb-1">
      {panels.map((p, i) => {
        const frame = p.frame !== null ? replay.frames[p.frame]?.ev : undefined;
        const state = p.state !== null ? replay.states[p.state]?.ev : undefined;
        return (
          <li key={p.step} className="flex w-36 shrink-0 flex-col gap-1">
            <button type="button" data-testid="replay-panel" data-failure={p.failure ? 'true' : undefined} onClick={() => onPick?.(p.step)} className="relative text-left" style={{ outline: current === p.step ? `2px solid ${C.accent}` : undefined, borderRadius: 8 }}>
              {frame ? <FrameView frame={frame} words={false} ring={p.ring} width={144} failure={p.failure} /> : state ? <StateView state={state} words={words} compact /> : <div className="flex h-20 items-center justify-center rounded-lg border bg-[#FAF9F7] text-xs" style={{ borderColor: p.failure ? C.fail : C.border, color: C.soft }}>{i + 1}</div>}
              {p.failure && bigArrow && (
                <span data-testid="replay-failure-arrow" aria-label="It went wrong here" className="absolute -top-3 left-1/2 -translate-x-1/2" style={{ color: C.fail }}>
                  <ArrowDown className="h-5 w-5" />
                </span>
              )}
            </button>
            <span className="text-xs leading-snug" style={{ color: p.failure ? C.fail : C.ink, fontWeight: p.failure ? 600 : 400 }}>
              {p.failure ? `It went wrong here: ${p.line}` : p.line}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------------------------------------
// The full replay
// ---------------------------------------------------------------------------------------------

function layerWord(name: string, l: HelpReplayLayer): string {
  if (l.state === 'present') return `${name}: ${l.count}`;
  if (l.state === 'shed') return `${name}: not kept`;
  if (l.state === 'evicted') return `${name}: removed`;
  return `${name}: none`;
}

export function ReplayView({ replay, person = false }: { replay: HelpReplay; person?: boolean }) {
  const [i, setI] = useState(() => replay.failure ?? Math.max(0, replay.steps.length - 1));
  const [showWords, setShowWords] = useState(false);
  const step = replay.steps[i];
  const state = step && step.state !== null ? replay.states[step.state]?.ev : undefined;
  const frame = step && step.frame !== null ? replay.frames[step.frame]?.ev : undefined;
  const ring = step && step.kind === 'tap' && frame && step.label ? (frame.nodes.find((n) => n.label === step.label) ?? null) : null;
  const words = !replay.masked;
  const nearby = useMemo(() => {
    if (!step) return [];
    return replay.server.map((l, k) => ({ l, k })).filter(({ l }) => l.step === step.i || Math.abs(l.at - step.at) <= 5_000);
  }, [replay.server, step]);
  const why = [replay.layers.b, replay.layers.a, replay.layers.server].map((l) => l.why).filter((w): w is string => Boolean(w));
  return (
    <div data-testid="replay" data-person={person ? 'true' : undefined} className="flex w-full min-w-0 max-w-full flex-col gap-3 overflow-hidden text-sm" style={{ color: C.ink }}>
      {!person && <p data-testid="replay-layers" className="text-xs" style={{ color: C.soft }}>
        {[layerWord('Steps', replay.layers.strip), layerWord('Rebuilt screens', replay.layers.b), layerWord('Masked recording', replay.layers.a), layerWord("Server's lines", replay.layers.server)].join(' · ')}
        {replay.clock.source === 'requests' ? ` · Clocks lined up (this device was ${Math.abs(Math.round(replay.clock.offsetMs / 100) / 10)} s ${replay.clock.offsetMs >= 0 ? 'behind' : 'ahead of'} Halley)` : ''}
      </p>}
      {[...why, ...replay.notes].map((n) => (
        <p key={n} data-testid={n === PREVIEW_NOT_RECORDED_NOTE ? 'replay-preview-note' : 'replay-note'} className="rounded-lg px-3 py-2 text-xs" style={{ background: C.note, color: C.noteInk }}>
          {n}
        </p>
      ))}
      {replay.steps.length === 0 ? (
        <p style={{ color: C.soft }}>This device didn't keep any steps for this case.</p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Previous step" data-testid="replay-prev" disabled={i <= 0} onClick={() => setI((x) => Math.max(0, x - 1))} className="min-h-10 rounded-xl border bg-white px-3 disabled:opacity-40" style={{ borderColor: C.border }}>
              ‹
            </button>
            <input type="range" aria-label="Replay position" data-testid="replay-scrubber" min={0} max={replay.steps.length - 1} value={i} onChange={(e) => setI(Number(e.target.value))} className="flex-1" />
            <button type="button" aria-label="Next step" data-testid="replay-next" disabled={i >= replay.steps.length - 1} onClick={() => setI((x) => Math.min(replay.steps.length - 1, x + 1))} className="min-h-10 rounded-xl border bg-white px-3 disabled:opacity-40" style={{ borderColor: C.border }}>
              ›
            </button>
          </div>
          {/* The failing step's words are said once, beside the storyboard's arrow (fix round 5) */}
          {step && !(person && step.failed) && (
            <p data-testid="replay-current" className="font-medium" style={{ color: step.failed ? C.fail : C.ink }}>
              {person ? (step.person ?? (step.help ? 'In Help.' : '…')) : `Step ${i + 1} of ${replay.steps.length} · ${clock(step.at)} · ${step.line}`}
            </p>
          )}
          <Storyboard replay={replay} words={words} current={i} onPick={setI} person={person} bigArrow={person} />
          <div className="grid min-w-0 gap-3 lg:grid-cols-2">
            <section className="min-w-0 overflow-hidden">
              <h3 className="mb-1 text-xs font-semibold" style={{ color: C.soft }}>
                {person ? 'What you saw' : "What they saw (rebuilt from Halley's state)"}
              </h3>
              {state ? <StateView state={state} words={words} plain={person} /> : <p className="text-xs" style={{ color: C.soft }}>{person ? 'No picture of this step.' : (replay.layers.b.why ?? 'No rebuilt screen for this step.')}</p>}
            </section>
            <section className="min-w-0 overflow-hidden">
              <div className="mb-1 flex items-center justify-between">
                <h3 className="text-xs font-semibold" style={{ color: C.soft }}>
                  {person ? 'The page' : 'The Halley page (masked recording)'}
                </h3>
                {words && frame && (
                  <button type="button" data-testid="replay-show-words" onClick={() => setShowWords((v) => !v)} className="text-xs underline underline-offset-4" style={{ color: C.soft }}>
                    {showWords ? 'Hide words' : 'Show words'}
                  </button>
                )}
              </div>
              {frame ? <FrameWidth>{(w) => <FrameView testId="replay-frame" frame={frame} words={words && showWords} ring={ring} width={w} failure={step?.failed} plain={person} />}</FrameWidth> : <p className="text-xs" style={{ color: C.soft }}>{person ? 'No picture of this step.' : (replay.layers.a.why ?? 'No masked frame for this step.')}</p>}
            </section>
          </div>
          {!person && <section>
            <h3 className="mb-1 text-xs font-semibold" style={{ color: C.soft }}>
              The steps
            </h3>
            <ol data-testid="replay-strip" className="max-h-56 overflow-y-auto rounded-lg border bg-white p-2 text-xs" style={{ borderColor: C.border }}>
              {replay.steps.map((s) => (
                <li key={s.i}>
                  <button type="button" onClick={() => setI(s.i)} className="w-full rounded px-1 py-0.5 text-left" style={{ background: s.i === i ? C.accentSoft : undefined, color: s.failed ? C.fail : s.help ? C.soft : C.ink }} aria-current={s.i === i ? 'step' : undefined}>
                    <span className="font-mono" style={{ color: C.soft }}>
                      {clock(s.at)}
                    </span>{' '}
                    {s.line}
                    {s.server.length > 0 ? ` · server ${s.server.length}` : ''}
                  </button>
                </li>
              ))}
            </ol>
          </section>}
          {!person && <section>
            <h3 className="mb-1 text-xs font-semibold" style={{ color: C.soft }}>
              Halley's server at this moment
            </h3>
            {nearby.length === 0 ? (
              <p className="text-xs" style={{ color: C.soft }}>{replay.layers.server.why ?? 'No server lines near this step.'}</p>
            ) : (
              <ul data-testid="replay-server" className="max-h-48 overflow-y-auto font-mono text-xs">
                {nearby.map(({ l, k }) => (
                  <li key={k} data-joined={l.step === step?.i ? 'true' : undefined} style={{ color: l.level === 'error' || l.level === 'fatal' ? C.fail : C.noteInk, fontWeight: l.step === step?.i ? 600 : 400 }}>
                    {clock(l.at)} {l.component} {l.level}
                    {l.code ? ` ${l.code}` : ''}
                    {l.status !== null ? ` ${l.status}` : ''}
                    {l.ms !== null ? ` ${Math.round(l.ms)} ms` : ''}
                    {l.requestId ? ` [${l.requestId}]` : ''}
                    {words && l.text ? ` · ${l.text}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </section>}
        </>
      )}
    </div>
  );
}

/** Gives a child the width it has (the masked frame scales to it). */
function FrameWidth({ children }: { children: (w: number) => ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(480);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setW(Math.max(200, Math.min(900, Math.round(el.clientWidth || 480))));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={ref}>{children(w)}</div>;
}

/** The case page's replay: for the person, Joy and admins (the server says no to anyone else). */
export function ReplaySection({ code, person = false }: { code: string; person?: boolean }) {
  const [replay, setReplay] = useState<HelpReplay | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Decision 36: the person's own replay is the storyboard (with "where Halley stopped"); the full
  // replay is one tap away, never opened instead of it
  const [open, setOpen] = useState(() => takeOpenReplay(code) && !person);
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    helpApi
      .replay(code)
      .then(setReplay)
      .catch((err) => setError(plainHelpError(err)));
  }, [code]);
  useEffect(() => {
    if (open && replay) ref.current?.scrollIntoView?.({ block: 'start' });
  }, [open, replay]);
  // Nothing to draw (fix round 9: Ken's borrowed phone sent notes but no steps, and read "Nothing to show yet")
  if (error || (replay && storyboard(replay, 8, { person }).length === 0)) return null;
  return (
    <section ref={ref} id="replay" data-testid="help-replay" className="min-w-0 max-w-full overflow-hidden rounded-2xl border bg-white p-5" style={{ borderColor: C.border }}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">What happened (replay)</h2>
        <button type="button" data-testid="help-replay-toggle" onClick={() => setOpen((v) => !v)} className="text-sm underline underline-offset-4" style={{ color: C.soft }}>
          {open ? (person ? 'Back to summary' : 'Hide') : person ? 'See the full replay' : 'Watch it'}
        </button>
      </div>
      {!replay ? (
        <p className="mt-2 text-xs" style={{ color: C.soft }}>Loading…</p>
      ) : open ? (
        <div className="mt-3">
          {/* The full replay, one tap from their pictures (decision 36); the person's version for the person:
              the same scrubber and rebuilt screen, without times, codes or Help's internal names (fix round 3) */}
          <ReplayView replay={replay} person={person} />
        </div>
      ) : (
        <div className="mt-3">
          <Storyboard replay={replay} words={!replay.masked} bigArrow max={6} onPick={() => setOpen(true)} person={person} />
        </div>
      )}
    </section>
  );
}
