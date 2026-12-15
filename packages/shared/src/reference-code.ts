/**
 * Halley Help reference codes: one short code per problem, made on the device, offline.
 *
 * Format: `HLP-DDDN-NRRC` (8 characters after the prefix, two groups of four), for example
 * `HLP-7K2Q-M4XA`.
 *
 *  - `DDD` the day the problem happened: days since 2025-01-01 (UTC), base 24 (lasts until 2062).
 *  - `NN`  the device's short id (576 values), kept on the device, so a code read out on the phone
 *          can be matched with the case that arrives later from that device.
 *  - `RR`  randomness (576 values). The device remembers the codes it made and never repeats one,
 *          so codes are unique per device and day; two devices only collide when they share a
 *          device id, the day and both random characters (about 1 in 330,000 per pair of codes).
 *  - `C`   a check character (Luhn mod 24), so a misheard or mistyped character is caught.
 *
 * The alphabet has 24 characters with no 0/O, 1/I/L, B/8, S/5, Z/2, G/6, Q, U/V pairs that are
 * easily confused when read aloud or written by hand. Parsing is forgiving: case, spaces, dashes
 * and the prefix are optional, and B, S, Z and G are read as 8, 5, 2 and 6.
 */

export const REFERENCE_CODE_ALPHABET = '23456789ACDEFHJKMNPRTWXY';
const N = REFERENCE_CODE_ALPHABET.length; // 24
export const REFERENCE_CODE_PREFIX = 'HLP';
const EPOCH_MS = Date.UTC(2025, 0, 1);
const DAY_MS = 86_400_000;

/** Characters people may say or type instead of an alphabet character. */
const LOOKALIKES: Record<string, string> = { B: '8', S: '5', Z: '2', G: '6' };

export interface ReferenceCodeParts {
  /** The UTC day, `YYYY-MM-DD`. */
  day: string;
  deviceId: string;
  random: string;
}

function encode(value: number, width: number): string {
  let out = '';
  let v = value;
  for (let i = 0; i < width; i++) {
    out = REFERENCE_CODE_ALPHABET[v % N] + out;
    v = Math.floor(v / N);
  }
  return out;
}

function decode(chars: string): number {
  let v = 0;
  for (const ch of chars) {
    const d = REFERENCE_CODE_ALPHABET.indexOf(ch);
    if (d < 0) return Number.NaN;
    v = v * N + d;
  }
  return v;
}

/** Luhn mod N check character over `payload`. */
function checkChar(payload: string): string {
  let factor = 2;
  let sum = 0;
  for (let i = payload.length - 1; i >= 0; i--) {
    let addend = factor * REFERENCE_CODE_ALPHABET.indexOf(payload[i]!);
    factor = factor === 2 ? 1 : 2;
    addend = Math.floor(addend / N) + (addend % N);
    sum += addend;
  }
  return REFERENCE_CODE_ALPHABET[(N - (sum % N)) % N]!;
}

/** A new random device id (two alphabet characters). */
export function newReferenceDeviceId(random: () => number = Math.random): string {
  return encode(Math.floor(random() * N * N), 2);
}

/** True when `id` is a valid device id for reference codes. */
export function isReferenceDeviceId(id: string): boolean {
  return id.length === 2 && [...id].every((c) => REFERENCE_CODE_ALPHABET.includes(c));
}

/**
 * Makes a reference code for a problem that happened at `atMs` on device `deviceId`.
 * `taken` (codes already made on this device) is checked so the device never repeats a code.
 */
export function makeReferenceCode(opts: {
  atMs: number;
  deviceId: string;
  random?: () => number;
  taken?: ReadonlySet<string>;
}): string {
  if (!isReferenceDeviceId(opts.deviceId)) throw new Error('makeReferenceCode: invalid device id');
  const random = opts.random ?? Math.random;
  const day = Math.max(0, Math.floor((opts.atMs - EPOCH_MS) / DAY_MS)) % (N * N * N);
  // A random start, then the next free value, so a busy day still finds a free code quickly
  const start = Math.floor(random() * N * N);
  for (let i = 0; i < N * N; i++) {
    const payload = `${encode(day, 3)}${opts.deviceId}${encode((start + i) % (N * N), 2)}`;
    const code = formatReferenceCode(payload + checkChar(payload));
    if (!opts.taken?.has(code)) return code;
  }
  throw new Error('makeReferenceCode: no free code left for this device and day');
}

function formatReferenceCode(body: string): string {
  return `${REFERENCE_CODE_PREFIX}-${body.slice(0, 4)}-${body.slice(4, 8)}`;
}

/**
 * Reads a code as a person might give it (`hlp 7k2q m4xa`, `7K2QM4XA`) and returns it in the
 * canonical form `HLP-7K2Q-M4XA`, or null when it is not a valid code (wrong length, a character
 * outside the alphabet, or a failed check character).
 */
export function normalizeReferenceCode(input: string): string | null {
  let s = input.toUpperCase().replace(/[\s\-_.]/g, '');
  if (s.startsWith(REFERENCE_CODE_PREFIX)) s = s.slice(REFERENCE_CODE_PREFIX.length);
  s = [...s].map((c) => LOOKALIKES[c] ?? c).join('');
  if (s.length !== 8) return null;
  if (![...s].every((c) => REFERENCE_CODE_ALPHABET.includes(c))) return null;
  if (checkChar(s.slice(0, 7)) !== s[7]) return null;
  return formatReferenceCode(s);
}

/** Splits a valid code into its day, device id and random part; null when invalid. */
export function parseReferenceCode(input: string): ReferenceCodeParts | null {
  const code = normalizeReferenceCode(input);
  if (!code) return null;
  const body = code.slice(REFERENCE_CODE_PREFIX.length + 1).replace('-', '');
  const day = decode(body.slice(0, 3));
  return {
    day: new Date(EPOCH_MS + day * DAY_MS).toISOString().slice(0, 10),
    deviceId: body.slice(3, 5),
    random: body.slice(5, 7),
  };
}
