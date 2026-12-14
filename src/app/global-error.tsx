"use client";

// Replaces the root layout when it fails, so it brings its own <html> and no stylesheet.
// Inline style attributes are allowed by the CSP; the values are the Wave 5 design tokens (ink #1d1d1f, ink-2 #515154,
// canvas #f5f5f7, accent fill #0f5c6e, control radius 10px, 44px control, title2 28px/1.2).
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body
        style={{
          fontFamily: "ui-sans-serif, system-ui, -apple-system, 'SF Pro Text', 'Segoe UI', Roboto, sans-serif",
          margin: 0,
          padding: "15vh 24px",
          background: "#f5f5f7",
          color: "#1d1d1f",
          lineHeight: 1.5,
        }}
      >
        <main style={{ maxWidth: 560, marginInline: "auto" }}>
          <h1 style={{ fontSize: "1.75rem", lineHeight: 1.2, letterSpacing: "-0.02em", fontWeight: 600, margin: 0 }}>Something went wrong</h1>
          <p style={{ color: "#515154", marginTop: 12 }}>The service could not load this page. Please try again in a moment.</p>
          <button
            onClick={() => retry()}
            style={{
              marginTop: 24,
              minHeight: 44,
              padding: "0 24px",
              fontSize: 16,
              fontWeight: 600,
              borderRadius: 10,
              border: 0,
              background: "#0f5c6e",
              color: "#ffffff",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
