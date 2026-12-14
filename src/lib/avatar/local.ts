import type { AvatarDeps, AvatarProvider, AvatarState, SpeakInput } from "./types";

// Zero-dependency fallback avatar: an illustrated portrait drawn in SVG.
// The mouth follows the loudness of the speech audio through a Web Audio
// AnalyserNode. When speech comes from the browser's own synthesiser (which
// exposes no audio stream) a synthetic envelope is used instead.

const SVG = `
<svg viewBox="0 0 480 270" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Anna, the AI interviewer" style="width:100%;height:100%;display:block">
  <defs>
    <linearGradient id="av-wall" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#39424f"/><stop offset="1" stop-color="#20252e"/></linearGradient>
    <radialGradient id="av-light" cx="0.2" cy="0.1" r="0.9"><stop offset="0" stop-color="#ffe9c7" stop-opacity="0.28"/><stop offset="1" stop-color="#ffe9c7" stop-opacity="0"/></radialGradient>
    <linearGradient id="av-skin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9bd9a"/><stop offset="1" stop-color="#d9a481"/></linearGradient>
  </defs>
  <rect width="480" height="270" fill="url(#av-wall)"/>
  <rect width="480" height="270" fill="url(#av-light)"/>
  <rect x="34" y="34" width="92" height="118" rx="4" fill="#4a5564" opacity="0.55"/>
  <rect x="42" y="42" width="76" height="102" rx="2" fill="#6d7b8c" opacity="0.45"/>
  <rect x="356" y="96" width="124" height="6" rx="2" fill="#151920" opacity="0.7"/>
  <rect x="372" y="62" width="14" height="34" rx="2" fill="#7a5a48" opacity="0.8"/>
  <rect x="390" y="54" width="10" height="42" rx="2" fill="#4f6a66" opacity="0.8"/>
  <rect x="404" y="66" width="16" height="30" rx="2" fill="#8a7a5a" opacity="0.8"/>
  <path d="M438 96c-10-20-4-34 6-40 2 14 10 20 4 40z" fill="#5d7f62" opacity="0.85"/>
  <g data-part="body">
    <path d="M108 270c6-58 62-80 132-80s126 22 132 80z" fill="#2d3a55"/>
    <path d="M206 192l34 44 34-44-14-8h-40z" fill="#f2efe9"/>
    <path d="M206 192l-18 10 40 52 12-18zM274 192l18 10-40 52-12-18z" fill="#243049"/>
  </g>
  <g data-part="head">
    <rect x="222" y="160" width="36" height="36" rx="12" fill="#cf9977"/>
    <path d="M190 112c0-44 22-64 50-64s50 20 50 64c0 16-4 40-6 52-8-18-6-44-10-58-20 4-52-2-70-16-6 18-2 50-10 74-2-14-4-36-4-52z" fill="#3a2a22"/>
    <ellipse cx="194" cy="124" rx="7" ry="11" fill="#d9a481"/>
    <ellipse cx="286" cy="124" rx="7" ry="11" fill="#d9a481"/>
    <ellipse cx="240" cy="120" rx="46" ry="55" fill="url(#av-skin)"/>
    <path d="M194 104c2-38 22-52 46-52s46 14 46 52c-14-10-26-24-34-34-12 16-36 28-58 34z" fill="#3a2a22"/>
    <g data-part="brows" fill="none" stroke="#3a2a22" stroke-width="3" stroke-linecap="round">
      <path d="M211 101q11-5 21 0"/><path d="M248 101q11-5 21 0"/>
    </g>
    <g data-part="eyes">
      <ellipse cx="222" cy="115" rx="8.5" ry="6" fill="#fdfbf8"/>
      <ellipse cx="258" cy="115" rx="8.5" ry="6" fill="#fdfbf8"/>
      <g data-part="pupils"><circle cx="222" cy="115" r="4" fill="#3d2c22"/><circle cx="258" cy="115" r="4" fill="#3d2c22"/><circle cx="223.4" cy="113.6" r="1.2" fill="#fff"/><circle cx="259.4" cy="113.6" r="1.2" fill="#fff"/></g>
    </g>
    <path d="M240 122q-5 12-3 16 3 2 6 0" fill="none" stroke="#c08a68" stroke-width="2" stroke-linecap="round"/>
    <ellipse cx="212" cy="138" rx="9" ry="5" fill="#e79c8a" opacity="0.35"/>
    <ellipse cx="268" cy="138" rx="9" ry="5" fill="#e79c8a" opacity="0.35"/>
    <g data-part="mouth">
      <ellipse data-part="mouth-open" cx="240" cy="151" rx="11" ry="1" fill="#5b2b2b"/>
      <path data-part="lips" d="M226 150q14 7 28 0" fill="none" stroke="#b4635c" stroke-width="3" stroke-linecap="round"/>
    </g>
  </g>
</svg>`;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export class LocalAvatar implements AvatarProvider {
  readonly kind = "local" as const;
  private root: HTMLElement | null = null;
  private raf = 0;
  private state: AvatarState = "idle";
  private analyser: AnalyserNode | null = null;
  private samples: Uint8Array<ArrayBuffer> | null = null;
  private source: AudioBufferSourceNode | null = null;
  private synthetic = false;
  private syntheticBoost = 0;
  private level = 0;
  private finishCurrent: (() => void) | null = null;
  private reduceMotion = false;

  constructor(private deps: AvatarDeps) {}

  async mount(container: HTMLElement) {
    this.root = container;
    container.innerHTML = SVG;
    this.reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const ctx = this.deps.audioContext;
    if (ctx) {
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.samples = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
      this.analyser.connect(ctx.destination);
    }
    this.raf = requestAnimationFrame(this.frame);
  }

  setState(state: AvatarState) {
    this.state = state;
  }

  private part<T extends SVGElement>(name: string) {
    return this.root?.querySelector<T>(`[data-part="${name}"]`) ?? null;
  }

  private readLevel(t: number): number {
    if (this.synthetic) {
      // Speech-like envelope: syllable rhythm plus a decaying kick on each word boundary.
      this.syntheticBoost *= 0.9;
      const syllables = Math.abs(Math.sin(t / 95)) * 0.5 + Math.abs(Math.sin(t / 43 + 1.3)) * 0.25;
      return clamp(syllables * 0.7 + this.syntheticBoost, 0, 1);
    }
    if (this.source && this.analyser && this.samples) {
      this.analyser.getByteTimeDomainData(this.samples);
      let sum = 0;
      for (const v of this.samples) sum += ((v - 128) / 128) ** 2;
      return clamp(Math.sqrt(sum / this.samples.length) * 4.5, 0, 1);
    }
    return 0;
  }

  private frame = (t: number) => {
    this.raf = requestAnimationFrame(this.frame);
    if (!this.root) return;
    const target = this.readLevel(t);
    // Open quickly, close a little slower, like a jaw.
    this.level += (target - this.level) * (target > this.level ? 0.55 : 0.25);
    const open = this.level;

    this.part<SVGEllipseElement>("mouth-open")?.setAttribute("ry", (1 + open * 10).toFixed(2));
    this.part<SVGEllipseElement>("mouth-open")?.setAttribute("rx", (10 + open * 3).toFixed(2));
    this.part<SVGPathElement>("lips")?.setAttribute("d", `M226 150q14 ${(7 - open * 5).toFixed(2)} 28 0`);

    const motion = this.reduceMotion ? 0 : 1;
    const sway = Math.sin(t / 1900) * 1.1 * motion;
    const tilt = this.state === "listening" ? 2.2 : this.state === "thinking" ? -2 : 0;
    const nod = open * 1.6 * motion;
    this.part("head")?.setAttribute("transform", `rotate(${(sway + tilt).toFixed(2)} 240 178) translate(0 ${nod.toFixed(2)})`);
    this.part("body")?.setAttribute("transform", `translate(0 ${(Math.sin(t / 1500) * 1.2 * motion).toFixed(2)})`);

    const blinking = !this.reduceMotion && t % 4300 < 130;
    this.part("eyes")?.setAttribute("transform", blinking ? "translate(0 97.75) scale(1 0.15)" : "");
    this.part("pupils")?.setAttribute("transform", this.state === "thinking" ? "translate(-2.2 -1.8)" : "");
    this.part("brows")?.setAttribute("transform", `translate(0 ${(this.state === "thinking" ? -1.5 : -open * 1.2).toFixed(2)})`);
  };

  speak(input: SpeakInput): Promise<void> {
    this.interrupt();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.synthetic = false;
        this.source = null;
        this.finishCurrent = null;
        resolve();
      };
      this.finishCurrent = done;
      const simulate = () => {
        this.synthetic = true;
        const timer = setTimeout(done, clamp(input.text.length * 55, 700, 9000));
        this.finishCurrent = () => {
          clearTimeout(timer);
          done();
        };
      };

      if (input.silent) return simulate();

      const ctx = this.deps.audioContext;
      if (input.audio && ctx && this.analyser) {
        ctx
          .decodeAudioData(input.audio.slice(0))
          .then((buffer) => {
            if (settled) return;
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(this.analyser!);
            source.onended = done;
            this.source = source;
            this.finishCurrent = () => {
              try {
                source.stop();
              } catch {
                /* not started */
              }
              done();
            };
            source.start();
          })
          .catch(() => this.speakWithBrowser(input, done, simulate));
        return;
      }
      this.speakWithBrowser(input, done, simulate);
    });
  }

  private speakWithBrowser(input: SpeakInput, done: () => void, simulate: () => void) {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") return simulate();
    const utterance = new SpeechSynthesisUtterance(input.text);
    utterance.lang = input.lang;
    const voice = synth.getVoices().find((v) => v.lang === input.lang) ?? synth.getVoices().find((v) => v.lang.startsWith(input.lang.slice(0, 2)));
    if (voice) utterance.voice = voice;
    utterance.rate = 1;
    // Some browsers never fire "end"; do not let the interview hang on it.
    const guard = setTimeout(done, input.text.length * 130 + 4000);
    const finish = () => {
      clearTimeout(guard);
      done();
    };
    utterance.onboundary = () => (this.syntheticBoost = 0.55);
    utterance.onend = finish;
    utterance.onerror = finish;
    this.synthetic = true;
    this.finishCurrent = () => {
      synth.cancel();
      finish();
    };
    synth.speak(utterance);
  }

  interrupt() {
    this.finishCurrent?.();
  }

  destroy() {
    this.interrupt();
    cancelAnimationFrame(this.raf);
    try {
      this.analyser?.disconnect();
    } catch {
      /* already disconnected */
    }
    if (this.root) this.root.innerHTML = "";
    this.root = null;
  }
}
