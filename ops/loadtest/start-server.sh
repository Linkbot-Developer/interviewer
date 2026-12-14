#!/bin/sh
# Starts the production build on the SRE port with the SRE database (test-only credentials from the mission brief).
# Usage: ops/loadtest/start-server.sh [logfile]      (run from anywhere; writes the PID to ops/loadtest/.server.pid)
# `pnpm exec next start` is what the brief prescribes; pnpm is not installed on this machine, so the same binary is run directly.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LOG="${1:-${LOAD_LOG:-$ROOT/ops/loadtest/server-w3.log}}"
cd "$ROOT" || exit 1
echo $$ > "${LOAD_PIDFILE:-$ROOT/ops/loadtest/.server.pid}"
RECRUITER_EMAIL=qa@example.com \
RECRUITER_PASSWORD_HASH='f60a6590ee6e4a910ef75a02dd1d09fb:0e3dd6a275e785466c15d997576a775b4cb3d31366abd32934bcdea7a60587843907749eb4c771de82fb3774c070a3a6776bbac83e77c3eedc16e4e231155bbb' \
SESSION_SECRET=mission-test-secret-not-for-production-0001 \
DATABASE_URL="${LOAD_DATABASE_URL:-file:./data/sre-w3.db}" \
NEXT_DIST_DIR="${LOAD_DIST_DIR:-.next-wave3}" ALLOW_DEMO_MODE=true APP_URL="http://localhost:${LOAD_PORT:-3314}" \
exec ./node_modules/.bin/next start -p "${LOAD_PORT:-3314}" >> "$LOG" 2>&1
