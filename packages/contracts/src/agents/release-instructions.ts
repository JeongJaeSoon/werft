import { z } from "zod";

/** How much of an agent's instruction file its conversation judgment reads. */
export const JUDGMENT_INSTRUCTIONS_MAX_BYTES = 4_096;

/** How many secret-looking line numbers a snapshot keeps. */
export const SECRET_LINES_MAX = 20;

export const instructionsCommitSchema = z
  .string()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * The repository's root instruction file as it was when the release was made,
 * chosen by the rules a session's worker reads it by. The conversation
 * judgment reads only this, never the repository: a push reaches it with
 * the next release. Sessions still read the whole file at their own commit.
 */
export const releaseInstructionsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("no_repository") }).strict(),
  z
    .object({
      kind: z.literal("absent"),
      repository_id: z.string().min(1).max(128),
      commit: instructionsCommitSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("text"),
      repository_id: z.string().min(1).max(128),
      commit: instructionsCommitSchema,
      /** The file name the text was found under (an import's target). */
      file: z.string().min(1).max(4096),
      /**
       * The file with each line that looks like a secret replaced, at most
       * JUDGMENT_INSTRUCTIONS_MAX_BYTES UTF-8 bytes. A release made before
       * lines were replaced keeps them as the file had them.
       */
      text: z
        .string()
        .refine((text) => utf8Bytes(text) <= JUDGMENT_INSTRUCTIONS_MAX_BYTES),
      /** The file's own UTF-8 bytes. */
      bytes: z.number().int().nonnegative(),
      /** Only its start is kept: `text` passed JUDGMENT_INSTRUCTIONS_MAX_BYTES. */
      truncated: z.boolean(),
      /**
       * The first lines (1-based) of the whole file that look like a secret.
       * Numbers only, never the lines. Absent when none, or on a release made
       * before they were kept.
       */
      secret_lines: z
        .array(z.number().int().positive())
        .max(SECRET_LINES_MAX)
        .optional(),
    })
    .strict(),
  // The file is there and the rules refuse it, as a session's worker would.
  z
    .object({
      kind: z.literal("refused"),
      repository_id: z.string().min(1).max(128),
      commit: instructionsCommitSchema,
      reason: z.string().min(1).max(500),
    })
    .strict(),
  // Nothing was read; the release was made anyway.
  z
    .object({
      kind: z.literal("read_failed"),
      repository_id: z.string().min(1).max(128),
      reason: z.enum(["not_on_github", "branch_missing", "github_failed"]),
    })
    .strict(),
]);
export type ReleaseInstructions = z.infer<typeof releaseInstructionsSchema>;

/** The text a conversation judgment adds to its fixed criteria, or null. */
export function judgmentInstructionsOf(
  snapshot: ReleaseInstructions | null,
): string | null {
  return snapshot?.kind === "text" && snapshot.text.trim() !== ""
    ? snapshot.text
    : null;
}
