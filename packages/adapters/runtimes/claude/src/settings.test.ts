import { describe, expect, test } from "bun:test";
import {
  WORKSPACE_POLICY,
  workspaceAskGroups,
  workspaceAskPatterns,
} from "@werft-ai/runtime-core";
import { PLATFORM_AUTO_MODE, TRUSTED_PLATFORM_AUTO_MODE } from "./auto-mode.ts";
import { modeSettings } from "./engine-settings.ts";
import { workspaceRules } from "./workspace-permissions.ts";

const tools = new Set(["Bash", "Write"]);
const base = {
  cwd: "/tenant/workspace",
  tools,
  trusted: false,
  allowedTools: [] as string[],
};

/** The file rule for a policy path; auto takes the samples out of one. */
const editRule = (path: string, auto: boolean) =>
  auto && path === "**/.env.*"
    ? `Edit(${path})`
    : `Edit(//tenant/workspace/${path})`;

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
  // the rule stage in every mode; a judged line is an ask outside auto and
  // has no rule in auto, where the classifier decides it. Dropping a line or
  // moving a representative to another list fails here.
  test("every line the policy keeps is a deny, an ask or judged; Q13-2 picks which", () => {
    for (const permissionMode of ["default", "auto"]) {
      const auto = permissionMode === "auto";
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
        expect(kept).toContain(editRule(path, auto));
      }
      // A secret-named line that ends in the sample-sharing name is an ask,
      // in auto one for each name that still asks; its exact and known
      // spellings are added as denies.
      const { asked, sampleEnds, samples, unread } =
        WORKSPACE_POLICY.autoEnvFiles;
      const stillAsked = [
        ...asked,
        ...samples.flatMap((name) => sampleEnds.map((end) => `${name}${end}*`)),
      ].map((name) => name.slice(0, -1));
      const groups = workspaceAskGroups();
      const judged = new Set(
        [
          ...groups.gitShapes.filter(
            (shape) => !WORKSPACE_POLICY.refused.gitShapes.includes(shape),
          ),
          ...groups.sed,
          ...groups.fsPaths,
          ...groups.rgHidden,
          ...groups.devPaths,
        ].map((pattern) => `Bash(${pattern})`),
      );
      for (const pattern of workspaceAskPatterns()) {
        const rule = `Bash(${pattern})`;
        const narrowed = auto && pattern.includes(".env*");
        expect(kept.has(rule)).toBe(!(auto && judged.has(rule)) && !narrowed);
        if (!narrowed) continue;
        for (const name of unread) {
          expect(kept.has(rule.replace(".env*", () => name))).toBe(true);
        }
      }
      for (const wrapper of WORKSPACE_POLICY.shellWrappers) {
        expect(deny).toContain(`Bash(${wrapper})`);
      }
      // In auto no shell allow covers a judged line: only a program whose
      // carved-out shapes are all refused keeps its allow.
      const shellAllow = allow.filter((rule) => rule.startsWith("Bash("));
      expect(shellAllow.length > 2).toBe(!auto);
      if (auto) expect(shellAllow).toEqual(["Bash(gh)", "Bash(gh *)"]);
      const ws = "Edit(//tenant/workspace";
      const representatives: [string, "ask" | "deny" | "judged" | "none"][] = [
        [`${ws}/.git/**)`, "ask"], // 1
        [`${ws}/.claude/**)`, "none"], // the engine's own check, see below
        [`${ws}/.mcp.json)`, "none"], // likewise
        [`${ws}/.aws/**)`, "ask"], // 2
        [`${ws}/.kube/**)`, "ask"], // 3
        [editRule("**/.env.*", auto), "ask"], // 4, a path the classifier cannot get
        ["Edit(!**/.env.example)", auto ? "ask" : "none"], // 4, a sample let by
        [`${ws}/**/*.pem)`, "deny"], // 5
        [`${ws}/**/credentials*)`, "ask"], // 6, likewise
        ["Bash(cat .env)", "deny"], // 7
        ["Bash(cat .env.local)", "deny"], // 7
        ["Bash(cat .env.local *)", "deny"], // 7
        ["Bash(cat .env*)", "judged"], // 7, a sample file
        ["Bash(cat *.env.qa*)", auto ? "ask" : "none"], // 7, no sample
        ["Bash(cat *.env.example.*)", auto ? "ask" : "none"], // 7, nor this
        ["Read(//tenant/workspace/**/.env)", "deny"], // 7
        ["Read(//tenant/workspace/**/.env.*.local)", "deny"], // 7
        ["Read(//tenant/workspace/**/*.key)", "deny"], // 7
        ["Bash(git *show*:.npmrc*)", "deny"], // 8
        ["Bash(git add *credentials*)", "deny"], // 9
        ["Bash(sed -i*)", "judged"], // 10
        ["Bash(git -C*)", "judged"], // 11
        ["Bash(git * --global*)", "deny"], // 12
        ["Bash(git format-patch*)", "judged"], // 13
        ["Bash(git add --force*)", "judged"], // 14
        ["Bash(gh auth *)", "deny"], // 15
        ["Bash(rm /*)", "judged"], // 16
        ["Bash(cp *.key*)", "deny"], // 17
        ["Bash(rg *--hidden*)", "judged"], // 18
        ["Bash(pytest /*)", "judged"], // 19
        ["Bash(bash -*c *)", "deny"], // a wrapped shell
        ["Bash(sh)", "deny"], // a shell fed from a pipe
        ["Bash(git -* -c*)", "deny"], // 12, after another global option
      ];
      for (const [rule, where] of representatives) {
        const wanted = where === "judged" ? (auto ? undefined : "ask") : where;
        expect(deny.includes(rule)).toBe(wanted === "deny");
        expect(ask.includes(rule)).toBe(wanted === "ask");
      }
      // A sample file is read with the Read tool unasked: no Read rule names it.
      expect(
        [...ask, ...deny, ...allow].filter((r) => /^Read.*\.example/.test(r)),
      ).toEqual([]);
      const covers = (rule: string, text: string) =>
        new RegExp(
          `^${rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
        ).test(text);
      // Every line that asks outside auto still does for a listed name.
      if (auto) {
        const askRules = ask
          .filter((rule) => rule.startsWith("Bash("))
          .map((rule) => rule.slice("Bash(".length, -1));
        for (const pattern of workspaceAskPatterns()) {
          if (!pattern.includes(".env*")) continue;
          for (const name of stillAsked) {
            // The shortest line the pattern takes: nothing for each star.
            const line = pattern
              .replace(".env*", () => name)
              .replaceAll("*", "");
            const start = line.slice(0, line.length - name.length);
            expect([
              line,
              askRules.some((rule) => {
                const at = rule.indexOf(name);
                const before = rule.slice(0, at);
                return (
                  at >= 0 &&
                  rule.endsWith(`${name}*`) &&
                  new RegExp(
                    `^${before.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
                  ).test(start)
                );
              }),
            ]).toEqual([line, true]);
          }
        }
      }
      // The engine is only tried with about this many rules, and a person's
      // own come on top: list a name once for a command, not for each start.
      expect(allow.length + ask.length + deny.length).toBeLessThan(10_000);
      // Nor, in auto, does a shell rule: the classifier has it.
      for (const sample of samples) {
        for (const line of [`cat ${sample}`, `git add ${sample} a.md`]) {
          expect([
            line,
            ask.some((rule) => covers(rule, `Bash(${line})`)),
          ]).toEqual([line, !auto]);
        }
      }
      // Nor does a refusal cover one by a wider pattern.
      for (const sample of [
        ".env.example",
        ".env.local.example",
        ".env.staging.local.example",
        ".env.qa",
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

  // A write under .claude/ or to .mcp.json is left to the engine: it asks a
  // person outside auto and hands the call to its classifier in auto. Every
  // other kept path stays a rule of ours in both modes; the examples that
  // need a card in auto (quickstart, e2e, kind, conformance) write under
  // .kube/.
  test("no file rule names .claude/ or .mcp.json in any mode; every other kept edit path is still one", () => {
    expect(WORKSPACE_POLICY.sensitiveEditPaths).toEqual([
      ".git/**",
      ".aws/**",
      ".ssh/**",
      ".docker/**",
      ".kube/**",
      "**/.env",
      "**/.env.*",
      "**/.npmrc",
      "**/.yarnrc.yml",
      "**/.pypirc",
      "**/.netrc",
      "**/*.pem",
      "**/*.key",
      "**/*.p12",
      "**/*.pfx",
      "**/*.keystore",
      "**/id_rsa*",
      "**/id_ecdsa*",
      "**/id_ed25519*",
      "**/credentials*",
      "**/service-account*.json",
    ]);
    for (const auto of [false, true]) {
      const { allow, ask, deny } = workspaceRules(base.cwd, { auto });
      // The shell's file commands that name .claude (group 16) are unchanged.
      expect(
        [...allow, ...ask, ...deny].filter(
          (rule) =>
            !rule.startsWith("Bash(") && /\.claude|\.mcp\.json/.test(rule),
        ),
      ).toEqual([]);
      for (const path of WORKSPACE_POLICY.sensitiveEditPaths) {
        const rule = editRule(path, auto);
        const refused = WORKSPACE_POLICY.refused.editPaths.includes(path);
        expect([path, deny.includes(rule), ask.includes(rule)]).toEqual([
          path,
          refused,
          !refused,
        ]);
      }
      expect(ask).toContain("Edit(//tenant/workspace/.kube/**)");
    }
  });

  test("every mode but plan and auto gets the same workspace rules; auto narrows the shell and adds its classifier's", () => {
    expect(modeSettings({ ...base, permissionMode: "plan" })).toEqual({});
    const workspace = modeSettings({ ...base, permissionMode: "default" });
    const auto = { permissions: workspaceRules(base.cwd, { auto: true }) };
    expect(auto).not.toEqual(workspace);
    expect(modeSettings({ ...base, permissionMode: "auto" })).toEqual({
      ...auto,
      autoMode: PLATFORM_AUTO_MODE,
    });
    expect(
      modeSettings({ ...base, permissionMode: "auto", trusted: true }),
    ).toEqual({ ...auto, autoMode: TRUSTED_PLATFORM_AUTO_MODE });
    for (const permissionMode of [
      undefined,
      "default",
      "acceptEdits",
      "dontAsk",
      "bypassPermissions",
    ]) {
      const settings = modeSettings({ ...base, permissionMode });
      expect(settings).toEqual(workspace);
      expect(settings).not.toHaveProperty("autoMode");
    }
  });

  test("the platform's tools are exact allow rules after the workspace's, in every mode but plan; ask and deny stay as they were", () => {
    const PUSH = "mcp__github__request_push";
    const READ = "mcp__conversation__read_thread";
    const allowedTools = [PUSH, READ, "mcp__github__*", PUSH];
    expect(
      modeSettings({ ...base, permissionMode: "plan", allowedTools }),
    ).toEqual({});
    for (const permissionMode of [
      undefined,
      "default",
      "acceptEdits",
      "dontAsk",
      "bypassPermissions",
      "auto",
    ]) {
      const auto = permissionMode === "auto";
      const workspace = workspaceRules(base.cwd, { auto });
      const { permissions } = modeSettings({
        ...base,
        permissionMode,
        allowedTools,
      }) as { permissions: typeof workspace };
      expect(permissions).toEqual({
        ...workspace,
        allow: [...workspace.allow, PUSH, READ],
      });
      // No rule of the engine's syntax that reaches past a name.
      for (const rule of permissions.allow.filter((r) =>
        r.startsWith("mcp__"),
      )) {
        expect(rule).toMatch(
          /^mcp__[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*__[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*$/,
        );
      }
    }
  });
});
