// Voice must work in every browser: when MediaRecorder is missing or refuses the stream, audio is captured as WAV.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServerStt } from "@/lib/voice/stt";
import { encodeWav } from "@/lib/voice/capture";

type Proc = { onaudioprocess: ((e: unknown) => void) | null; connect(): void; disconnect(): void };
const proc: Proc = { onaudioprocess: null, connect() {}, disconnect() {} };
const fakeCtx = () =>
  ({
    state: "running",
    sampleRate: 48000,
    destination: {},
    createAnalyser: () => ({ fftSize: 0, getByteTimeDomainData() {}, getFloatTimeDomainData() {} }),
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createScriptProcessor: () => proc,
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
  }) as unknown as AudioContext;
const fakeStream = { getAudioTracks: () => [{}] } as unknown as MediaStream;

afterEach(() => vi.unstubAllGlobals());

describe("ServerStt capture", () => {
  it("falls back to PCM capture instead of failing when MediaRecorder cannot be created", () => {
    vi.stubGlobal("MediaStream", class {});
    vi.stubGlobal("MediaRecorder", class { constructor() { throw new DOMException("unsupported", "NotSupportedError"); } });
    const handlers = { onInterim: vi.fn(), onFinal: vi.fn(), onError: vi.fn(), onRetry: vi.fn() };
    const stt = new ServerStt(fakeStream, fakeCtx(), handlers);
    expect(() => stt.start()).not.toThrow();
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onRetry).not.toHaveBeenCalled();
    expect(proc.onaudioprocess).toBeTypeOf("function");
  });

  it("encodes 16 kHz 16-bit mono WAV and keeps at most two minutes", async () => {
    const blob = encodeWav([new Float32Array(48000).fill(0.5)], 48000);
    expect(blob.type).toBe("audio/wav");
    expect(blob.size).toBe(44 + 16000 * 2);
    const view = new DataView(await blob.arrayBuffer());
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getInt16(44, true)).toBeGreaterThan(16000);
    const long = encodeWav([new Float32Array(16000 * 150)], 16000);
    expect(long.size).toBe(44 + 16000 * 120 * 2);
  });
});
