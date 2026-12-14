import { toPcm16k } from "@/lib/voice/audio";
import type { AvatarDeps, AvatarProvider, AvatarState, SpeakInput } from "./types";

// Hosted real-time avatar: Simli, driven by our own TTS audio.
// Protocol (https://docs.simli.com/api-reference/simli-webrtc):
//   1. our server mints a 5-minute session token and fetches ICE servers
//   2. open wss://api.simli.ai/compose/webrtc/p2p?session_token=...
//   3. send the SDP offer as the first message, receive {"type":"answer"}
//   4. after the text frame "START", send PCM16 16 kHz mono as binary frames
//   5. "SPEAK" / "SILENT" report when the avatar starts and stops talking
// Simli returns the voice on its WebRTC audio track, so nothing is played locally.

const SIMLI_WS = "wss://api.simli.ai/compose/webrtc/p2p";
const CHUNK_BYTES = 6000;

function iceGathered(pc: RTCPeerConnection, quietMs = 250): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    let timer = setTimeout(resolve, quietMs);
    pc.addEventListener("icecandidate", (evt) => {
      clearTimeout(timer);
      if (evt.candidate) timer = setTimeout(resolve, quietMs);
      else resolve();
    });
  });
}

export class HostedAvatar implements AvatarProvider {
  readonly kind = "hosted" as const;
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private root: HTMLElement | null = null;
  private closed = false;
  private onSilent: (() => void) | null = null;
  private finishCurrent: (() => void) | null = null;
  /** Called if the session drops after it was established. */
  onLost: (() => void) | null = null;

  constructor(private deps: AvatarDeps) {}

  async mount(container: HTMLElement) {
    if (!this.deps.audioContext) throw new Error("Audio is required for the hosted avatar");
    const res = await fetch("/api/avatar/session", { method: "POST" });
    if (!res.ok) throw new Error("Avatar session could not be created");
    const { session_token, iceServers } = (await res.json()) as { session_token: string; iceServers: RTCIceServer[] };

    this.root = container;
    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true; // the voice plays through the <audio> element
    // contain, not cover: the Simli frame is near-square and the tile is wide, so cover cut off the head or chin.
    // The bars beside the face show the tile's own background (bg-room-tile on the section).
    video.style.cssText = "width:100%;height:100%;object-fit:contain;display:block";
    const audio = document.createElement("audio");
    audio.autoplay = true;
    container.replaceChildren(video, audio);

    const url = new URL(SIMLI_WS);
    url.searchParams.set("session_token", session_token);
    url.searchParams.set("enableSFU", "true");
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    const opened = new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("Avatar connection failed")), { once: true });
    });

    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    pc.addTransceiver("audio", { direction: "recvonly" });
    pc.addTransceiver("video", { direction: "recvonly" });
    pc.addEventListener("track", (evt) => {
      (evt.track.kind === "video" ? video : audio).srcObject = evt.streams[0] ?? null;
    });
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "failed") this.lost();
    });

    const started = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Avatar did not start in time")), 20000);
      ws.addEventListener("message", async ({ data }) => {
        if (typeof data !== "string") return;
        if (data.startsWith("{")) {
          try {
            const message = JSON.parse(data) as { type?: string; sdp?: string };
            if (message.type === "answer" && message.sdp) await pc.setRemoteDescription({ type: "answer", sdp: message.sdp });
          } catch {
            reject(new Error("Avatar handshake failed"));
          }
        } else if (data === "START") {
          clearTimeout(timeout);
          resolve();
        } else if (data === "SILENT") {
          this.onSilent?.();
        } else if (data === "STOP" || /^(ERROR|RATE LIMIT|STOP REASON|CLIENT NOT CONNECTED)/.test(data)) {
          clearTimeout(timeout);
          reject(new Error("Avatar session ended"));
          this.lost();
        }
      });
      ws.addEventListener("close", () => {
        clearTimeout(timeout);
        reject(new Error("Avatar connection closed"));
        this.lost();
      });
    });
    started.catch(() => {}); // handled by the awaits below

    await pc.setLocalDescription(await pc.createOffer());
    await iceGathered(pc);
    await opened;
    // The offer must be the first message sent.
    ws.send(JSON.stringify({ type: pc.localDescription!.type, sdp: pc.localDescription!.sdp }));
    await started;
  }

  private lost() {
    if (this.closed) return;
    this.finishCurrent?.();
    this.onLost?.();
  }

  setState(_state: AvatarState) {
    // The hosted avatar animates itself from the audio it receives.
  }

  async speak(input: SpeakInput): Promise<void> {
    this.interrupt();
    const ws = this.ws;
    const ctx = this.deps.audioContext;
    if (!ws || ws.readyState !== WebSocket.OPEN || !ctx || !input.audio || input.silent) {
      // No audio to lip-sync: keep the pacing of captions without sound.
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(9000, Math.max(700, input.text.length * 55)));
        this.finishCurrent = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    const { pcm, durationMs } = await toPcm16k(ctx, input.audio);
    return new Promise<void>((resolve) => {
      let settled = false;
      // Fallback in case "SILENT" never arrives.
      const guard = setTimeout(() => done(), durationMs + 2500);
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        this.onSilent = null;
        this.finishCurrent = null;
        resolve();
      };
      // Ignore a "SILENT" left over from before this sentence began.
      const earliest = performance.now() + Math.min(600, durationMs * 0.5);
      this.onSilent = () => {
        if (performance.now() >= earliest) done();
      };
      this.finishCurrent = done;
      for (let i = 0; i < pcm.length; i += CHUNK_BYTES) ws.send(pcm.subarray(i, i + CHUNK_BYTES));
    });
  }

  interrupt() {
    if (this.finishCurrent) {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send("SKIP");
      this.finishCurrent();
    }
  }

  destroy() {
    this.closed = true;
    this.finishCurrent?.();
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
    this.pc?.close();
    this.root?.replaceChildren();
    this.root = null;
  }
}
