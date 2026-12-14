import { HostedAvatar } from "./hosted";
import { LocalAvatar } from "./local";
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

  const hosted = new HostedAvatar(deps);
  try {
    await hosted.mount(container);
  } catch {
    hosted.destroy();
    const local = await useLocal();
    onFallback(local);
    return local;
  }
  hosted.onLost = () => {
    hosted.destroy();
    void useLocal().then(onFallback);
  };
  return hosted;
}
