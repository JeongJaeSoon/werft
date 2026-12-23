import type { SecretFinding } from "../extensions/bundles/secret-scan.ts";
import { gateSkillVersion } from "../extensions/skills/skill-gate.ts";
import type { RepositorySkillGate } from "../extensions/skills/skill-repository-gate.ts";

/**
 * The skill gate run in this process: the real rules, and a secret scan that
 * finds what `state.secrets` holds when it runs. `state.answers` false: the
 * rules give no answer.
 */
export function inProcessSkillGate(
  state: { secrets?: SecretFinding[]; answers?: boolean; runs?: number } = {},
): RepositorySkillGate {
  return {
    runner: {
      async run(input) {
        state.runs = (state.runs ?? 0) + 1;
        return state.answers === false
          ? { kind: "failed", reason: "timeout" }
          : { kind: "judged", result: gateSkillVersion(input) };
      },
    },
    secrets: {
      async scan() {
        return { kind: "scanned", findings: state.secrets ?? [] };
      },
    },
    allowedHosts: async () => new Set(),
    pythonModules: async () => null,
  };
}
