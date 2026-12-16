// Records one spoken answer in any browser. MediaRecorder is used where it works, with the container the browser
// actually supports (Safari records mp4, Chromium and Firefox webm or ogg). Where MediaRecorder is missing or refuses
// the stream, raw audio is read through the Web Audio graph and written as a 16 kHz mono WAV file instead.
// Audio only: the camera track never reaches either path.

export type Capture = {
  /** Finish recording and return the audio. */
  stop(): Promise<Blob>;
  /** Throw the recording away. */
  cancel(): void;
};

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

function supportedMime(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
}

function recorderCapture(stream: MediaStream): Capture {
  const mimeType = supportedMime();
  const recorder = new MediaRecorder(new MediaStream(stream.getAudioTracks()), mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
  recorder.start(500);
  const blob = () => new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
  return {
    stop: () =>
      new Promise((resolve) => {
        if (recorder.state === "inactive") return resolve(blob());
        recorder.onstop = () => resolve(blob());
        recorder.stop();
      }),
    cancel() {
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
    },
  };
}

const WAV_RATE = 16_000;
// The server accepts 4 MB. 16 kHz, 16-bit mono is 32 KB a second, so keep the most recent two minutes.
const MAX_SAMPLES = WAV_RATE * 120;

/** Mono float samples to a 16 kHz, 16-bit PCM WAV file. Exported for tests. */
export function encodeWav(parts: Float32Array[], inputRate: number): Blob {
  let total = 0;
  for (const p of parts) total += p.length;
  const input = new Float32Array(total);
  let at = 0;
  for (const p of parts) {
    input.set(p, at);
    at += p.length;
  }
  const ratio = inputRate / WAV_RATE;
  let n = Math.max(0, Math.floor(input.length / ratio));
  const skip = Math.max(0, n - MAX_SAMPLES);
  n -= skip;
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (offset: number, s: string) => [...s].forEach((c, i) => out.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + n * 2, true);
  text(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); // PCM
  out.setUint16(22, 1, true); // mono
  out.setUint32(24, WAV_RATE, true);
  out.setUint32(28, WAV_RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    // Average the input samples that fall in this output sample: a cheap low-pass before dropping the rate.
    const from = Math.floor((i + skip) * ratio);
    const to = Math.max(from + 1, Math.min(input.length, Math.floor((i + skip + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j] ?? 0;
    const v = Math.max(-1, Math.min(1, sum / (to - from)));
    out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([out.buffer], { type: "audio/wav" });
}

function pcmCapture(ctx: AudioContext, source: MediaStreamAudioSourceNode): Capture {
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0; // some browsers only run a processor that is wired to the output
  const parts: Float32Array[] = [];
  node.onaudioprocess = (e) => {
    parts.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  };
  source.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);
  const teardown = () => {
    node.onaudioprocess = null;
    try {
      source.disconnect(node);
      node.disconnect();
      mute.disconnect();
    } catch {
      /* already disconnected */
    }
  };
  return {
    stop: async () => {
      teardown();
      return encodeWav(parts, ctx.sampleRate);
    },
    cancel: teardown,
  };
}

export function startCapture(stream: MediaStream, ctx: AudioContext, source: MediaStreamAudioSourceNode): Capture {
  try {
    return recorderCapture(stream);
  } catch {
    return pcmCapture(ctx, source);
  }
}
