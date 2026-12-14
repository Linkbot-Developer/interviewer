#!/bin/sh
# Starts the production build on port 3313 with a fresh a11y database (test-only credentials from the mission brief).
# Wave 2 (fixed build): A11Y_DIST=.next-wave2 tests/a11y/start-server.sh
cd "$(dirname "$0")/../.." || exit 1
[ -n "$KEEP_DB" ] || rm -f data/a11y.db data/a11y.db-wal data/a11y.db-shm
export RECRUITER_EMAIL=qa@example.com
export RECRUITER_PASSWORD_HASH='f60a6590ee6e4a910ef75a02dd1d09fb:0e3dd6a275e785466c15d997576a775b4cb3d31366abd32934bcdea7a60587843907749eb4c771de82fb3774c070a3a6776bbac83e77c3eedc16e4e231155bbb'
export SESSION_SECRET=mission-test-secret-not-for-production-0001
export DATABASE_URL=file:./data/a11y.db
if [ -n "$A11Y_DIST" ]; then
  export NEXT_DIST_DIR="$A11Y_DIST" ALLOW_DEMO_MODE=true APP_URL=http://localhost:3313
fi
exec node_modules/.bin/next start -p 3313
