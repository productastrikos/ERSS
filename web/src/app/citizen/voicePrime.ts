/**
 * Unlocks the phone's audio inside the tap that rings 998.
 *
 * Mobile browsers (iOS Safari above all) only let a page make sound after the page has
 * played something during a tap. The AI's first words arrive a second later, after a
 * network round trip, which is no longer "during a tap", so they would be silently
 * dropped. Calling primeVoice() from the 998 button's click handler starts both voices
 * (the phone's own speech, and an <audio> element for ERSS's server voice) with a silent
 * sound there and then, and AiCall reuses the unlocked <audio> element.
 */

// 0.05 s of silence, 8 kHz mono 8-bit PCM.
const SILENT_WAV = 'data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';

let primed: HTMLAudioElement | null = null;

export function primeVoice(): void {
  if (typeof window === 'undefined') return;
  try {
    const el = new Audio(SILENT_WAV);
    el.volume = 0;
    void el.play().then(() => { el.pause(); el.volume = 1; }).catch(() => { el.volume = 1; });
    primed = el;
  } catch { /* no audio element: the phone's speech still gets its chance below */ }
  if ('speechSynthesis' in window) {
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      synth.resume();
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      synth.speak(u);
      synth.getVoices();   // starts loading the voice list, which Chrome fills in later
    } catch { /* fine */ }
  }
}

/** The <audio> element unlocked by the last primeVoice(), once. */
export function takePrimedAudio(): HTMLAudioElement | null {
  const el = primed;
  primed = null;
  return el;
}
