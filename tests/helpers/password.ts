import { randomBytes, scryptSync } from "node:crypto";

/** A password hash in the salt:hash format of RECRUITER_PASSWORD_HASH. */
export const saltHash = (password: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
};
