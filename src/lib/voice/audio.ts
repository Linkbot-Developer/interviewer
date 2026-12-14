/** Decodes encoded speech and converts it to raw PCM16, 16 kHz, mono (what the hosted avatar expects). */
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
  for (let i = 0; i < floats.length; i++) {
    const s = Math.max(-1, Math.min(1, floats[i]!));
    out.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return { pcm: new Uint8Array(bytes), durationMs: decoded.duration * 1000 };
}

/** Root-mean-square loudness (0-1) of the analyser's current time-domain frame. */
export function rms(analyser: AnalyserNode, scratch: Uint8Array<ArrayBuffer>): number {
  analyser.getByteTimeDomainData(scratch);
  let sum = 0;
  for (const v of scratch) sum += ((v - 128) / 128) ** 2;
  return Math.sqrt(sum / scratch.length);
}
