/** Clamps a float sample to [-1, 1] and scales it to a signed 16-bit PCM value. */
export function toInt16(sample: number): number {
  const s = Math.max(-1, Math.min(1, sample));
  return s < 0 ? s * 0x8000 : s * 0x7fff;
}

/** Decodes encoded speech and resamples it to raw PCM16, 16 kHz, mono. */
export async function toPcm16k(ctx: AudioContext, encoded: ArrayBuffer): Promise<{ pcm: Uint8Array<ArrayBuffer>; durationMs: number }> {
  const decoded = await ctx.decodeAudioData(encoded.slice(0));
  const rate = 16000;
  const frames = Math.max(1, Math.ceil(decoded.duration * rate));
  const offline = new OfflineAudioContext(1, frames, rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  const floats = rendered.getChannelData(0);
  const bytes = new ArrayBuffer(floats.length * 2);
  const out = new DataView(bytes);
  for (let i = 0; i < floats.length; i++) out.setInt16(i * 2, toInt16(floats[i]!), true);
  return { pcm: new Uint8Array(bytes), durationMs: decoded.duration * 1000 };
}

/** Connects the stream to an analyser; `level()` reads the current loudness (0-1). */
export function micLevel(ctx: AudioContext, stream: MediaStream, fftSize: number): { source: MediaStreamAudioSourceNode; analyser: AnalyserNode; level: () => number } {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = fftSize;
  const source = ctx.createMediaStreamSource(stream);
  source.connect(analyser);
  const scratch = new Uint8Array(new ArrayBuffer(analyser.fftSize));
  return { source, analyser, level: () => rms(analyser, scratch) };
}

/** Root-mean-square loudness (0-1) of the analyser's current time-domain frame. */
export function rms(analyser: AnalyserNode, scratch: Uint8Array<ArrayBuffer>): number {
  analyser.getByteTimeDomainData(scratch);
  let sum = 0;
  for (const v of scratch) sum += ((v - 128) / 128) ** 2;
  return Math.sqrt(sum / scratch.length);
}
