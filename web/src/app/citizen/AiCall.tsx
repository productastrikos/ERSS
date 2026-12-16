/**
 * A live 998 call from this phone — the ERSS AI call-taker answers.
 *
 * Tapping 998 in the app rings ERSS (server routes/calls.js), not the public network: this is
 * the demonstration line. The handset's place goes with the call, so ERSS can match it to an
 * emergency it already has — at the stand, the fall the camera raised seconds earlier — and
 * the AI tells the caller which ambulance is coming instead of sending a second one.
 *
 * EARS, best first (`ears`):
 *   server  — the phone records the caller and ERSS hears it (Whisper, server
 *             services/callVoice.js). Same on every phone, hears "GITEX", English, Arabic and
 *             Hindi. A built-in voice detector ends the line when the caller pauses; what is
 *             heard so far goes to the dashboard while they are still talking.
 *   browser — the browser's own speech recognition (Chrome, Safari), when the server cannot.
 *   none    — the text box (always there behind the keyboard button).
 * A failure steps down one level for the rest of the call, never to a dead line.
 *
 * VOICE: ERSS's voice (server speech) when the line has one, else the phone's own.
 *
 * Hands-free, like a phone call: listen, send on the pause, speak the reply, listen again. It
 * never records while it is speaking (no echo).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Keyboard, Loader2, MapPin, Mic, MicOff, PhoneOff, Send, User, Volume2, VolumeX } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { t } from '../../lib/i18n';
import type { CallRecord, CallVoice } from '../../lib/types';
import { takePrimedAudio } from './voicePrime';
import './aiCall.scss';

type Lang = 'en' | 'ar' | 'hi';
const SPEECH_LANG: Record<Lang, string> = { en: 'en-US', ar: 'ar-AE', hi: 'hi-IN' };
const LANG_LABEL: Record<Lang, string> = { en: 'English', ar: 'العربية', hi: 'हिन्दी' };

interface Line { id: string; who: 'ai' | 'caller' | 'system'; text: string }

type Phase = 'ringing' | 'listening' | 'thinking' | 'speaking' | 'idle' | 'ended' | 'failed';
type Ears = 'server' | 'browser' | 'none';

// The Web Speech API is still prefixed in Chrome and Safari, and not in the DOM typings.
interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
const RecognitionCtor: (new () => Recognition) | undefined = typeof window !== 'undefined'
  ? ((window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
    ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition)
  : undefined;
const CAN_SPEAK = typeof window !== 'undefined' && 'speechSynthesis' in window;
const CAN_RECORD = typeof window !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== 'undefined';
const AudioCtx: typeof AudioContext | undefined = typeof window !== 'undefined'
  ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
  : undefined;

/** The recording format this browser makes that Whisper reads (Chrome webm, Safari mp4). */
function recordMime(): string {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    try { if (MediaRecorder.isTypeSupported?.(m)) return m; } catch { /* old Safari */ }
  }
  return '';
}

// The voice detector, tuned for a phone held by a caller at a noisy stand.
const VAD_TICK_MS = 80;
const SPEECH_START_MS = 160;     // this long above the threshold = they started speaking
const PAUSE_END_MS = 900;        // this long quiet after speech = their line is done
const MAX_LINE_MS = 15_000;      // one line is sent at this length even without a pause
const IDLE_RESTART_MS = 12_000;  // nothing said: start a fresh recording (keeps uploads small)
const PARTIAL_EVERY_MS = 2500;   // what is heard so far → the dashboard, this often (each one is a Whisper request)

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec) % 60).padStart(2, '0')}`;

export function AiCall({ position, placeName, onClose }: {
  position: { lng: number; lat: number; accuracy: number } | null;
  placeName: string | null;
  onClose: () => void;
}) {
  const [lang, setLang] = useState<Lang>(() => (document.documentElement.lang?.startsWith('ar') ? 'ar' : 'en'));
  const [phase, setPhase] = useState<Phase>(position ? 'ringing' : 'failed');
  const [lines, setLines] = useState<Line[]>([]);
  const [interim, setInterim] = useState('');
  const [typed, setTyped] = useState('');
  const [ears, setEars] = useState<Ears>(RecognitionCtor ? 'browser' : 'none');
  const [showKeys, setShowKeys] = useState(!RecognitionCtor && !CAN_RECORD);
  const [handsFree, setHandsFree] = useState(Boolean(RecognitionCtor || CAN_RECORD));
  const [speaker, setSpeaker] = useState(true);
  const [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState(false);   // the caller, right now (server ears)
  const [error, setError] = useState<string | null>(position ? null : t('aicall.noLocation'));
  const [call, setCall] = useState<CallRecord | null>(null);
  /** Who worded the last reply: the live AI model, or ERSS's own rules (no key, or the model failed). */
  const [engine, setEngine] = useState<'ai' | 'rules' | null>(null);
  /** The browser refused to play the AI's voice until the caller taps. */
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  const callId = useRef<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const phaseRef = useRef<Phase>(position ? 'ringing' : 'failed');
  const earsRef = useRef<Ears>(ears);
  const voiceRef = useRef<CallVoice | null>(null);
  // listen ↔ say call each other across turns: each reaches the other's latest version here.
  const listenRef = useRef<() => void>(() => {});
  const sayRef = useRef<(text: string) => void>(() => {});
  const hearRef = useRef<(audio: Blob) => void>(() => {});
  const sendNowRef = useRef<(() => void) | null>(null);
  const handsFreeRef = useRef(handsFree);
  const speakerRef = useRef(speaker);
  const langRef = useRef(lang);
  const lastPartial = useRef(0);
  const endedRef = useRef(false);
  const listRef = useRef<HTMLOListElement>(null);
  // Server ears: the microphone stays open for the call; a recorder runs per line.
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  /** True while the AI's voice plays: the microphone is released for it (see releaseMic). */
  const voiceBusyRef = useRef(false);
  /** The phone's current utterance, held so Chrome does not garbage-collect it mid-sentence. */
  const utterRef = useRef<SpeechSynthesisUtterance | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const vadRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** One recording at a time: a second listen() while one runs (or is opening) does nothing. */
  const listenOnRef = useRef(false);
  /** Bumped whenever a recording is abandoned: a listen still waiting for the mic gives up. */
  const listenGenRef = useRef(0);
  /** The AI line being spoken; a newer one (a replay) makes the older one's ending a no-op. */
  const speakGenRef = useRef(0);
  /** A line is with ERSS (heard → answered): a second recording is not sent on top of it. */
  const turnBusyRef = useRef(false);
  /** Whisper failures in a row: one is retried, the second hands the call to the phone's ears. */
  const sttFailsRef = useRef(0);
  /** The phone's recogniser failing in a row (venue Wi-Fi): it stops retrying after a few. */
  const recFailsRef = useRef(0);
  useEffect(() => { handsFreeRef.current = handsFree; }, [handsFree]);
  useEffect(() => { speakerRef.current = speaker; }, [speaker]);
  useEffect(() => { langRef.current = lang; }, [lang]);
  useEffect(() => { earsRef.current = ears; }, [ears]);
  const go = (p: Phase) => { phaseRef.current = p; setPhase(p); };
  const switchEars = (e: Ears) => { earsRef.current = e; setEars(e); if (e === 'none') { setShowKeys(true); setHandsFree(false); } };

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }); }, [lines, interim]);

  const add = (who: Line['who'], text: string) => setLines((ls) => [...ls, { id: `${ls.length}:${Date.now()}`, who, text }]);

  // ── Listening: the browser's recogniser ─────────────────────────────────────
  const stopRecognition = useCallback(() => {
    const r = rec.current;
    rec.current = null;
    if (r) { r.onend = null; r.onresult = null; r.onerror = null; try { r.abort(); } catch { /* already stopped */ } }
  }, []);

  const listenBrowser = useCallback(() => {
    if (!RecognitionCtor || endedRef.current || !callId.current) { go('idle'); return; }
    if (rec.current) return;   // already listening
    stopRecognition();
    const r = new RecognitionCtor();
    r.lang = SPEECH_LANG[langRef.current];
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let finalText = '';
    r.onresult = (e) => {
      let partial = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript;
        else partial += res[0].transcript;
      }
      const shown = `${finalText} ${partial}`.trim();
      recFailsRef.current = 0;
      setInterim(shown);
      if (callId.current && shown && Date.now() - lastPartial.current > 400) {
        lastPartial.current = Date.now();
        void api.sos.call.partial(callId.current, shown).catch(() => { /* the final line still goes */ });
      }
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        setError(t('aicall.micDenied'));
        switchEars('none');
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        recFailsRef.current += 1;   // network, audio-capture, language-not-supported…
      }
    };
    r.onend = () => {
      rec.current = null;
      const text = finalText.trim();
      if (text) { sayRef.current(text); return; }
      setInterim('');
      // The recogniser keeps failing (no network for it, no mic): typing, not an endless chime.
      if (recFailsRef.current >= 3) { add('system', t('aicall.notHeard')); switchEars('none'); go('idle'); return; }
      // Silence: keep the line open, as a phone call is.
      const wait = 250 * 2 ** recFailsRef.current;
      if (handsFreeRef.current && phaseRef.current === 'listening' && !endedRef.current) window.setTimeout(() => { if (phaseRef.current === 'listening') listenRef.current(); }, wait);
      else if (phaseRef.current === 'listening') go('idle');
    };
    rec.current = r;
    go('listening');
    try { r.start(); } catch { go('idle'); }
  }, [stopRecognition]);

  // ── Listening: ERSS hears the recording (Whisper) ───────────────────────────
  const stopCapture = useCallback(() => {
    listenOnRef.current = false;
    listenGenRef.current += 1;
    if (vadRef.current != null) { window.clearInterval(vadRef.current); vadRef.current = null; }
    sendNowRef.current = null;
    const r = recorderRef.current;
    recorderRef.current = null;
    if (r) { r.ondataavailable = null; r.onstop = null; try { if (r.state !== 'inactive') r.stop(); } catch { /* fine */ } }
    setLevel(0);
    setSpeaking(false);
  }, []);

  /**
   * Lets go of the microphone while the AI talks. A phone holding an open microphone is "in a
   * call": iOS sends sound to the earpiece and Android to the quiet call volume, so the AI was
   * all but inaudible. The audio context stays (it was unlocked by a tap); the next listen
   * opens a fresh stream into it without asking for permission again.
   */
  const releaseMic = useCallback(() => {
    stopCapture();
    sourceRef.current?.disconnect();
    sourceRef.current = null;
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
  }, [stopCapture]);

  const closeMic = useCallback(() => {
    releaseMic();
    analyserRef.current = null;
    void ctxRef.current?.close().catch(() => {});
    ctxRef.current = null;
  }, [releaseMic]);

  const openMic = useCallback(async () => {
    if (streamRef.current) return streamRef.current;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    if (streamRef.current) { stream.getTracks().forEach((tr) => tr.stop()); return streamRef.current; }   // a second open raced this one
    streamRef.current = stream;
    if (AudioCtx) {
      const ctx = ctxRef.current ?? new AudioCtx();
      let an = analyserRef.current;
      if (!an) { an = ctx.createAnalyser(); an.fftSize = 1024; }
      sourceRef.current?.disconnect();
      sourceRef.current = ctx.createMediaStreamSource(stream);
      sourceRef.current.connect(an);
      ctxRef.current = ctx;
      analyserRef.current = an;
      void ctx.resume().catch(() => { /* resumed on the next tap (onPointerDown) */ });
    }
    return stream;
  }, []);

  const levelNow = () => {
    const an = analyserRef.current;
    if (!an || ctxRef.current?.state !== 'running') return -1;   // -1: cannot measure
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  };

  const listenServer = useCallback(async () => {
    if (endedRef.current || !callId.current) return;
    if (listenOnRef.current) return;   // already listening (or opening the mic to)
    stopCapture();
    listenOnRef.current = true;
    const gen = listenGenRef.current;
    let stream: MediaStream;
    try {
      stream = await openMic();
    } catch {
      listenOnRef.current = false;
      setError(t('aicall.micDenied'));
      switchEars('none');
      go('idle');
      return;
    }
    // Hung up, or the AI started talking, while the mic was opening: let it go again.
    if (endedRef.current) { closeMic(); return; }
    if (gen !== listenGenRef.current || voiceBusyRef.current) { if (voiceBusyRef.current) releaseMic(); return; }
    const mime = recordMime();
    let recorder: MediaRecorder;
    try { recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); } catch { listenOnRef.current = false; switchEars(RecognitionCtor ? 'browser' : 'none'); listenRef.current(); return; }
    const type = (recorder.mimeType || mime || 'audio/webm').split(';')[0];
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorderRef.current = recorder;
    recorder.start(250);
    go('listening');

    const t0 = Date.now();
    let floor = -1;
    let loudMs = 0;
    let speechAt = 0;
    let quietSince = 0;
    let partialAt = 0;
    let partialBusy = false;
    let done = false;
    const finish = (send: boolean) => {
      if (done) return;
      done = true;
      listenOnRef.current = false;
      window.clearInterval(vad);
      if (vadRef.current === vad) vadRef.current = null;
      sendNowRef.current = null;
      setLevel(0);
      setSpeaking(false);
      recorder.onstop = () => {
        if (recorderRef.current === recorder) recorderRef.current = null;
        if (send) hearRef.current(new Blob(chunks, { type }));
        else if (!endedRef.current && phaseRef.current === 'listening') listenRef.current();
      };
      try { recorder.stop(); } catch { recorder.onstop?.(new Event('stop')); }
    };
    sendNowRef.current = () => finish(chunks.length > 0);

    let partialsOff = false;
    const vad = window.setInterval(() => {
      // A recording abandoned elsewhere (the AI started talking): this timer is stale.
      if (vadRef.current !== vad) { window.clearInterval(vad); return; }
      const at = Date.now();
      const lvl = levelNow();
      if (lvl < 0) {
        // No level to read (iOS before the first tap): send every few seconds of audio as a
        // line; Whisper says "nothing heard" for silence and the line simply listens again.
        if (at - t0 > 6000) finish(true);
        return;
      }
      if (floor < 0) floor = lvl;
      const threshold = Math.max(0.02, floor * 2.4);
      setLevel(Math.min(1, lvl / Math.max(threshold * 3, 0.1)));
      if (lvl > threshold) {
        loudMs += VAD_TICK_MS;
        quietSince = 0;
        if (!speechAt && loudMs >= SPEECH_START_MS) { speechAt = at; setSpeaking(true); }
      } else {
        loudMs = Math.max(0, loudMs - VAD_TICK_MS / 2);
        if (!speechAt) floor = floor * 0.92 + lvl * 0.08;   // learn the room while it is quiet
        if (speechAt && !quietSince) quietSince = at;
      }
      if (speechAt && quietSince && at - quietSince > PAUSE_END_MS) { finish(true); return; }
      if (speechAt && at - speechAt > MAX_LINE_MS) { finish(true); return; }
      if (!speechAt && at - t0 > IDLE_RESTART_MS) { finish(false); return; }
      // What is heard so far → this screen and the dashboard, while they are still talking.
      const id = callId.current;
      if (id && speechAt && !partialBusy && at - partialAt > PARTIAL_EVERY_MS && chunks.length > 2 && !partialsOff) {
        partialBusy = true;
        partialAt = at;
        api.sos.call.listen(id, new Blob(chunks, { type }), true)
          .then((r) => { if (!done && r.heard) setInterim(r.heard); })
          // Rate-limited or slow: no more partials on this line; the whole line still goes.
          .catch(() => { partialsOff = true; })
          .finally(() => { partialBusy = false; });
      }
    }, VAD_TICK_MS);
    vadRef.current = vad;
  }, [openMic, stopCapture, closeMic, releaseMic]);

  const listen = useCallback(() => {
    if (earsRef.current === 'server') void listenServer();
    else if (earsRef.current === 'browser') listenBrowser();
    else go('idle');
  }, [listenBrowser, listenServer]);
  useEffect(() => { listenRef.current = listen; }, [listen]);

  const stopListening = useCallback(() => { stopRecognition(); stopCapture(); }, [stopRecognition, stopCapture]);

  // ── Speaking ─────────────────────────────────────────────────────────────────
  const speakOnPhone = useCallback((text: string, finish: () => void) => {
    if (!CAN_SPEAK) { finish(); return; }
    const synth = window.speechSynthesis;
    const u = new SpeechSynthesisUtterance(text);
    const want = SPEECH_LANG[langRef.current];
    u.lang = want;
    const voices = synth.getVoices();
    const voice = voices.find((v) => v.lang === want) ?? voices.find((v) => v.lang.replace('_', '-').startsWith(want.slice(0, 2)));
    if (voice) u.voice = voice;
    u.rate = 1.02;
    u.volume = 1;
    u.onend = finish;
    u.onerror = (e) => {
      // Blocked until the caller taps: say so, and the speaker on the message replays it.
      if (e.error === 'not-allowed') setSoundBlocked(true);
      finish();
    };
    utterRef.current = u;
    // Chrome drops an utterance spoken in the same tick as cancel(), and a paused queue
    // (Chrome pauses after ~15 s or in the background) swallows it: clear, resume, then speak.
    const busy = synth.speaking || synth.pending;
    if (busy) synth.cancel();
    synth.resume();
    if (busy) window.setTimeout(() => synth.speak(u), 120); else synth.speak(u);
    // Some mobile browsers never fire onend: never leave the line deaf.
    window.setTimeout(finish, Math.min(30_000, 2500 + text.length * 80));
  }, []);

  const speak = useCallback(async (text: string, then?: () => void) => {
    let done = false;
    const gen = ++speakGenRef.current;
    // A line cut off by a newer one (a replay) ends quietly: only the newest moves the call on.
    const finish = () => { if (done) return; done = true; if (gen !== speakGenRef.current) return; voiceBusyRef.current = false; then?.(); };
    if (!speakerRef.current || !text || endedRef.current) { finish(); return; }
    voiceBusyRef.current = true;
    releaseMic();   // the phone plays at full volume through its speaker, and the mic does not hear the AI
    go('speaking');
    const id = callId.current;
    if (voiceRef.current?.tts && id) {
      try {
        const audio = await api.sos.call.speech(id, text);
        if (!audio) {
          // No server voice for this language (Hindi): the phone says this line. For English
          // it means the server has no voice at all: the phone speaks from now on.
          if (langRef.current === 'en') voiceRef.current = { ...voiceRef.current, tts: false };
        } else if (audioRef.current) {
          const el = audioRef.current;
          const url = URL.createObjectURL(audio);
          const release = () => { URL.revokeObjectURL(url); finish(); };
          el.onended = release;
          el.onerror = () => { URL.revokeObjectURL(url); if (!done) speakOnPhone(text, finish); };
          el.src = url;
          if (endedRef.current || gen !== speakGenRef.current) { release(); return; }
          await el.play();
          window.setTimeout(release, Math.min(40_000, 3000 + text.length * 90));
          return;
        }
      } catch { /* the phone's voice says it instead */ }
    }
    if (!done) speakOnPhone(text, finish);
  }, [speakOnPhone, releaseMic]);

  const afterReply = useCallback(() => {
    if (endedRef.current || voiceBusyRef.current) return;
    if (handsFreeRef.current && earsRef.current !== 'none') listen(); else go('idle');
  }, [listen]);

  /** The AI's answer: shown, spoken, then the line listens again (or closes). */
  const answer = useCallback((reply: string | null | undefined, ended: boolean | undefined) => {
    if (reply) add('ai', reply);
    void speak(reply ?? '', () => {
      if (ended) { endedRef.current = true; closeMic(); go('ended'); }
      else afterReply();
    });
  }, [afterReply, closeMic, speak]);

  const lineFailed = useCallback((e: unknown) => {
    const status = (e as ApiError).status;
    if (status === 404 || status === 409) { add('system', t('aicall.lineClosed')); endedRef.current = true; closeMic(); go('ended'); return; }
    add('system', t('aicall.notHeard'));
    afterReply();
  }, [afterReply, closeMic]);

  // ── A turn: typed, or from the browser's recogniser ────────────────────────
  const say = useCallback(async (text: string) => {
    const id = callId.current;
    if (!id || endedRef.current) return;
    stopListening();
    setInterim('');
    add('caller', text);
    go('thinking');
    try {
      const out = await api.sos.call.turn(id, text);
      if (endedRef.current) return;   // hung up while ERSS was answering
      setCall(out.call);
      if (out.engine) setEngine(out.engine === 'grok' ? 'ai' : 'rules');
      answer(out.reply, out.ended);
    } catch (e) {
      if (!endedRef.current) lineFailed(e);
    }
  }, [answer, lineFailed, stopListening]);
  useEffect(() => { sayRef.current = (text) => { void say(text); }; }, [say]);

  // ── A turn: the recording, heard by ERSS ────────────────────────────────────
  const hear = useCallback(async (audio: Blob) => {
    const id = callId.current;
    if (!id || endedRef.current || turnBusyRef.current) return;
    turnBusyRef.current = true;
    go('thinking');
    setInterim((s) => s || t('aicall.hearing'));
    try {
      const out = await api.sos.call.listen(id, audio);
      if (endedRef.current) return;   // hung up while ERSS was answering
      sttFailsRef.current = 0;
      if (out.lang && out.lang !== langRef.current) { langRef.current = out.lang; setLang(out.lang); }
      setInterim('');
      if (!out.heard) { afterReply(); return; }   // only noise: keep listening
      add('caller', out.heard);
      if (out.call) setCall(out.call);
      if (out.engine) setEngine(out.engine === 'grok' ? 'ai' : 'rules');
      answer(out.reply, out.ended);
    } catch (e) {
      if (endedRef.current) return;
      setInterim('');
      if ((e as ApiError).status === 503) {
        // ERSS could not hear that line: asked again once; twice in a row, this phone's own
        // recogniser takes over for the call.
        sttFailsRef.current += 1;
        add('system', t('aicall.notHeard'));
        if (sttFailsRef.current >= 2) switchEars(RecognitionCtor ? 'browser' : 'none');
        stopCapture();
        afterReply();
        return;
      }
      lineFailed(e);
    } finally {
      turnBusyRef.current = false;
    }
  }, [afterReply, answer, lineFailed, stopCapture]);
  useEffect(() => { hearRef.current = (audio) => { void hear(audio); }; }, [hear]);

  // ── Ring ─────────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    // The 998 tap unlocked an <audio> element (voicePrime.ts); a plain one otherwise.
    audioRef.current = takePrimedAudio() ?? new Audio();
    if (!position) return undefined;   // the screen opened already saying so
    // Ask for the microphone while the ring is going, so the line can listen as the AI stops.
    // If the AI is already talking by the time it is granted, let go of it again.
    if (CAN_RECORD) void openMic().then(() => { if (endedRef.current) closeMic(); else if (voiceBusyRef.current) releaseMic(); }).catch(() => { /* asked again, or typed, when it listens */ });
    api.sos.call.start({ lng: position.lng, lat: position.lat, accuracy: position.accuracy, placeName: placeName ?? undefined, lang: langRef.current })
      .then((out) => {
        if (cancelled) return;
        callId.current = out.call.id;
        // Hung up while it was ringing: the call ERSS just opened is closed too, not left
        // live on the dashboard until the idle sweep.
        if (endedRef.current) { void api.sos.call.end(out.call.id).then(setCall).catch(() => {}); return; }
        voiceRef.current = out.voice ?? null;
        if (out.voice?.stt && CAN_RECORD) { switchEars('server'); setHandsFree(true); }
        setCall(out.call);
        setEngine(out.call.agent?.ready ? 'ai' : 'rules');
        answer(out.greeting ?? t('aicall.greetingFallback'), false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError((e as ApiError).message ?? t('aicall.failed'));
        go('failed');
      });
    return () => { cancelled = true; };
  // Ring once, when the screen opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Never leave a microphone or a voice running behind a closed screen.
  useEffect(() => () => {
    stopRecognition();
    closeMic();
    audioRef.current?.pause();
    if (CAN_SPEAK) window.speechSynthesis.cancel();
  }, [stopRecognition, closeMic]);

  const silence = () => {
    speakGenRef.current += 1;   // the cut-off line's ending must not start another listen
    voiceBusyRef.current = false;
    audioRef.current?.pause();
    if (CAN_SPEAK) window.speechSynthesis.cancel();
  };

  const hangUp = useCallback(async () => {
    endedRef.current = true;
    stopRecognition();
    closeMic();
    audioRef.current?.pause();
    if (CAN_SPEAK) window.speechSynthesis.cancel();
    go('ended');
    if (callId.current) {
      try { setCall(await api.sos.call.end(callId.current)); } catch { /* the server closes an idle line itself */ }
    }
  }, [stopRecognition, closeMic]);

  const sendTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const text = typed.trim();
    if (!text) return;
    setTyped('');
    void say(text);
  };

  // A tap anywhere wakes audio the browser held back (iOS): the level meter and ERSS's voice.
  const wake = () => {
    if (ctxRef.current && ctxRef.current.state !== 'running') void ctxRef.current.resume().catch(() => {});
  };

  /** Says one of the AI's lines again: inside a tap, so it plays even where sound was blocked. */
  const replay = (text: string) => {
    if (endedRef.current) return;
    stopListening();
    silence();
    setSoundBlocked(false);
    if (!speaker) { setSpeaker(true); speakerRef.current = true; }
    void speak(text, afterReply);
  };

  const micButton = () => {
    if (phase === 'listening' && earsRef.current === 'server' && speaking) { sendNowRef.current?.(); return; }
    if (phase === 'listening') { setHandsFree(false); handsFreeRef.current = false; stopListening(); go('idle'); return; }
    setHandsFree(true);
    handsFreeRef.current = true;
    silence();
    listen();
  };

  const ended = phase === 'ended' || phase === 'failed';
  const sec = ((ended && call?.endedAt ? Date.parse(call.endedAt) : now) - startedAt) / 1000;
  const status = {
    ringing: t('aicall.ringing'), listening: speaking ? t('aicall.hearing') : t('aicall.listening'), thinking: t('aicall.thinking'),
    speaking: t('aicall.speaking'), idle: ears === 'none' ? t('aicall.typePlaceholder') : t('aicall.idle'), ended: t('aicall.ended'), failed: t('aicall.failed'),
  }[phase];
  const canListen = ears !== 'none';

  return (
    <div className="aicall" role="dialog" aria-modal="true" aria-label={t('aicall.title')} dir={lang === 'ar' ? 'rtl' : undefined} onPointerDown={wake}>
      <header className="aicall__head">
        <div className="aicall__no">998</div>
        <div className="aicall__who">
          <strong>{t('aicall.title')}</strong>
          <span>{t('aicall.subtitle')} · {mmss(Math.max(0, sec))}</span>
        </div>
        <div className="aicall__langs" role="group" aria-label={t('aicall.language')}>
          {(Object.keys(LANG_LABEL) as Lang[]).map((l) => (
            <button key={l} type="button" aria-pressed={lang === l} disabled={ended} onClick={() => setLang(l)}>{LANG_LABEL[l]}</button>
          ))}
        </div>
      </header>

      <div className="aicall__where">
        <MapPin aria-hidden />
        <span>{placeName ?? t('aicall.yourLocation')}</span>
        {call?.mode === 'linked' && call.incidentRef && <em className="is-linked">{t('aicall.linked', { ref: call.incidentRef })}</em>}
        {call?.mode === 'new' && call.incidentRef && <em>{t('aicall.opened', { ref: call.incidentRef })}</em>}
      </div>

      <div className={`aicall__orb is-${phase}${speaking ? ' is-hearing' : ''}`} aria-live="polite"
           style={{ '--lvl': level.toFixed(2) } as React.CSSProperties}>
        <span className="aicall__ring" />
        {phase === 'thinking' || phase === 'ringing' ? <Loader2 className="u-spin" aria-hidden /> : phase === 'listening' ? <Mic aria-hidden /> : <Bot aria-hidden />}
        <b>{status}</b>
      </div>

      <ol className="aicall__lines" ref={listRef}>
        {lines.map((l) => (
          <li key={l.id} className={`aicall__line is-${l.who}`}>
            {l.who === 'ai' ? <Bot aria-hidden /> : l.who === 'caller' ? <User aria-hidden /> : null}
            <span>{l.text}</span>
            {l.who === 'ai' && !ended && (
              <button type="button" className="aicall__replay" onClick={() => replay(l.text)} aria-label={t('aicall.replay')} title={t('aicall.replay')}>
                <Volume2 aria-hidden />
              </button>
            )}
          </li>
        ))}
        {interim && <li className="aicall__line is-caller is-interim"><User aria-hidden /><span>{interim}</span></li>}
      </ol>

      {error && <div className="aicall__error" role="alert">{error}</div>}

      {!ended && showKeys && (
        <form className="aicall__type" onSubmit={sendTyped}>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('aicall.typePlaceholder')}
                 aria-label={t('aicall.typePlaceholder')} enterKeyHint="send" />
          <button type="submit" aria-label={t('aicall.send')} disabled={!typed.trim() || phase === 'thinking'}><Send aria-hidden /></button>
        </form>
      )}

      <footer className="aicall__controls">
        {!ended ? (
          <>
            <button type="button" className="aicall__btn" aria-pressed={!speaker} onClick={() => { setSpeaker((s) => !s); const cut = phaseRef.current === 'speaking'; silence(); if (cut) afterReply(); }}
                    aria-label={t(speaker ? 'aicall.mute' : 'aicall.unmute')}>
              {speaker ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
            </button>
            {canListen && (
              <button type="button" className={`aicall__btn is-mic${phase === 'listening' ? ' is-on' : ''}${speaking ? ' is-send' : ''}`}
                      aria-label={t(phase === 'listening' && speaking && ears === 'server' ? 'aicall.sendNow' : phase === 'listening' ? 'aicall.stopMic' : 'aicall.talk')}
                      title={phase === 'listening' && speaking && ears === 'server' ? t('aicall.sendNow') : undefined}
                      onClick={micButton}>
                {phase === 'listening' && speaking && ears === 'server' ? <Send aria-hidden /> : phase === 'listening' ? <Mic aria-hidden /> : <MicOff aria-hidden />}
              </button>
            )}
            <button type="button" className="aicall__btn" aria-pressed={showKeys} aria-label={t('aicall.keyboard')} onClick={() => setShowKeys((s) => !s)}>
              <Keyboard aria-hidden />
            </button>
            <button type="button" className="aicall__btn is-end" aria-label={t('aicall.hangUp')} onClick={() => void hangUp()}>
              <PhoneOff aria-hidden />
            </button>
          </>
        ) : (
          <div className="aicall__done">
            {call?.handling?.length ? (
              <ul>{call.handling.slice(0, 4).map((h) => <li key={h.text}>{h.text}</li>)}</ul>
            ) : null}
            <button type="button" className="aicall__close" onClick={onClose}>{t('common.close')}</button>
          </div>
        )}
      </footer>
      {soundBlocked && !ended && <p className="aicall__blocked" role="status">{t('aicall.tapToHear')}</p>}
      {engine && (
        <p className="aicall__engine" data-engine={engine} role="status">
          <span aria-hidden />
          {engine === 'ai'
            ? t('aicall.engineAi', { provider: call?.agent?.provider ?? 'AI', model: call?.agent?.model ?? '' })
            : t('aicall.engineRules')}
        </p>
      )}
      <p className="aicall__note">{t('aicall.demoNote')}{ears === 'server' && !ended ? ` · ${t('aicall.voiceNote')}` : ''}</p>
    </div>
  );
}
