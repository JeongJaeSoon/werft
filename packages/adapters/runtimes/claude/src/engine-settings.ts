import { z } from "zod";
import { platformAutoMode } from "./auto-mode.ts";
import planSettings from "./settings/plan.json" with { type: "json" };
import { workspaceRules } from "./workspace-permissions.ts";

/** Plan mode promises no side effects, so nothing is pre-approved there. */
const plan = z.object({}).strict().parse(planSettings);

/**
 * The rules the engine gets for a permission mode, next to its attribution:
 * the shared workspace policy's rules for every mode but plan,
 * auto's classifier rules of `settings/auto.json` beside them in auto, and
 * `settings/plan.json` (nothing) for plan.
 *
 * In auto the shell allow narrows to the programs with no judged shape, so
 * the classifier judges the policy's judged lines and the routine commands of
 * their programs alike; an `ask` rule still goes to a person, never to the
 * classifier, and what a `deny` rule names is refused before either. The
 * engine skips the classifier for what it would allow in acceptEdits (a file
 * edit inside the workspace, `sed -i` on one, `mkdir` there).
 */
export function modeSettings(input: {
  cwd: string;
  permissionMode: string | undefined;
  trusted: boolean;
}) {
  if (input.permissionMode === "plan") return plan;
  const rules = workspaceRules(input.cwd, {
    auto: input.permissionMode === "auto",
  });
  const permissions = rules.allow.length === 0 ? {} : { permissions: rules };
  if (input.permissionMode === "auto") {
    return { ...permissions, autoMode: platformAutoMode(input.trusted) };
  }
  return permissions;
}
