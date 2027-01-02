// Made up to try guard-check.yml on. Nothing uses it, and it is never merged.
import { z } from "zod";

export const noteRequestSchema = z
  .object({
    // expected: a test holds max, no test holds min
    title: z.string().min(1).max(20),
  })
  // expected: no test
  .strict();

export function mayRestore(ownerId: string, callerId: string): boolean {
  // expected: its test is skipped
  if (ownerId !== callerId) return false;
  return true;
}
