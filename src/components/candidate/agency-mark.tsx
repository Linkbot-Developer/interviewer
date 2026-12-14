import type { CandidateConfig } from "./types";

/**
 * The agency as a wordmark in sans 600. A logo, when there is one, is an image with a fixed box (max 120 by 28) and the
 * name stays beside it as text, so who is asking never depends on the picture. On the dark room it sits on a light plate.
 */
export function AgencyMark({ config, onDark = false }: { config: CandidateConfig; onDark?: boolean }) {
  // The default agency is Linkbot with no uploaded logo: show the Linkbot logo (navy on light, white on the dark room).
  // The name is the image's alt text, so who is asking is still readable by a screen reader and with images off.
  if (!config.logo && config.agencyName === "Linkbot") {
    return (
      <div className="flex min-w-0 items-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={onDark ? "/brand/logo-white.webp" : "/brand/logo-navy.webp"} alt="Linkbot" width={84} height={28} className="h-7 w-auto max-w-[120px] object-contain" />
      </div>
    );
  }
  return (
    <div className="text-callout flex min-w-0 items-center gap-2">
      {config.logo && (
        <span className={onDark ? "flex shrink-0 rounded-control bg-sheet p-1" : "flex shrink-0"}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={config.logo} alt="" width={120} height={28} className="h-7 w-auto max-w-[120px] object-contain" />
        </span>
      )}
      <span className={onDark ? "min-w-0 truncate" : "min-w-0 break-words"}>{config.agencyName}</span>
    </div>
  );
}
