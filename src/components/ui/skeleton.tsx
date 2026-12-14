import { cx } from "./cx";
import { Sheet } from "./sheet";

/** A grey bar the height of a line of text. Static: no spinner, no shimmer, nothing to switch off for reduced motion. */
export function SkeletonBar({ className }: { className?: string }) {
  return <span aria-hidden className={cx("block h-3.5 rounded-meter bg-tint", className)} />;
}

/**
 * The loading state of a route: a heading bar and `rows` grey rows on a sheet.
 * One polite "Loading" for screen readers; the bars are hidden from them.
 */
export function PageSkeleton({ rows = 3, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div aria-hidden className="pb-6">
        <SkeletonBar className="h-7 w-48 max-w-full" />
      </div>
      <Sheet padded={false}>
        <ul aria-hidden className="ui-divide">
          {Array.from({ length: rows }, (_, i) => (
            <li key={i} className="flex items-center gap-4 px-6 py-4">
              <SkeletonBar className="w-1/3" />
              <SkeletonBar className="ml-auto w-1/5" />
            </li>
          ))}
        </ul>
      </Sheet>
    </div>
  );
}
