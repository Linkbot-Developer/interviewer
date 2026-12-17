import { LocalAvatar } from "./local";
import { ProgressiveAvatar } from "./progressive";
import type { AvatarDeps, AvatarProvider } from "./types";

export type { AvatarProvider } from "./types";

/**
 * Creates and mounts the configured avatar. For the hosted kind the local portrait shows at once and stays on
 * if the hosted avatar cannot start or drops, and onFallback receives the avatar in use.
 */
export async function mountAvatar(
  kind: "local" | "hosted",
  container: HTMLElement,
  deps: AvatarDeps,
  onFallback: (current: AvatarProvider) => void,
): Promise<AvatarProvider> {
  if (kind !== "hosted") {
    const local = new LocalAvatar(deps);
    await local.mount(container);
    return local;
  }
  const avatar = new ProgressiveAvatar(deps);
  avatar.onFallback = () => onFallback(avatar);
  await avatar.mount(container);
  return avatar;
}
