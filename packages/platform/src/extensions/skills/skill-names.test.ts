import { describe, expect, test } from "bun:test";
import { registeredSkillNameSchema } from "@werft-ai/contracts";
import {
  pluginSlugOf,
  skillDirectoryOf,
  skillNameOf,
  sourceKeyOf,
  sourceNamesFor,
} from "./skill-names.ts";

describe("the key two sources are compared by", () => {
  test("NFC, lowered, each run outside a-z0-9 one hyphen, none at the ends, cut to 63", () => {
    expect(sourceKeyOf("Skills")).toBe(sourceKeyOf("skills"));
    expect(sourceKeyOf("--Acme__Skills..v2--")).toBe("acme-skills-v2");
    expect(sourceKeyOf("caf\u{e9}")).toBe(sourceKeyOf("cafe\u{301}"));
    expect(sourceKeyOf("a".repeat(70))).toBe(sourceKeyOf("a".repeat(63)));
    expect(sourceKeyOf("a b+c")).toBe("a-b-c");
  });

  test("every source name it offers is its own key", () => {
    for (const repository of [
      "anthropics/skills",
      "Acme/Skills_Repo.v2",
      "acme/.github",
      `acme/${"a".repeat(80)}`,
    ]) {
      for (const source of sourceNamesFor(repository)) {
        expect(sourceKeyOf(source)).toBe(source);
      }
    }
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
