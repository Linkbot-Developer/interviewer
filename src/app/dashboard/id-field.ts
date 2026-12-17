import { z } from "zod";

export const idField = z.string().trim().min(1).max(64);
