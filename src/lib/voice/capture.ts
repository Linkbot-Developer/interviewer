// Records one spoken answer, audio only: MediaRecorder where the browser supports it, otherwise a 16 kHz mono WAV built from Web Audio samples.
import { toInt16 } from "./audio";

export type Capture = {
  stop(): Promise<Blob>;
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
const MAX_SAMPLES = WAV_RATE * 120;

/** Reads samples from consecutive chunks as one sequence, for indexes that never decrease. Past the end it reads 0. */
function sequentialReader(parts: Float32Array[]): (index: number) => number {
  let part = 0;
  let start = 0;
  return (index) => {
    while (part < parts.length && index >= start + parts[part]!.length) start += parts[part++]!.length;
    return parts[part]?.[index - start] ?? 0;
  };
}

/** Mono float samples to a 16 kHz, 16-bit PCM WAV file holding at most the last two minutes. */
export function encodeWav(parts: Float32Array[], inputRate: number): Blob {
  let total = 0;
  for (const p of parts) total += p.length;
  const read = sequentialReader(parts);
  const ratio = inputRate / WAV_RATE;
  let n = Math.max(0, Math.floor(total / ratio));
  const skip = Math.max(0, n - MAX_SAMPLES);
  n -= skip;
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (offset: number, s: string) => [...s].forEach((c, i) => out.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + n * 2, true);
  text(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, WAV_RATE, true);
  out.setUint32(28, WAV_RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i + skip) * ratio);
    const to = Math.max(from + 1, Math.min(total, Math.floor((i + skip + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += read(j);
    out.setInt16(44 + i * 2, toInt16(sum / (to - from)), true);
  }
  return new Blob([out.buffer], { type: "audio/wav" });
}

function pcmCapture(ctx: AudioContext, source: MediaStreamAudioSourceNode): Capture {
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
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
    } catch {}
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
