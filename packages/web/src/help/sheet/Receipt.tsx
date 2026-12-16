/**
 * "Here's what I'll send: …  Is that right?" — the person's rendering of the case file: the sentence
 * the server wrote from the evidence, the completeness meter ("What the developer will get: steps ✓
 * logs ✓ goal ✗") with at most **one more question** to fill a gap, an optional voice note or a
 * screenshot with a scribble (both stay inside the church), and the one-line "what leaves" note with
 * the exact text behind it.
 */
import { TicketStub } from '../TicketStub.js';
import { HELP_COMPLETENESS_PERSON_LABELS, HELP_GOALS, HELP_GOAL_IDS, HELP_RECEIPT_NOTHING_TO_REFLECT, type HelpAttachment, type HelpCompletenessItemId, type HelpReceipt } from '@halley/shared';
import { Camera, Check, Mic, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { helpApi } from '../api.js';

const C = { border: '#CFE0D5', ink: '#1F3A2E', soft: '#4B6B5C', accent: '#2F5D4A', accentSoft: '#E3EEE7', warn: '#7A4B00' };

/** The one more question for each gap Help can fill (guided: buttons, never a blank box). */
const FILLS: Record<string, { question: string; choices: Array<{ id: string; label: string }> }> = {
  goal_grid: { question: 'One more thing: what were you hoping to do?', choices: HELP_GOAL_IDS.map((g) => ({ id: g, label: HELP_GOALS[g].title })) },
  dark_when: {
    question: 'One more thing: when did it stop working?',
    choices: [
      { id: 'just_now', label: 'Just now' },
      { id: 'last_hour', label: 'In the last hour' },
      { id: 'earlier_today', label: 'Earlier today' },
    ],
  },
  'idea.what': {
    question: 'One more thing: what would it let you do?',
    choices: [
      { id: 'save_time', label: 'Save time each week' },
      { id: 'clearer', label: 'Make the site clearer for visitors' },
      { id: 'more_help', label: 'Let more people help' },
    ],
  },
  'idea.often': {
    question: 'One more thing: how often would you use it?',
    choices: [
      { id: 'weekly', label: 'Every week' },
      { id: 'monthly', label: 'Every month' },
      { id: 'now_and_then', label: 'Now and then' },
    ],
  },
};

export interface ReceiptProps {
  code: string;
  /** Loads the receipt once the case is filed (the sheet runs it after its queue). */
  load: () => Promise<HelpReceipt>;
  /** What the device knows, shown while the receipt loads or when Halley can't be reached. */
  fallback: string[];
  developer: string;
}

export function Receipt({ code, load, fallback, developer }: ReceiptProps) {
  const [receipt, setReceipt] = useState<HelpReceipt | null>(null);
  const [failed, setFailed] = useState(false);
  const [exact, setExact] = useState(false);
  const [asked, setAsked] = useState(false);
  const [attachments, setAttachments] = useState<HelpAttachment[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const reload = () =>
    load()
      .then((r) => {
        setReceipt(r);
        setAttachments(r.attachments);
      })
      .catch((err) => {
        console.warn('[halley] help: the receipt could not be read', err);
        setFailed(true);
      });
  useEffect(() => {
    void reload();
    // once per card
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // At most one more question: a required gap first; else, on a broken case, the goal when it isn't known (fix round 1)
  const gap = receipt?.completeness.items.find((i) => i.required && !i.ok && i.fill && FILLS[i.fill]) ?? receipt?.completeness.items.find((i) => i.id === 'goal' && !i.ok && i.fill && FILLS[i.fill]) ?? null;
  const fill = gap?.fill ? FILLS[gap.fill]! : null;
  // Fix round 3: when Help is fairly sure of the goal, one tap confirms it; the list only after "No"
  const [notThat, setNotThat] = useState(false);
  const likely = gap?.fill === 'goal_grid' && receipt?.likelyGoal && !notThat ? receipt.likelyGoal : null;
  const answerFill = async (choice: { id: string; label: string }) => {
    setAsked(true);
    const at = Date.now();
    try {
      if (gap!.fill === 'goal_grid') await helpApi.enrichCase(code, { answers: [{ card: 'goal_grid', answer: `goal.${choice.id}`, label: choice.label, at }], goal: { words: choice.label, confirmed: true } });
      else await helpApi.enrichCase(code, { answers: [{ card: gap!.fill!, answer: choice.id, label: choice.label, at }] });
    } catch (err) {
      console.warn('[halley] help: the answer could not be added now', err);
    }
    await reload();
  };

  const attach = async (a: Parameters<typeof helpApi.attach>[1], what: string) => {
    try {
      const saved = await helpApi.attach(code, a);
      setAttachments((list) => [...list, saved]);
      setNote(`${what} kept. It stays in Halley.`);
    } catch (err) {
      console.warn('[halley] help: the attachment could not be kept', err);
      setNote(`I couldn't keep the ${what.toLowerCase()} just now. What you sent is fine without it.`);
    }
  };

  return (
    <div data-testid="help-receipt" className="mt-3 rounded-2xl border bg-white p-3 text-base" style={{ borderColor: C.border }}>
      {/* Decision 41: the ticket stub, small, on what will be sent */}
      <div className="mb-2 inline-flex">
        <TicketStub code={code} size="small" testId="help-receipt-stub" notch="#FFFFFF" />
      </div>
      {receipt ? (
        <p data-testid="help-receipt-sentence" className="leading-relaxed">
          {receipt.sentence}
          {/* Only read back something of theirs; never ask them to confirm what only Help can know */}
          {receipt.sentence !== HELP_RECEIPT_NOTHING_TO_REFLECT && <span className="font-medium"> Is that right?</span>}
        </p>
      ) : (
        <ul className="flex flex-col gap-1" data-testid="help-send-summary">
          {fallback.slice(0, 10).map((l) => (
            <li key={l}>{l}</li>
          ))}
          {failed && <li style={{ color: C.soft }}>Halley's server didn't answer; I'll send what this device has.</li>}
        </ul>
      )}

      {receipt && (
        <div className="mt-3" data-testid="help-meter">
          {/* A stuck note stays in Halley: never "What Sam will get" above "Nothing goes to GitHub" (fix round 3) */}
          <p className="text-sm font-medium" style={{ color: C.ink }} data-testid="help-meter-title">
            {receipt.outward.state === 'not_sent' ? 'What stays in Halley for the office:' : `What ${developer} will get:`}
          </p>
          <ul className="mt-1 flex flex-wrap gap-1.5 text-sm">
            {receipt.completeness.items.map((i) => (
              // In the person's words; a hollow circle means "not yet", never a cross (fix round 1)
              <li key={i.id} data-ok={i.ok ? 'true' : 'false'} className="rounded-full border px-2 py-0.5" style={{ borderColor: C.border, background: i.ok ? C.accentSoft : '#FFF', color: i.ok ? C.accent : C.soft }}>
                {HELP_COMPLETENESS_PERSON_LABELS[i.id as HelpCompletenessItemId] ?? i.label} {i.ok ? '✓' : '○'}
              </li>
            ))}
          </ul>
          <ul className="mt-1 text-xs" style={{ color: C.soft }}>
            {receipt.completeness.items
              .filter((i) => !i.ok && i.why && !(i.fill && FILLS[i.fill] && !asked))
              .map((i) => (
                <li key={i.id}>{i.why}</li>
              ))}
          </ul>
        </div>
      )}

      {likely && !asked && (
        <div className="mt-3 rounded-xl p-3" style={{ background: C.accentSoft }} data-testid="help-fill-likely">
          <p className="text-base font-medium">You were trying to {likely.title.charAt(0).toLowerCase() + likely.title.slice(1)}. Right?</p>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <button type="button" data-testid="help-fill-likely-yes" onClick={() => void answerFill({ id: likely.id, label: likely.title })} className="min-h-11 rounded-xl border bg-white px-3 text-left text-sm font-medium" style={{ borderColor: C.border }}>
              Yes
            </button>
            <button type="button" data-testid="help-fill-likely-no" onClick={() => setNotThat(true)} className="min-h-11 rounded-xl border bg-white px-3 text-left text-sm font-medium" style={{ borderColor: C.border }}>
              No, something else
            </button>
          </div>
        </div>
      )}
      {fill && !asked && !likely && (
        <div className="mt-3 rounded-xl p-3" style={{ background: C.accentSoft }} data-testid="help-fill">
          <p className="text-base font-medium">{fill.question}</p>
          <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {fill.choices.map((ch) => (
              <button key={ch.id} type="button" data-testid={`help-fill-${ch.id}`} onClick={() => void answerFill(ch)} className="min-h-11 rounded-xl border bg-white px-3 text-left text-sm font-medium" style={{ borderColor: C.border }}>
                {ch.label}
              </button>
            ))}
            <button type="button" data-testid="help-fill-skip" onClick={() => setAsked(true)} className="min-h-11 rounded-xl px-3 text-left text-sm underline underline-offset-4" style={{ color: C.soft }}>
              I'm not sure
            </button>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <VoiceNote onDone={(a) => void attach(a, 'Voice note')} />
        <ScreenshotButton onDone={(a) => void attach(a, 'Screenshot')} />
      </div>
      {attachments.length > 0 && (
        <ul className="mt-2 text-sm" data-testid="help-attachments" style={{ color: C.soft }}>
          {attachments.map((a) => (
            <li key={a.id}>
              {a.kind === 'voice' ? 'Voice note' : 'Screenshot'} kept in Halley{a.transcript ? `: “${a.transcript.slice(0, 80)}”` : ''}
            </li>
          ))}
        </ul>
      )}
      {note && (
        <p className="mt-1 text-sm" style={{ color: C.accent }}>
          {note}
        </p>
      )}

      {receipt && (receipt.outward.held ?? []).length > 0 && (
        <p data-testid="help-receipt-held" className="mt-2 text-sm" style={{ color: C.soft }}>
          Kept in Halley: {(receipt.outward.held ?? []).map((h) => h.field).join(', ')}. {developer} gets the rest.
        </p>
      )}
      {receipt && (
        <div className="mt-3 border-t pt-2" style={{ borderColor: C.border }}>
          <button type="button" data-testid="help-what-leaves" onClick={() => setExact((v) => !v)} className="text-left text-sm underline-offset-4 hover:underline" style={{ color: C.soft }}>
            {receipt.outward.line} {receipt.outward.body ? (exact ? 'Hide' : 'See exactly what goes') : ''}
          </button>
          {exact && receipt.outward.body && (
            <div data-testid="help-what-leaves-exact" className="mt-2 max-h-64 overflow-y-auto rounded-xl border bg-[#FAF9F7] p-2 text-xs" style={{ borderColor: C.border }}>
              <p className="font-semibold">{receipt.outward.title}</p>
              <p className="mt-1">Labels: {receipt.outward.labels.join(', ')}</p>
              <pre className="mt-1 whitespace-pre-wrap break-words font-mono">{receipt.outward.body}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type SpeechCtor = new () => { lang: string; continuous: boolean; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; start(): void; stop(): void };

function toBase64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buf) => {
    let bin = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
}

/** A voice note: recorded on the device, kept in Halley; its words go into the brief when the browser can hear them. */
function VoiceNote({ onDone }: { onDone: (a: { kind: 'voice'; mime: string; data: string; transcript?: string }) => void }) {
  const [recording, setRecording] = useState(false);
  const rec = useRef<MediaRecorder | null>(null);
  const speech = useRef<InstanceType<SpeechCtor> | null>(null);
  const words = useRef('');
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null;
  const start = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      console.warn('[halley] help: the microphone was not available', err);
      return;
    }
    const chunks: Blob[] = [];
    const r = new MediaRecorder(stream);
    r.ondataavailable = (e) => chunks.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
      void toBase64(blob).then((data) => onDone({ kind: 'voice', mime: blob.type || 'audio/webm', data, ...(words.current.trim() ? { transcript: words.current.trim() } : {}) }));
    };
    rec.current = r;
    words.current = '';
    const Speech = ((window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: SpeechCtor }).webkitSpeechRecognition) as SpeechCtor | undefined;
    if (Speech) {
      const s = new Speech();
      s.lang = navigator.language || 'en-GB';
      s.continuous = true;
      s.interimResults = false;
      s.onresult = (e) => {
        words.current = Array.from(e.results)
          .map((res) => res[0]?.transcript ?? '')
          .join(' ');
      };
      try {
        s.start();
        speech.current = s;
      } catch (err) {
        console.warn('[halley] help: the words could not be heard', err);
      }
    }
    r.start();
    setRecording(true);
  };
  const stop = () => {
    speech.current?.stop();
    rec.current?.stop();
    setRecording(false);
  };
  return (
    <button type="button" data-testid="help-voice-note" onClick={() => void (recording ? stop() : start())} className="flex min-h-10 items-center gap-1.5 rounded-xl border bg-white px-3 text-sm" style={{ borderColor: C.border }}>
      {recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
      {recording ? 'Stop and keep it' : 'Add a voice note'}
    </button>
  );
}

/** A screenshot (or photo) with a scribble on it: kept in Halley. */
function ScreenshotButton({ onDone }: { onDone: (a: { kind: 'screenshot'; mime: string; data: string }) => void }) {
  const [image, setImage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <button type="button" data-testid="help-screenshot" onClick={() => input.current?.click()} className="flex min-h-10 items-center gap-1.5 rounded-xl border bg-white px-3 text-sm" style={{ borderColor: C.border }}>
        <Camera className="h-4 w-4" />
        Add a screenshot
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="help-screenshot-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = () => setImage(String(reader.result));
          reader.readAsDataURL(f);
          e.target.value = '';
        }}
      />
      {image && (
        <Scribble
          src={image}
          onCancel={() => setImage(null)}
          onSave={(dataUrl) => {
            setImage(null);
            onDone({ kind: 'screenshot', mime: 'image/jpeg', data: dataUrl.split(',')[1] ?? '' });
          }}
        />
      )}
    </>
  );
}

/** Draw on the picture to show where: a red pen, Save or Cancel. */
export function Scribble({ src, onSave, onCancel }: { src: string; onSave: (dataUrl: string) => void; onCancel: () => void }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const c = canvas.current;
      if (!c) return;
      const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
      c.width = Math.round(img.width * scale) || 600;
      c.height = Math.round(img.height * scale) || 400;
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
    };
    img.src = src;
  }, [src]);
  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height };
  };
  return (
    <div className="fixed inset-0 z-[500] flex flex-col items-center justify-center gap-3 bg-black/60 p-4" data-testid="help-scribble">
      <p className="text-base font-semibold text-white">Draw on it to show where.</p>
      <canvas
        ref={canvas}
        className="max-h-[70dvh] max-w-full touch-none rounded-xl bg-white"
        onPointerDown={(e) => {
          drawing.current = true;
          const ctx = canvas.current?.getContext('2d');
          const p = point(e);
          ctx?.beginPath();
          ctx?.moveTo(p.x, p.y);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const ctx = canvas.current?.getContext('2d');
          if (!ctx) return;
          const p = point(e);
          ctx.strokeStyle = '#D12B2B';
          ctx.lineWidth = 6;
          ctx.lineCap = 'round';
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }}
        onPointerUp={() => {
          drawing.current = false;
        }}
      />
      <div className="flex gap-2">
        <button type="button" data-testid="help-scribble-save" onClick={() => onSave(canvas.current?.toDataURL('image/jpeg', 0.85) ?? '')} className="flex min-h-11 items-center gap-1.5 rounded-2xl bg-white px-4 text-sm font-semibold">
          <Check className="h-4 w-4" /> Keep it
        </button>
        <button type="button" onClick={onCancel} className="flex min-h-11 items-center gap-1.5 rounded-2xl px-4 text-sm font-semibold text-white">
          <X className="h-4 w-4" /> Cancel
        </button>
      </div>
    </div>
  );
}
