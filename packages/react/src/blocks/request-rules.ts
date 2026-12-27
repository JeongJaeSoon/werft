import {
  koreanParticle,
  type PendingRememberRule,
  presentPendingRequest,
  ruleCovers,
} from "@werft-ai/contracts";
import type { BlockText } from "./text.ts";

/** The rules an allow for the session keeps, as a person reads them. */
export function sessionRuleWords(
  t: BlockText,
  rules: readonly PendingRememberRule[],
): string {
  return rules
    .map((rule) => {
      const { key, params } = presentPendingRequest(rule.tool_name, {}).verb;
      const tool = t(key, params);
      const covers = ruleCovers(rule, key === "action.tool.runCommand");
      switch (covers.kind) {
        case "tool":
          return tool;
        case "tool_within":
          return t("request.rule.within", { tool, within: covers.within });
        case "commands_starting":
          return t("request.rule.startingWith", {
            start: covers.start,
            to: koreanParticle(covers.start, "으로", "로"),
          });
        case "command":
          return t("request.rule.command", { command: covers.command });
      }
      return tool;
    })
    .join(", ");
}
