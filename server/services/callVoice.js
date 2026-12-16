/**
 * The live 998 call's ears and voice, on the server (Groq): Whisper turns the caller's audio
 * into text, Orpheus reads the AI's reply aloud.
 *
 * Why not the phone's own speech? The browser's speech recognition differs on every phone
 * (Chrome on Android is good, Safari on iOS drops words, Firefox has none) and mishears
 * names ("GITEX" → "Guide Text"). Whisper hears the same on every phone, in English, Arabic
 * and Hindi, in about half a second, and is told the words this line expects. The phone's
 * speech stays as the fallback, so a provider outage never makes the call deaf or mute.
 *
 * Both are optional and fail soft: no key, xAI instead of Groq, a voice model whose terms
 * nobody has accepted yet → `transcribe` throws a typed error the route turns into "use the
 * phone's own recognition", `synthesize` returns null and the phone speaks the reply itself.
 */

import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { provider } from './callAgent.js';

/** Words this line hears that a general model would not expect: steers Whisper's spelling. */
const VOCABULARY = 'GITEX, GITEX Global, Dubai Exhibition Centre, DEC, Expo City, Dubai Ambulance, ERSS, Medic 50, Medic 51, Medic 52, 998, ambulance, he fell down, she fell, not breathing, unconscious, bleeding';

/** Whisper's known inventions on silence or noise: never a caller's words. */
const PHANTOMS = /^(thank you\.?|thanks for watching!?|you|bye\.?|\.+|subtitles by.*|please subscribe.*|شكرا\.?|ترجمة.*)$/i;

const LANG = { en: 'en', ar: 'ar', hi: 'hi' };

export class VoiceError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

const voiceProvider = () => {
  const p = provider();
  return p.ready && p.voice ? p : null;
};

/** What the line can do right now — the phone picks its ears and voice from this. */
export function voiceStatus() {
  const p = voiceProvider();
  return {
    stt: Boolean(p),
    sttModel: p ? env.grok.sttModel : null,
    tts: Boolean(p) && Date.now() > ttsOffUntil,
    ttsNote: ttsNote,
  };
}

/** The extension Whisper needs to read the container right. */
const extOf = (mime) => (/webm/.test(mime) ? 'webm' : /ogg/.test(mime) ? 'ogg' : /mp4|m4a|aac/.test(mime) ? 'mp4' : /wav/.test(mime) ? 'wav' : /mpeg|mp3/.test(mime) ? 'mp3' : 'webm');

/**
 * The caller's audio → their words.
 * @returns {Promise<{ text: string, language: string|null, ms: number }>}  text '' = nothing said
 */
export async function transcribe(audio, mime, lang = 'en') {
  const p = voiceProvider();
  if (!p) throw new VoiceError('unavailable', 'Server speech recognition is not configured');
  if (!audio?.length || audio.length < 1200) return { text: '', language: null, ms: 0 };
  const t0 = Date.now();
  const fd = new FormData();
  fd.append('file', new Blob([audio], { type: mime || 'audio/webm' }), `caller.${extOf(mime)}`);
  fd.append('model', env.grok.sttModel);
  fd.append('response_format', 'verbose_json');
  fd.append('temperature', '0');
  fd.append('prompt', VOCABULARY);
  // Arabic and Hindi, once picked on the phone, are told, so a short line is not guessed as
  // another language. English is NOT forced: a visitor who just starts speaking Arabic is
  // heard as Arabic, and the phone switches to it (the `language` this returns).
  if (lang !== 'en' && LANG[lang]) fd.append('language', LANG[lang]);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(`${p.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${p.key}` }, body: fd, signal: ctl.signal });
    const raw = await res.text();
    if (!res.ok) throw new VoiceError(res.status === 401 || res.status === 403 ? 'auth' : 'provider', `${res.status} ${raw.slice(0, 200)}`);
    const j = JSON.parse(raw);
    // Segments Whisper itself thinks were not speech are dropped (coughs, crowd noise).
    const segs = Array.isArray(j.segments) ? j.segments.filter((s) => !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.8)) : null;
    let text = String(segs ? segs.map((s) => s.text).join(' ') : j.text ?? '').replace(/\s+/g, ' ').trim();
    if (PHANTOMS.test(text)) text = '';
    const heardAs = String(j.language ?? '').toLowerCase();
    const language = /^(ar|arabic)$/.test(heardAs) ? 'ar' : /^(hi|hindi)$/.test(heardAs) ? 'hi' : /^(en|english)$/.test(heardAs) ? 'en' : null;
    return { text, language, ms: Date.now() - t0 };
  } catch (err) {
    if (err instanceof VoiceError) throw err;
    throw new VoiceError(err.name === 'AbortError' ? 'timeout' : 'network', err.message);
  } finally {
    clearTimeout(timer);
  }
}

// ── Voice ─────────────────────────────────────────────────────────────────────

/** A voice model that refused (terms not accepted, a voice name it lacks) is not asked again
 *  for a while: the phone speaks instead, with no wait on every reply. */
let ttsOffUntil = 0;
let ttsNote = null;

const TTS = {
  en: () => ({ model: 'canopylabs/orpheus-v1-english', voice: env.grok.ttsVoiceEn }),
  ar: () => ({ model: 'canopylabs/orpheus-arabic-saudi', voice: env.grok.ttsVoiceAr }),
};

/**
 * The AI's reply → speech (WAV), or null when the phone should speak it itself.
 * @returns {Promise<{ audio: Buffer, mime: string } | null>}
 */
export async function synthesize(text, lang = 'en') {
  const p = voiceProvider();
  const pick = TTS[lang]?.();
  if (!p || !pick || !text || Date.now() < ttsOffUntil) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const res = await fetch(`${p.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
      body: JSON.stringify({ model: pick.model, voice: pick.voice, input: String(text).slice(0, 600), response_format: 'wav' }),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const raw = (await res.text()).slice(0, 300);
      const terms = /terms/i.test(raw);
      // Terms or a wrong voice will not fix themselves in a minute: rest 10 min. Anything
      // else (a blip) rests 1 min.
      ttsOffUntil = Date.now() + (terms || res.status === 400 ? 10 : 1) * 60_000;
      ttsNote = terms ? `Accept the ${pick.model} terms in the Groq console to switch the natural voice on` : `${res.status}: ${raw.slice(0, 140)}`;
      logger.warn({ model: pick.model, voice: pick.voice, status: res.status, err: raw }, '[call-voice] voice unavailable — the phone speaks the replies');
      return null;
    }
    ttsNote = null;
    return { audio: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') || 'audio/wav' };
  } catch (err) {
    ttsOffUntil = Date.now() + 60_000;
    ttsNote = `${err.name === 'AbortError' ? 'timeout' : 'network'}: ${err.message}`;
    return null;
  } finally {
    clearTimeout(timer);
  }
}
