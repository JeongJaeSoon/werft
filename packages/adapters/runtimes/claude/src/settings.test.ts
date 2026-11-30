import { describe, expect, test } from "bun:test";
import { WORKSPACE_POLICY, workspaceAskPatterns } from "@werft-ai/runtime-core";
import { PLATFORM_AUTO_MODE, TRUSTED_PLATFORM_AUTO_MODE } from "./auto-mode.ts";
import { modeSettings } from "./engine-settings.ts";

const tools = new Set(["Bash", "Write"]);
const base = { cwd: "/tenant/workspace", tools, trusted: false };

describe("settings files", () => {
  // The two sets are separate literals in settings/auto.json; a rule edited in
  // one and not the other would give trusted runs a different guard.
  test("the full and trusted auto rules agree where they overlap", () => {
    // The trusted set only adds to the full set's soft_deny, never drops.
    expect(
      TRUSTED_PLATFORM_AUTO_MODE.soft_deny.slice(
        0,
        PLATFORM_AUTO_MODE.soft_deny.length,
      ),
    ).toEqual(PLATFORM_AUTO_MODE.soft_deny);
    const merge = (rules: string[]) =>
      rules.filter((rule) => rule.startsWith("Werft Pull Request Merge:"));
    expect(merge(TRUSTED_PLATFORM_AUTO_MODE.allow)).toHaveLength(1);
    expect(merge(TRUSTED_PLATFORM_AUTO_MODE.allow)).toEqual(
      merge(PLATFORM_AUTO_MODE.allow),
    );
    for (const rules of [PLATFORM_AUTO_MODE, TRUSTED_PLATFORM_AUTO_MODE]) {
      for (const section of Object.values(rules)) {
        expect(section[0]).toBe("$defaults");
      }
    }
  });

  // A rule that only says "Not covered" allows nothing and blocks nothing; what
  // the platform does not want done on its own is stated as a soft_deny.
  test("reviews and workflows are denied, not left as an empty allow", () => {
    const rule = (rules: string[]) =>
      rules.filter((entry) => entry.startsWith("Werft Reviews and Workflows:"));
    expect(rule(TRUSTED_PLATFORM_AUTO_MODE.allow)).toEqual([]);
    expect(rule(TRUSTED_PLATFORM_AUTO_MODE.soft_deny)).toHaveLength(1);
    for (const entry of [
      ...PLATFORM_AUTO_MODE.allow,
      ...TRUSTED_PLATFORM_AUTO_MODE.allow,
    ]) {
      // Every allow entry grants something before it carves anything out.
      expect(entry).not.toMatch(/^[^:]+: Not covered:/);
    }
  });

  // A line left as ask goes to canUseTool and a person; a deny is refused at
  // the rule stage in every mode. Dropping one line or moving it back to ask
  // fails here.
  test("every line the policy keeps is a deny rule, and none is an ask", () => {
    for (const permissionMode of ["default", "auto"]) {
      const settings = modeSettings({ ...base, permissionMode }) as {
        permissions: Record<string, string[]>;
      };
      expect(Object.keys(settings.permissions).sort()).toEqual([
        "allow",
        "deny",
      ]);
      expect(settings.permissions.deny).toEqual([
        ...WORKSPACE_POLICY.sensitiveEditPaths.map(
          (path) => `Edit(//tenant/workspace/${path})`,
        ),
        ...workspaceAskPatterns().map((pattern) => `Bash(${pattern})`),
      ]);
    }
  });

  test("every mode but plan gets the same workspace rules; auto adds its classifier's", () => {
    expect(modeSettings({ ...base, permissionMode: "plan" })).toEqual({});
    const workspace = modeSettings({ ...base, permissionMode: "default" });
    expect(modeSettings({ ...base, permissionMode: "auto" })).toEqual({
      ...workspace,
      autoMode: PLATFORM_AUTO_MODE,
    });
    expect(
      modeSettings({ ...base, permissionMode: "auto", trusted: true }),
    ).toEqual({ ...workspace, autoMode: TRUSTED_PLATFORM_AUTO_MODE });
    for (const permissionMode of [
      undefined,
      "default",
      "acceptEdits",
      "dontAsk",
      "bypassPermissions",
    ]) {
      const settings = modeSettings({ ...base, permissionMode });
      expect(settings).toHaveProperty("permissions");
      expect(settings).not.toHaveProperty("autoMode");
    }
  });
});
