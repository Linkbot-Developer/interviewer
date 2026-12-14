import type { Rich } from "./wording";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Renders approved text with its bold parts. With `mailto`, a bold part that is an email address becomes a link. */
export function RichText({ value, mailto = false }: { value: Rich | string; mailto?: boolean }) {
  if (typeof value === "string") return <>{value}</>;
  return (
    <>
      {value.map((part, i) =>
        typeof part === "string" ? (
          part
        ) : mailto && EMAIL.test(part.strong) ? (
          <a key={i} href={`mailto:${part.strong}`} className="font-semibold break-words text-accent-ink underline">
            {part.strong}
          </a>
        ) : (
          <strong key={i} className="font-semibold break-words text-ink">
            {part.strong}
          </strong>
        ),
      )}
    </>
  );
}
