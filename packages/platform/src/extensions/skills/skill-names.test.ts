import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  type GitHubRepositoryId,
  registeredSkillNameSchema,
  skillNameSchema,
} from "@werft-ai/contracts";
import {
  pluginNameApart,
  pluginNamesApart,
  pluginSlugOf,
  skillDirectoryOf,
  skillNameOf,
  sourceKeyOf,
  sourceNamesFor,
} from "./skill-names.ts";

describe("the key two sources are compared by", () => {
  test("NFC, lowered, each run outside a-z0-9 one hyphen, none at the ends, cut to 63", () => {
    expect(sourceKeyOf("Skills")).toBe(sourceKeyOf("skills"));
    expect<string>(sourceKeyOf("--Acme__Skills..v2--")).toBe("acme-skills-v2");
    expect(sourceKeyOf("caf\u{e9}")).toBe(sourceKeyOf("cafe\u{301}"));
    expect(sourceKeyOf("a".repeat(70))).toBe(sourceKeyOf("a".repeat(63)));
    expect<string>(sourceKeyOf("a b+c")).toBe("a-b-c");
  });

  test("a source name cut on a hyphen keeps it, and its key does not, so both sides are compared by key", () => {
    const [cut] = sourceNamesFor(`acme/${"a".repeat(62)}-tail`);
    expect(cut).toBe(`${"a".repeat(62)}-`);
    expect(sourceKeyOf(cut ?? "")).toBe(sourceKeyOf("a".repeat(62)));
  });
});

describe("the source names a repository may take", () => {
  test("its name, then <owner>-<name>, lowered with dots and underscores as hyphens", () => {
    expect(sourceNamesFor("anthropics/skills")).toEqual([
      "skills",
      "anthropics-skills",
    ]);
    expect(sourceNamesFor("Acme/Skills_Repo.v2")).toEqual([
      "skills-repo-v2",
      "acme-skills-repo-v2",
    ]);
  });

  test("runs of separators are one hyphen, one that is not a slug is left out, and a long one is cut to 63", () => {
    expect(sourceNamesFor("acme/.github")).toEqual(["github", "acme-github"]);
    expect(sourceNamesFor("acme/_")).toEqual(["acme"]);
    expect(sourceNamesFor(`acme/${"a".repeat(80)}`)).toEqual([
      "a".repeat(63),
      `acme-${"a".repeat(58)}`,
    ]);
  });

  test("every name it offers makes a registered skill name", () => {
    for (const repository of ["anthropics/skills", "Acme/Skills_Repo.v2"]) {
      for (const source of sourceNamesFor(repository)) {
        expect(
          registeredSkillNameSchema.safeParse(skillNameOf(source, "pdf"))
            .success,
        ).toBe(true);
      }
    }
  });
});

describe("a skill name's parts", () => {
  test("a repository skill's plugin is its source and its directory its own name; an upload's are both its name", () => {
    expect([
      pluginSlugOf("skills:pdf"),
      skillDirectoryOf("skills:pdf"),
    ]).toEqual(["skills", "pdf"]);
    expect([pluginSlugOf("pdf"), skillDirectoryOf("pdf")]).toEqual([
      "pdf",
      "pdf",
    ]);
  });
});

describe("plugin names two repositories would give the engine alike", () => {
  const repo = (id: number) => id as GitHubRepositoryId;
  const hex8 = (id: number) =>
    createHash("sha256").update(String(id)).digest("hex").slice(0, 8);

  test("the repository whose source name has the key keeps it; the other is given the key's start and 8 hex of its repository id", () => {
    const pins = [
      { name: "y:x", slug: "x", source: repo(11) },
      { name: "x:x", slug: "x", source: repo(22) },
    ];
    expect([...pluginNamesApart(pins)]).toEqual([["y:x", `x-${hex8(11)}`]]);
    expect([...pluginNamesApart([...pins].reverse())]).toEqual([
      ["y:x", `x-${hex8(11)}`],
    ]);
  });

  test("plugin names alike only by key are apart too; with no source name of that key the lowest repository id keeps it", () => {
    expect([
      ...pluginNamesApart([
        { name: "a:x", slug: "x", source: repo(30) },
        { name: "b:x", slug: "X", source: repo(20) },
        { name: "c:x", slug: "x-", source: repo(40) },
      ]),
    ]).toEqual([
      ["a:x", `x-${hex8(30)}`],
      ["c:x", `x-${hex8(40)}`],
    ]);
  });

  test("one repository's versions, and uploads, are never renamed", () => {
    expect(
      pluginNamesApart([
        { name: "x:a", slug: "x", source: repo(7) },
        { name: "x:b", slug: "x", source: repo(7) },
        { name: "x", slug: "x", source: null },
      ]).size,
    ).toBe(0);
  });

  test("a renamed plugin is a plugin name the claim carries: the start is cut so the whole fits in 63, with no hyphen before the one it adds", () => {
    const long = pluginNameApart("A".repeat(80), repo(5));
    expect(long).toBe(`${"a".repeat(54)}-${hex8(5)}`);
    expect(skillNameSchema.safeParse(long).success).toBe(true);
    expect(pluginNameApart(`${"a".repeat(53)}-b`, repo(5))).toBe(
      `${"a".repeat(53)}-${hex8(5)}`,
    );
  });
});
