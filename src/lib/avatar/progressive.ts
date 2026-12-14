import { HostedAvatar } from "./hosted";
import { LocalAvatar } from "./local";
import type { AvatarDeps, AvatarProvider, AvatarState, SpeakInput } from "./types";

const layer = (hidden: boolean) => {
  const el = document.createElement("div");
  el.style.cssText = "position:absolute;inset:0" + (hidden ? ";opacity:0;pointer-events:none" : "");
  return el;
};

/**
 * The hosted avatar without making the candidate wait for it. The animated portrait is mounted at once and speaks the
 * first sentences; the hosted avatar connects behind it (invisible) and takes over at the next sentence boundary
 * once it is live. If it never connects, or drops later, the portrait carries on. Behaves as one AvatarProvider.
 */
export class ProgressiveAvatar implements AvatarProvider {
  private inner: AvatarProvider;
  private portrait: LocalAvatar;
  private portraitLayer = layer(false);
  private hostedLayer = layer(true);
  private hosted: HostedAvatar | null = null;
  private hostedReady = false;
  private speaking = false;
  private closed = false;
  private lastState: AvatarState = "idle";

  /** Called when the hosted avatar could not start or dropped, so the room can tell the candidate. */
  onFallback: (() => void) | null = null;

  constructor(private deps: AvatarDeps) {
    this.portrait = new LocalAvatar(deps);
    this.inner = this.portrait;
  }

  get kind() {
    return this.inner.kind;
  }

  async mount(container: HTMLElement) {
    container.replaceChildren(this.portraitLayer, this.hostedLayer);
    await this.portrait.mount(this.portraitLayer);
    const hosted = new HostedAvatar(this.deps);
    this.hosted = hosted;
    // Not awaited: the first question never waits for the avatar.
    hosted.mount(this.hostedLayer).then(
      () => {
        if (this.closed) return hosted.destroy();
        this.hostedReady = true;
        hosted.onLost = () => this.hostedLost();
        if (!this.speaking) this.swap();
      },
      () => {
        hosted.destroy();
        this.hosted = null;
        this.hostedLayer.remove();
        if (!this.closed) this.onFallback?.();
      },
    );
  }

  private swap() {
    if (!this.hosted || !this.hostedReady || this.inner === this.hosted || this.closed) return;
    this.hostedLayer.style.opacity = "1";
    this.hostedLayer.style.pointerEvents = "";
    this.portrait.destroy();
    this.portraitLayer.remove();
    this.inner = this.hosted;
    this.hosted.setState(this.lastState);
  }

  private hostedLost() {
    if (this.closed) return;
    this.hosted?.destroy();
    this.hosted = null;
    this.hostedReady = false;
    const parent = this.hostedLayer.parentElement;
    this.hostedLayer.remove();
    const portrait = new LocalAvatar(this.deps);
    const host = layer(false);
    parent?.appendChild(host);
    this.portrait = portrait;
    this.portraitLayer = host;
    this.inner = portrait;
    void portrait.mount(host).then(() => portrait.setState(this.lastState));
    this.onFallback?.();
  }

  setState(state: AvatarState) {
    this.lastState = state;
    this.inner.setState(state);
  }

  async speak(input: SpeakInput): Promise<void> {
    // Sentences are spoken one at a time, so this is a boundary: switch to the hosted avatar here if it came up meanwhile.
    this.swap();
    this.speaking = true;
    try {
      await this.inner.speak(input);
    } finally {
      this.speaking = false;
    }
  }

  interrupt() {
    this.inner.interrupt();
  }

  destroy() {
    this.closed = true;
    this.hosted?.destroy();
    this.portrait.destroy();
    this.portraitLayer.remove();
    this.hostedLayer.remove();
  }
}
