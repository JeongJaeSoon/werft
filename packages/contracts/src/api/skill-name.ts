import { z } from "zod";

/** One name part: a `SKILL.md` name, an upload's name, a plugin slug, a skill directory. */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * A workspace skill's name: an upload's bare name, or a repository skill's
 * `<source>:<name>`, at most 128 characters. The source takes 63 of them.
 */
export const REGISTERED_SKILL_NAME_PATTERN =
  /^(?:[a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$/;

export const skillNameSchema = z.string().regex(SKILL_NAME_PATTERN, {
  message: "must be lowercase letters, digits and dashes, 1-64 characters",
});

export const registeredSkillNameSchema = z
  .string()
  .regex(REGISTERED_SKILL_NAME_PATTERN, {
    message:
      "must be a skill name, or a repository's source name, a colon and a skill name",
  });
