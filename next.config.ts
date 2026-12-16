import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Whether the build has the ffmpeg binary that the recording routes ship (see outputFileTracingIncludes). Pages that only
// check whether recording is possible do not ship the binary, so they cannot look for it at run time; they read this.
const ffmpegShipped = existsSync(path.join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg"));

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: { FFMPEG_SHIPPED: ffmpegShipped ? "1" : "" },
  // Lets a second build live beside the running one (used for verification builds).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The project lives inside a folder that has other lockfiles above it.
  turbopack: { root: process.cwd() },
  // Migrations are read from disk at runtime (src/lib/db/index.ts), which tracing cannot see.
  // Without this, serverless functions ship without them and the first query fails.
  // The ffmpeg binary (interview recording) is loaded at runtime too, and only the routes that process or join recording
  // pieces ship it; it is about 45 MB. Maintenance run from other routes leaves the pieces to these (lib/recording/process.ts).
  outputFileTracingIncludes: {
    "/*": ["./drizzle/**/*"],
    "/api/interview/recording/complete": ["./node_modules/ffmpeg-static/ffmpeg"],
    "/api/cron/maintenance": ["./node_modules/ffmpeg-static/ffmpeg"],
    "/api/candidates/\\[id\\]/recording/download": ["./node_modules/ffmpeg-static/ffmpeg"],
  },
  // Keep the candidate link out of referrers and stop pages being framed.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
      // Candidate pages and every API response carry personal data: never cache them.
      { source: "/i/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
      { source: "/dashboard/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default nextConfig;
