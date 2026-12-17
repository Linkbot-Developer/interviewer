import { HostedAvatar } from "./hosted";
import { LocalAvatar } from "./local";
import type { AvatarDeps, AvatarProvider, AvatarState, SpeakInput } from "./types";

const layer = (hidden: boolean) => {
  const el = document.createElement("div");
  el.style.cssText = "position:absolute;inset:0" + (hidden ? ";opacity:0;pointer-events:none" : "");
  return el;
};

/**
 * One AvatarProvider that shows the local portrait at once while the hosted avatar connects in a hidden layer. The
 * hosted avatar takes over at the next sentence once live. If it never connects, or drops later, a portrait carries on.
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

  /** Called when the hosted avatar could not start or dropped. */
  onFallback: (() => void) | null = null;

  constructor(private deps: AvatarDeps) {
    this.portrait = new LocalAvatar(deps);
    this.inner = this.portrait;
  }

  async mount(container: HTMLElement) {
    container.replaceChildren(this.portraitLayer, this.hostedLayer);
    await this.portrait.mount(this.portraitLayer);
    const hosted = new HostedAvatar(this.deps);
    this.hosted = hosted;
    hosted.mount(this.hostedLayer).then(
      () => {
        if (this.closed) return hosted.destroy();
        this.hostedReady = true;
        hosted.onLost = () => this.hostedLost();
        if (!this.speaking) this.swap();
      },
      () => {
        this.dropHosted();
        if (!this.closed) this.onFallback?.();
      },
    );
  }

  private dropHosted() {
    this.hosted?.destroy();
    this.hosted = null;
    this.hostedReady = false;
    this.hostedLayer.remove();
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
    const parent = this.hostedLayer.parentElement;
    this.dropHosted();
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
