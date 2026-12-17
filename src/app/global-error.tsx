"use client";

// Error page that replaces the root layout when it fails; renders its own <html> with inline styles.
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
