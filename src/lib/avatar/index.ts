import { LocalAvatar } from "./local";
import { ProgressiveAvatar } from "./progressive";
import type { AvatarDeps, AvatarProvider } from "./types";

export type { AvatarProvider, AvatarState } from "./types";

/**
 * Creates and mounts the configured avatar. If the hosted provider cannot
 * start, or drops mid-interview, the local portrait takes over so the
 * interview never depends on a third party.
 */
export async function mountAvatar(
  kind: "local" | "hosted",
  container: HTMLElement,
  deps: AvatarDeps,
  onFallback: (current: AvatarProvider) => void,
): Promise<AvatarProvider> {
  const useLocal = async () => {
    const local = new LocalAvatar(deps);
    await local.mount(container);
    return local;
  };
  if (kind !== "hosted") return useLocal();

  // The portrait is on screen and ready to speak at once; the hosted avatar connects behind it and takes over when live.
  const avatar = new ProgressiveAvatar(deps);
  avatar.onFallback = () => onFallback(avatar);
  await avatar.mount(container);
  return avatar;
}
