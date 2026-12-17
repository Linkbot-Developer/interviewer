import { cx } from "./cx";
import { Sheet } from "./sheet";

const ROWS = 3;

function SkeletonBar({ className }: { className?: string }) {
  return <span aria-hidden className={cx("block h-3.5 rounded-meter bg-tint", className)} />;
}

/** A route's loading state: a heading bar and grey rows on a sheet, announced once as `label`. */
export function PageSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div aria-hidden className="pb-6">
        <SkeletonBar className="h-7 w-48 max-w-full" />
      </div>
      <Sheet padded={false}>
        <ul aria-hidden className="ui-divide">
          {Array.from({ length: ROWS }, (_, i) => (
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
