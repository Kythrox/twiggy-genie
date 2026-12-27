/**
 * Voice input and optional speech output.
 *
 * Speech recognition runs in the browser (Web Speech API). A transcript is never sent on its own:
 * it lands in the composer so the user can read and edit it before pressing send. Voice therefore
 * cannot bypass the text path or the order confirmation.
 */

/** Read lazily so a test or a browser without the API never throws at import time. */
function recognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function voiceSupported() {
  return Boolean(recognitionCtor());
}

/**
 * Push-to-talk recogniser.
 * @param {{
 *   onInterim: (text: string) => void,
 *   onFinal: (text: string) => void,
 *   onStatus: (status: 'idle' | 'listening') => void,
 *   onError: (code: string) => void,
 * }} handlers
 */
export function createVoice(handlers) {
  const Ctor = recognitionCtor();
  if (!Ctor) return null;
  const recognition = new Ctor();
  recognition.lang = 'en-IN';
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  let listening = false;

  recognition.onstart = () => {
    listening = true;
    handlers.onStatus('listening');
  };

  recognition.onresult = (event) => {
    let interim = '';
    let final = '';
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      const text = result[0]?.transcript ?? '';
      if (result.isFinal) final += text;
      else interim += text;
    }
    if (interim) handlers.onInterim(interim.trim());
    if (final.trim()) handlers.onFinal(final.trim());
  };

  recognition.onerror = (event) => {
    listening = false;
    handlers.onError(event.error || 'unknown');
    handlers.onStatus('idle');
  };

  recognition.onend = () => {
    listening = false;
    handlers.onStatus('idle');
  };

  return {
    get listening() {
      return listening;
    },
    start() {
      if (listening) return;
      try {
        recognition.start();
      } catch {
        // Starting twice in the same tick throws; the first session is already running.
      }
    },
    stop() {
      if (!listening) return;
      try {
        recognition.stop();
      } catch {
        /* the session already ended */
      }
    },
    abort() {
      listening = false;
      try {
        recognition.abort();
      } catch {
        /* the session already ended */
      }
    },
  };
}

/**
 * Speech output. Off by default; the caller decides when to use it. Text passed here is the same
 * reply text the user sees, and the app never puts a confirmation id in that text.
 */
export function createSpeaker() {
  const synth = typeof window === 'undefined' ? undefined : window.speechSynthesis;
  const voiceFor = () => {
    const voices = synth?.getVoices?.() ?? [];
    return voices.find((voice) => voice.lang === 'en-IN') ?? null;
  };
  return {
    supported: Boolean(synth),
    speak(text) {
      if (!synth) return;
      const sentence = speakableText(text);
      if (!sentence) return;
      synth.cancel();
      const utterance = new window.SpeechSynthesisUtterance(sentence);
      utterance.lang = 'en-IN';
      utterance.rate = 1;
      const voice = voiceFor();
      if (voice) utterance.voice = voice;
      synth.speak(utterance);
    },
    cancel() {
      synth?.cancel?.();
    },
  };
}

/** Reply text with markdown and list furniture removed, short enough for a spoken reply. */
export function speakableText(text) {
  if (typeof text !== 'string') return '';
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`>#]/g, '')
    .replace(/^\s*[-•]\s*/gm, '')
    .replace(/^\s*\d+\.\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length <= 320 ? plain : `${plain.slice(0, 318).trimEnd()}…`;
}
