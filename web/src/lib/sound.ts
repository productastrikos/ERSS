/**
 * Sound — the P1 tone, the offer beep, and spoken alerts. Web Audio and speech synthesis,
 * so there is no asset to ship. Audio is a nicety: every call here fails silently, and
 * nothing a person must see is ever carried by sound alone.
 *
 * Two things made alerts go silent on a video wall, and both are handled here:
 *
 *   autoplay   a browser starts audio SUSPENDED until the page has been clicked or typed in.
 *              A new AudioContext per tone (the old way) was born suspended every time after
 *              a reload — the language switch reloads the page — and never played. One shared
 *              context is resumed on the first click/key/touch, and speech is primed then too.
 *   overlap    speak() used to cancel whatever was being said, so two alerts a second apart
 *              (a camera detection, then its P1) left only the second, half-heard. Speech is a
 *              QUEUE now: each alert is said in full, in order, critical ones first; when more
 *              than a few are waiting, the oldest routine ones are dropped and the room is told
 *              how many more are in the bell, rather than being read a backlog.
 */

type ToneKind = 'critical' | 'warning' | 'offer';

const PATTERN: Record<ToneKind, number[]> = {
  critical: [988, 740, 988, 740],
  warning: [660, 520],
  offer: [880, 660],
};

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    if (!ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      ctx = new Ctx();
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

/** True once the page has had the click/key it needs before a browser lets it make a sound. */
export const soundUnlocked = (): boolean => ctx?.state === 'running';

// The first gesture anywhere unlocks audio and primes speech (a silent utterance), so the first
// real alert is heard even if it arrives long after the click.
if (typeof window !== 'undefined') {
  const unlock = () => {
    const c = audio();
    try {
      const synth = window.speechSynthesis;
      if (synth && !synth.speaking) {
        const u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        synth.speak(u);
      }
    } catch { /* speech is optional */ }
    if (c?.state === 'running') {
      for (const ev of ['pointerdown', 'keydown', 'touchstart'] as const) window.removeEventListener(ev, unlock, true);
    }
  };
  for (const ev of ['pointerdown', 'keydown', 'touchstart'] as const) window.addEventListener(ev, unlock, true);
}

/** Plays the tone; resolves when it has finished (so speech can follow it, not talk over it). */
export function tone(kind: ToneKind = 'offer'): Promise<void> {
  const c = audio();
  const ms = PATTERN[kind].length * 200;
  if (!c) return Promise.resolve();
  try {
    const gain = c.createGain();
    gain.gain.value = kind === 'warning' ? 0.1 : 0.16;
    gain.connect(c.destination);
    const t0 = c.currentTime + 0.02;
    PATTERN[kind].forEach((freq, i) => {
      const osc = c.createOscillator();
      osc.frequency.value = freq;
      osc.connect(gain);
      osc.start(t0 + i * 0.2);
      osc.stop(t0 + i * 0.2 + 0.17);
    });
    setTimeout(() => gain.disconnect(), ms + 300);
  } catch { /* no audio device */ }
  return new Promise((r) => setTimeout(r, ms + 150));
}

// ── Spoken alerts: a queue ────────────────────────────────────────────────────

interface Line { text: string; critical: boolean; tone: ToneKind | null }

/** At most this many waiting behind the one being said; older routine lines go first. */
const QUEUE_MAX = 3;
const queue: Line[] = [];
let busy = false;
let dropped = 0;

function pickVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = synth.getVoices();
  return voices.find((v) => v.lang === 'en-GB') ?? voices.find((v) => v.lang?.startsWith('en')) ?? null;
}

function sayNow(text: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const synth = window.speechSynthesis;
      if (!synth) { resolve(); return; }
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.02;
      u.lang = 'en-GB';
      const v = pickVoice(synth);
      if (v) u.voice = v;
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      u.onend = finish;
      u.onerror = finish;
      // Some engines never fire onend (or stall in a background tab): move on regardless.
      setTimeout(finish, Math.min(20_000, 2500 + text.length * 90));
      synth.resume();
      synth.speak(u);
    } catch { resolve(); }
  });
}

async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const line = queue.shift()!;
      if (line.tone) await tone(line.tone);
      await sayNow(line.text);
      if (!queue.length && dropped > 0) {
        const n = dropped;
        dropped = 0;
        await sayNow(n === 1 ? 'One more alert is in the alert list.' : `${n} more alerts are in the alert list.`);
      }
    }
  } finally {
    busy = false;
  }
}

/**
 * Say an alert — after its tone, after whatever is being said now. Critical lines go ahead of
 * routine ones still waiting; a full queue drops its oldest routine line (counted, and the
 * count is said at the end) before it ever drops a critical one.
 */
export function announce(text: string, { critical = false, withTone = null as ToneKind | null } = {}): void {
  if (!text) return;
  // The same sentence already waiting (an alert re-sent on reconnect) is said once.
  if (queue.some((l) => l.text === text)) return;
  const line: Line = { text, critical, tone: withTone };
  if (critical) {
    const firstRoutine = queue.findIndex((l) => !l.critical);
    if (firstRoutine < 0) queue.push(line); else queue.splice(firstRoutine, 0, line);
  } else {
    queue.push(line);
  }
  while (queue.length > QUEUE_MAX) {
    const oldestRoutine = queue.findIndex((l) => !l.critical);
    queue.splice(oldestRoutine >= 0 ? oldestRoutine : 0, 1);
    dropped++;
  }
  void drain();
}

/** Say something once, now-ish (kept for callers outside the alert stream). */
export function speak(text: string): void {
  announce(text);
}

/** Stop talking and forget what was waiting (the sound switch turned off). */
export function silence(): void {
  queue.length = 0;
  dropped = 0;
  try { window.speechSynthesis?.cancel(); } catch { /* optional */ }
}
