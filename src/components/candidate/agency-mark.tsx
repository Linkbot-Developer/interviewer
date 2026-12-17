import type { CandidateConfig } from "./types";

export function AgencyMark({ config, onDark = false }: { config: CandidateConfig; onDark?: boolean }) {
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
