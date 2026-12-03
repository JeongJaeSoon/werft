import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { GitHubRepositoryId } from "@werft-ai/contracts";
import {
  type ExtensionMode,
  type ExtensionRef,
  resolveExtensions,
  type ScopeEntry,
} from "./resolve.ts";

function ref(
  name: string,
  digestChar: string,
  opts: { scripts?: boolean; skills?: string[] } = {},
): ExtensionRef {
  return {
    bundleId: `id-${name}-${digestChar}`,
    name,
    digest: digestChar.repeat(64),
    manifest: {
      schema: 1,
      slug: name,
      skills: (opts.skills ?? ["review"]).map((skill) => ({
        name: skill,
        has_scripts: opts.scripts === true,
      })),
    },
  };
}

const entry = (mode: ExtensionMode, r: ExtensionRef): ScopeEntry => ({
  mode,
  ref: r,
});

const CLAUDE_SKILLS = { tool: "Skill", names: "bundle_qualified" } as const;
const CODEX_SKILLS = { tool: null, names: "skill_only" } as const;

const base = {
  skills: CLAUDE_SKILLS,
  tools: ["Read", "Skill"],
} as const;

function refusalOf(result: ReturnType<typeof resolveExtensions>) {
  if (result.ok) throw new Error("expected a refusal");
  return result.refusal;
}

describe("resolveExtensions: scope rules", () => {
  test("a required bundle is applied at the scope that required it", () => {
    const result = resolveExtensions({
      ...base,
      scopes: { workspace: [entry("required", ref("lint", "a"))] },
    });
    expect(result).toEqual({
      ok: true,
      extensions: [
        {
          bundleId: "id-lint-a",
          name: "lint",
          digest: "a".repeat(64),
          scope: "workspace",
        },
      ],
    });
  });

  test("an inner scope cannot drop a required bundle", () => {
    const result = resolveExtensions({
      ...base,
      scopes: {
        workspace: [entry("required", ref("lint", "a"))],
        agent: [entry("forbidden", ref("lint", "a"))],
      },
    });
    expect(refusalOf(result).code).toBe("required_removed");
  });

  test("an inner scope cannot swap a required bundle for another version", () => {
    const result = resolveExtensions({
      ...base,
      scopes: {
        workspace: [entry("required", ref("lint", "a"))],
        agent: [entry("required", ref("lint", "b"))],
      },
    });
    expect(refusalOf(result).code).toBe("required_replaced");
  });

  test("an inner scope cannot revive a forbidden name", () => {
    const result = resolveExtensions({
      ...base,
      scopes: {
        workspace: [entry("forbidden", ref("lint", "a"))],
        agent: [entry("required", ref("lint", "b"))],
      },
    });
    expect(refusalOf(result).code).toBe("forbidden_revived");
  });
});

describe("resolveExtensions: name collisions", () => {
  test("two versions of one name in one scope are refused", () => {
    const result = resolveExtensions({
      ...base,
      scopes: {
        agent: [
          entry("required", ref("lint", "a")),
          entry("required", ref("lint", "b")),
        ],
      },
    });
    expect(refusalOf(result).code).toBe("skill_name_collision");
  });

  test("the same skill name in two bundles does not collide: the engine namespaces by bundle", () => {
    const result = resolveExtensions({
      ...base,
      scopes: {
        workspace: [
          entry("required", ref("lint", "a")),
          entry("required", ref("docs", "b")),
        ],
      },
    });
    expect(result.ok && result.extensions.map((e) => e.name)).toEqual([
      "docs",
      "lint",
    ]);
  });

  test("an engine that shows skills by their own name sees the same skill of two bundles as one name", () => {
    const result = resolveExtensions({
      ...base,
      skills: CODEX_SKILLS,
      scopes: {
        workspace: [
          entry("required", ref("lint", "a")),
          entry("required", ref("docs", "b")),
        ],
      },
    });
    expect(refusalOf(result)).toEqual({
      code: "skill_name_collision",
      name: "docs",
      message: `"lint" and "docs" both give the engine a skill named "review"`,
    });
  });

  test("a bundle-qualified engine name is the bundle's slug, not its registered name", () => {
    const renamed = (name: string, digestChar: string, slug: string) => {
      const r = ref(name, digestChar);
      return { ...r, manifest: { ...r.manifest, slug } };
    };
    const result = resolveExtensions({
      ...base,
      scopes: {
        workspace: [
          entry("required", renamed("lint", "a", "shared")),
          entry("required", renamed("docs", "b", "shared")),
        ],
      },
    });
    expect(refusalOf(result).message).toBe(
      `"lint" and "docs" both give the engine a skill named "shared:review"`,
    );
  });
});

describe("resolveExtensions: what the release can run", () => {
  const scripted = {
    agent: [entry("required", ref("tools", "a", { scripts: true }))],
  };

  test("a bundle with skills is refused where the release's tools do not list Skill", () => {
    const scopes = { agent: [entry("required", ref("lint", "a"))] };
    const refused = resolveExtensions({ ...base, tools: ["Read"], scopes });
    expect(refusalOf(refused).code).toBe("skill_tool_not_allowed");
    expect(refusalOf(refused).name).toBe("lint");
    expect(resolveExtensions({ ...base, scopes }).ok).toBe(true);
    expect(resolveExtensions({ ...base, tools: [], scopes: {} })).toEqual({
      ok: true,
      extensions: [],
    });
  });

  test("the tool a bundle's skills need is the one the runtime's descriptor names", () => {
    const scopes = { agent: [entry("required", ref("lint", "a"))] };
    const named = { tool: "UseSkill", names: "bundle_qualified" } as const;
    const refused = resolveExtensions({ ...base, skills: named, scopes });
    expect(refusalOf(refused).message).toContain(`"UseSkill" tool`);
    expect(
      resolveExtensions({ ...base, skills: named, tools: ["UseSkill"], scopes })
        .ok,
    ).toBe(true);
    // An engine that takes skills without a tool needs none listed.
    expect(
      resolveExtensions({ ...base, skills: CODEX_SKILLS, tools: [], scopes })
        .ok,
    ).toBe(true);
  });

  test("a bundle with skills is refused where the runtime offers none", () => {
    const result = resolveExtensions({
      ...base,
      skills: null,
      scopes: { agent: [entry("required", ref("lint", "a"))] },
    });
    expect(refusalOf(result).code).toBe("feature_unsupported");
  });

  test("a bundle without skills needs no runtime feature", () => {
    const result = resolveExtensions({
      ...base,
      skills: null,
      scopes: { agent: [entry("required", ref("empty", "a", { skills: [] }))] },
    });
    expect(result.ok).toBe(true);
  });

  // The review that approved the bundle is what lets its scripts run; the
  // release's permission mode does not decide it.
  test("a scripted bundle resolves, whatever mode the release runs", () => {
    const result = resolveExtensions({ ...base, scopes: scripted });
    expect(result.ok).toBe(true);
  });
});

describe("resolveExtensions: two repositories' plugin names alike", () => {
  const read = (name: string, digestChar: string, source: number | null) => ({
    ...ref(name, digestChar, { skills: ["x"] }),
    manifest: {
      ...ref(name, digestChar, { skills: ["x"] }).manifest,
      slug: "x",
    },
    source: source as GitHubRepositoryId | null,
  });

  test("the engine is given the second repository's under its renamed name, so both skills are offered", () => {
    const result = resolveExtensions({
      ...base,
      scopes: {
        workspace: [
          entry("required", read("y:x", "a", 11)),
          entry("required", read("x:x", "b", 22)),
        ],
      },
    });
    expect(result).toEqual({
      ok: true,
      extensions: [
        {
          bundleId: "id-x:x-b",
          name: "x:x",
          digest: "b".repeat(64),
          scope: "workspace",
        },
        {
          bundleId: "id-y:x-a",
          name: "y:x",
          digest: "a".repeat(64),
          scope: "workspace",
          pluginName: `x-${createHash("sha256").update("11").digest("hex").slice(0, 8)}`,
        },
      ],
    });
  });

  test("with no repository to tell them apart, as for uploads, the names still collide", () => {
    const result = resolveExtensions({
      ...base,
      scopes: {
        workspace: [
          entry("required", read("y:x", "a", null)),
          entry("required", read("x:x", "b", 22)),
        ],
      },
    });
    expect(refusalOf(result).code).toBe("skill_name_collision");
  });
});
