import { readFileSync } from "node:fs";
import path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

/** Reads a file by its path from the repository root. */
export const readSource = (file: string) => readFileSync(path.join(REPO_ROOT, file), "utf8");
