import Link from "next/link";

// Seen by candidates with a broken link as often as by recruiters: neutral, the link advice first,
// recruiter sign-in only as a small link.
export default function NotFound() {
  return (
    <main id="content" className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-6 py-12">
      <h1 className="text-title2">Check your link</h1>
      <p className="text-body mt-3 text-ink-2">
        We could not find this page. If you were sent an interview link, check that you copied all of it, or ask the recruiter to send it again.
      </p>
      <p className="text-caption mt-8 text-ink-3">
        Recruiter?{" "}
        <Link href="/dashboard" className="underline underline-offset-2">
          Sign in
        </Link>
      </p>
    </main>
  );
}
