import { z } from "zod";
import autoSettings from "./settings/auto.json" with { type: "json" };

/**
 * The auto mode classifier's platform rules, handed to the engine as flag
 * settings: the engine reads `autoMode` only from user, flag and policy
 * settings, so a repository's `.claude/settings.json` cannot widen or drop
 * them. "$defaults" keeps the engine's own rules around them.
 *
 * The rules are in `settings/auto.json`. Each names a kind of action, not a
 * tool; the environment entry is where tool names map to those actions.
 * `full` is for a run whose tools the classifier still judges; `trusted` is
 * for a run whose push, pull request and repository-read tools skip the
 * classifier because the platform decides each of those on the server, so no
 * rule describes them. What is left there is the engine's own work
 * (committing) and the tools the classifier still judges (merging, reviews
 * and workflows). Their `soft_deny` is the same.
 */
const rules = z
  .object({
    allow: z.array(z.string().min(1)),
    soft_deny: z.array(z.string().min(1)),
    environment: z.array(z.string().min(1)),
  })
  .strict();

const PERSONAL_RESULTS = "Werft Personal Results:";

const file = z
  .object({
    full: rules,
    trusted: rules,
    attached_personal_results: z.string().startsWith(PERSONAL_RESULTS),
  })
  .strict()
  .parse(autoSettings);

export const PLATFORM_AUTO_MODE = file.full;
export const TRUSTED_PLATFORM_AUTO_MODE = file.trusted;

/**
 * The full rules for a session attached to a channel's thread, which reads
 * with its person's accounts: its "Werft Personal Results" covers every place
 * other people read, not only GitHub, and leaves what the person asked for.
 */
export const ATTACHED_PLATFORM_AUTO_MODE = {
  ...file.full,
  soft_deny: file.full.soft_deny.map((rule) =>
    rule.startsWith(PERSONAL_RESULTS) ? file.attached_personal_results : rule,
  ),
};

/**
 * The full rules unless the platform vouched for its tools. It vouches for
 * none in a session whose every tool the classifier is to judge (one attached
 * to a thread) or that has no GitHub tool, and a control host from before
 * `trusted` sends none: the classifier then judges the push, pull request and
 * repository-read tools too.
 */
export function platformAutoMode(trusted: boolean, attached = false) {
  if (attached) return ATTACHED_PLATFORM_AUTO_MODE;
  return trusted ? TRUSTED_PLATFORM_AUTO_MODE : PLATFORM_AUTO_MODE;
}
