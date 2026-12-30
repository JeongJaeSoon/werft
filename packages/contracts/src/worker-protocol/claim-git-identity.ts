import { z } from "zod";

// No CR, LF or NUL: each value becomes one trailer line.
export const trailerValueSchema = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[^\r\n\0]+$/);

/**
 * The emails of the co-author lines engines add on their own, which no
 * session commit keeps. The one list: claims
 * hand it to the worker's hook, and the push check reads it here. A list only
 * grows while an image that still adds a removed email may run.
 */
export const ENGINE_COAUTHOR_EMAILS = ["noreply@anthropic.com"] as const;

/**
 * The author and committer of a worker image's commits when a claim names no
 * App bot (apps/worker/Dockerfile sets the same pair in the image's git
 * config). A push expects it for such a claim.
 */
export const IMAGE_GIT_AUTHOR = {
  name: "Werft",
  email: "noreply@werft.invalid",
} as const;
