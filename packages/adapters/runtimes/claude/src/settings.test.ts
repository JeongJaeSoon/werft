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

  // An ask goes to canUseTool and a person even in auto; a deny is refused at
  // the rule stage in every mode. Dropping a line or moving a representative
  // to the other list fails here.
  test("every line the policy keeps is a deny or an ask rule; Q13-2 picks which", () => {
    for (const permissionMode of ["default", "auto"]) {
      const settings = modeSettings({ ...base, permissionMode }) as {
        permissions: Record<string, string[]>;
      };
      const { allow, ask, deny } = settings.permissions as {
        allow: string[];
        ask: string[];
        deny: string[];
      };
      expect(Object.keys(settings.permissions).sort()).toEqual([
        "allow",
        "ask",
        "deny",
      ]);
      const kept = new Set([...ask, ...deny]);
      for (const path of WORKSPACE_POLICY.sensitiveEditPaths) {
        expect(kept).toContain(`Edit(//tenant/workspace/${path})`);
      }
      // A secret-named line that ends in the sample-sharing name stays an
      // ask; its exact and known spellings are added as denies.
      for (const pattern of workspaceAskPatterns()) {
        expect(kept).toContain(`Bash(${pattern})`);
      }
      const ws = "Edit(//tenant/workspace";
      const representatives: [string, "ask" | "deny"][] = [
        [`${ws}/.git/**)`, "ask"], // 1
        [`${ws}/.claude/**)`, "ask"], // 2
        [`${ws}/.kube/**)`, "ask"], // 3
        [`${ws}/**/.env.*)`, "ask"], // 4
        [`${ws}/**/*.pem)`, "deny"], // 5
        [`${ws}/**/credentials*)`, "ask"], // 6
        ["Bash(cat .env)", "deny"], // 7
        ["Bash(cat .env.local)", "deny"], // 7
        ["Bash(cat .env.local *)", "deny"], // 7
        ["Bash(cat .env*)", "ask"], // 7, a sample file
        ["Read(//tenant/workspace/**/.env)", "deny"], // 7
        ["Read(//tenant/workspace/**/.env.staging.local)", "deny"], // 7
        ["Read(//tenant/workspace/**/*.key)", "deny"], // 7
        ["Bash(git *show*:.npmrc*)", "deny"], // 8
        ["Bash(git add *credentials*)", "deny"], // 9
        ["Bash(sed -i*)", "ask"], // 10
        ["Bash(git -C*)", "ask"], // 11
        ["Bash(git * --global*)", "deny"], // 12
        ["Bash(git format-patch*)", "ask"], // 13
        ["Bash(git add --force*)", "ask"], // 14
        ["Bash(gh auth *)", "deny"], // 15
        ["Bash(rm /*)", "ask"], // 16
        ["Bash(cp *.key*)", "deny"], // 17
        ["Bash(rg *--hidden*)", "ask"], // 18
        ["Bash(pytest /*)", "ask"], // 19
      ];
      for (const [rule, where] of representatives) {
        expect(where === "deny" ? deny : ask).toContain(rule);
        expect(where === "deny" ? ask : deny).not.toContain(rule);
      }
      // A sample file is read with the Read tool unasked: no Read rule names it.
      expect(
        [...ask, ...deny, ...allow].filter((r) => r.includes(".env.example")),
      ).toEqual([]);
      // Nor does a refusal cover one by a wider pattern.
      const covers = (rule: string, text: string) =>
        new RegExp(
          `^${rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
        ).test(text);
      for (const sample of [
        ".env.example",
        ".env.local.example",
        ".env.staging.local.example",
        ".env.testing",
      ]) {
        expect(
          deny.filter(
            (rule) =>
              covers(rule, `Read(//tenant/workspace/app/${sample})`) ||
              covers(rule, `Bash(cat ${sample})`),
          ),
        ).toEqual([]);
      }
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
