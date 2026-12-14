// Usage: pnpm hash-password "your password"
// Prints the value for RECRUITER_PASSWORD_HASH (scrypt, "salt:hash" in hex).
import { randomBytes, scryptSync } from "node:crypto";

const password = process.argv[2];
if (!password || password.length < 10) {
  console.error('Usage: pnpm hash-password "a password of at least 10 characters"');
  process.exit(1);
}
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 64);
console.log(`${salt.toString("hex")}:${hash.toString("hex")}`);
