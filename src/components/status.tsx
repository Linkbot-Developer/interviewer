import { BAND_LABELS, type Band } from "@/lib/report/schema";

export function BandChip({ band }: { band: Band }) {
  return (
    <span className="ui-chip relative">
      {BAND_LABELS[band].label}
      <span className="sr-only">: {BAND_LABELS[band].hint}</span>
    </span>
  );
}
