import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSpeaker, createVoice, speakableText, voiceSupported } from '../public/js/voice.js';

class FakeRecognition {
  constructor() {
    this.lang = '';
    this.interimResults = false;
    this.continuous = true;
    this.started = 0;
    this.stopped = 0;
    FakeRecognition.last = this;
  }

  start() {
    this.started += 1;
    this.onstart?.();
  }

  stop() {
    this.stopped += 1;
    this.onend?.();
  }

  abort() {
    this.aborted = true;
  }

  /** Deliver a speech result the way the browser does. */
  emit(results) {
    this.onresult?.({
      resultIndex: 0,
      results: results.map(([text, isFinal]) => Object.assign([{ transcript: text }], { isFinal })),
    });
  }
}

function handlers() {
  return {
    onInterim: vi.fn(),
    onFinal: vi.fn(),
    onStatus: vi.fn(),
    onError: vi.fn(),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete globalThis.window;
});

describe('voice: support detection', () => {
  it('reports no support without a browser API', () => {
    expect(voiceSupported()).toBe(false);
    expect(createVoice(handlers())).toBeNull();
  });

  it('builds a recogniser when the browser provides one', () => {
    globalThis.window = { SpeechRecognition: FakeRecognition };
    expect(voiceSupported()).toBe(true);
    expect(createVoice(handlers())).not.toBeNull();
  });
});

describe('voice: transcript handling', () => {
  it('shows interim words and hands final words to the composer only', () => {
    globalThis.window = { SpeechRecognition: FakeRecognition };
    const spies = handlers();
    const voice = createVoice(spies);
    voice.start();

    expect(FakeRecognition.last.lang).toBe('en-IN');
    expect(spies.onStatus).toHaveBeenCalledWith('listening');

    FakeRecognition.last.emit([['add one jeera', false]]);
    expect(spies.onInterim).toHaveBeenCalledWith('add one jeera');
    expect(spies.onFinal).not.toHaveBeenCalled();

    FakeRecognition.last.emit([['add one jeera rice to my cart', true]]);
    expect(spies.onFinal).toHaveBeenCalledWith('add one jeera rice to my cart');
  });

  it('reports a blocked microphone instead of failing silently', () => {
    globalThis.window = { SpeechRecognition: FakeRecognition };
    const spies = handlers();
    const voice = createVoice(spies);
    voice.start();
    FakeRecognition.last.onerror?.({ error: 'not-allowed' });
    expect(spies.onError).toHaveBeenCalledWith('not-allowed');
    expect(spies.onStatus).toHaveBeenLastCalledWith('idle');
    expect(voice.listening).toBe(false);
  });

  it('stops on request and ignores a stop when idle', () => {
    globalThis.window = { SpeechRecognition: FakeRecognition };
    const voice = createVoice(handlers());
    voice.start();
    expect(voice.listening).toBe(true);
    voice.stop();
    expect(FakeRecognition.last.stopped).toBe(1);
    voice.stop();
    expect(FakeRecognition.last.stopped).toBe(1);
  });
});

describe('voice: spoken replies', () => {
  it('strips markdown and caps the spoken text', () => {
    expect(speakableText('**Subtotal ₹341.**\n- 1 × Jeera Rice')).toBe(
      'Subtotal ₹341. 1 × Jeera Rice',
    );
    expect(speakableText('')).toBe('');
    expect(speakableText(null)).toBe('');
    expect(speakableText('a'.repeat(400)).length).toBeLessThanOrEqual(320);
  });

  it('does not speak when the browser has no synthesiser', () => {
    const speaker = createSpeaker();
    expect(speaker.supported).toBe(false);
    expect(() => speaker.speak('hello')).not.toThrow();
  });
});
