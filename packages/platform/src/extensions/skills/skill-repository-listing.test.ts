import { describe, expect, test } from "bun:test";
import {
  ANTHROPIC_SKILLS_LISTED,
  ANTHROPIC_SKILLS_PLUGINS,
  ANTHROPIC_SKILLS_UNLISTED,
  anthropicSkillsFolders,
  anthropicSkillsMarketplace,
  MARKETPLACE_REFUSALS,
  marketplaceJson,
} from "@werft-ai/testkit/skill-marketplace-fixtures";
import type {
  GitHubRepositoryTree,
  GitHubTreeEntry,
} from "./skill-github-reader.ts";
import {
  listSkillRepository,
  MARKETPLACE_FILE,
  repositoryPath,
  repositoryRootFiles,
  SKILL_REPOSITORY_LIMITS,
} from "./skill-repository-listing.ts";

const encoder = new TextEncoder();
const skillFile = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: What ${name} does.\n${extra}---\nBody.\n`;

/**
 * A tree built the way GitHub lists one: every directory as a `tree` entry
 * and every file as a `blob`, each blob's sha standing for its content.
 */
function treeOf(
  files: Record<
    string,
    | string
    | {
        mode?: string;
        type?: "blob" | "commit";
        size?: number;
        text?: string;
        bytes?: Uint8Array;
      }
  >,
) {
  const contents = new Map<string, Uint8Array>();
  const entries: GitHubTreeEntry[] = [];
  const dirs = new Set<string>();
  let next = 0;
  for (const [path, value] of Object.entries(files)) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++)
      dirs.add(parts.slice(0, i).join("/"));
    const file = typeof value === "string" ? { text: value } : value;
    const bytes = file.bytes ?? encoder.encode(file.text ?? "");
    next += 1;
    const sha = next.toString(16).padStart(40, "0");
    contents.set(sha, bytes);
    entries.push({
      path,
      mode: file.mode ?? "100644",
      type: file.type ?? "blob",
      sha,
      size: file.size ?? bytes.byteLength,
    });
  }
  for (const dir of dirs) {
    entries.push({
      path: dir,
      mode: "040000",
      type: "tree",
      sha: `tree:${dir}`,
      size: 0,
    });
  }
  const tree: GitHubRepositoryTree = {
    sha: "tree:",
    entries,
    truncated: false,
  };
  const asked: string[][] = [];
  const readBlobs = async (shas: string[]) => {
    asked.push(shas);
    return new Map(
      shas.flatMap((sha) => {
        const bytes = contents.get(sha);
        return bytes === undefined ? [] : [[sha, bytes] as const];
      }),
    );
  };
  const shaOf = (path: string) =>
    entries.find((entry) => entry.path === path)?.sha ?? "";
  return { tree, readBlobs, asked, shaOf, contents };
}

async function listed(files: Parameters<typeof treeOf>[0]) {
  const built = treeOf(files);
  const listing = await listSkillRepository(built.tree, built.readBlobs);
  if (listing.kind !== "listed") throw new Error(`listing ${listing.kind}`);
  return { ...built, entries: listing.entries };
}

describe("listing a skill repository", () => {
  test("every directory holding a SKILL.md is one entry, read by its frontmatter", async () => {
    const { entries, asked, shaOf } = await listed({
      "README.md": "top\n",
      LICENSE: "terms\n",
      "skills/pdf/SKILL.md": skillFile("pdf", "license: Apache-2.0\n"),
      "skills/pdf/scripts/fill.py": { mode: "100755", text: "print(1)\n" },
      "skills/notes/SKILL.md": skillFile("notes"),
      "skills/notes/reference.md": "ref\n",
      "docs/guide.md": "not a skill\n",
    });
    expect(entries).toEqual([
      {
        path: "skills/notes",
        name: "notes",
        description: "What notes does.",
        license: null,
        treeSha: "tree:skills/notes",
        fileCount: 2,
        totalBytes: skillFile("notes").length + 4,
        hasScripts: false,
        issues: [],
      },
      {
        path: "skills/pdf",
        name: "pdf",
        description: "What pdf does.",
        license: "Apache-2.0",
        treeSha: "tree:skills/pdf",
        fileCount: 2,
        totalBytes: skillFile("pdf", "license: Apache-2.0\n").length + 9,
        hasScripts: true,
        issues: [],
      },
    ]);
    // Only the SKILL.md files are fetched, in one call.
    expect(asked).toEqual([
      [shaOf("skills/pdf/SKILL.md"), shaOf("skills/notes/SKILL.md")],
    ]);
  });

  test("an executable bit alone makes scripts, even on a document's extension", async () => {
    const { entries } = await listed({
      "skills/run/SKILL.md": skillFile("run"),
      "skills/run/start.md": { mode: "100755", text: "#!/bin/sh\n" },
      "skills/docs/SKILL.md": skillFile("docs"),
      "skills/docs/guide.md": "plain\n",
    });
    expect(
      entries.map(({ path, hasScripts }) => ({ path, hasScripts })),
    ).toEqual([
      { path: "skills/docs", hasScripts: false },
      { path: "skills/run", hasScripts: true },
    ]);
  });

  test("a SKILL.md at the root is the whole repository, under the root tree", async () => {
    const { entries } = await listed({
      "SKILL.md": skillFile("solo"),
      "notes.md": "n\n",
    });
    expect(entries).toMatchObject([
      { path: "", name: "solo", treeSha: "tree:", fileCount: 2, issues: [] },
    ]);
  });

  test("a block scalar description is read as an upload reads it", async () => {
    const { entries } = await listed({
      "skills/guide/SKILL.md":
        "---\nname: guide\ndescription: >\n  Folded over\n  two lines.\n---\nBody.\n",
    });
    expect(entries[0]).toMatchObject({
      name: "guide",
      description: "Folded over two lines.\n",
      issues: [],
    });
  });

  test("a symlink is refused by its mode and never fetched, the SKILL.md itself included", async () => {
    const { entries, asked, shaOf } = await listed({
      "skills/linked/SKILL.md": skillFile("linked"),
      "skills/linked/data.md": { mode: "120000", text: "../../secret" },
      "skills/alias/SKILL.md": { mode: "120000", text: "../linked/SKILL.md" },
    });
    expect(entries).toMatchObject([
      {
        path: "skills/alias",
        name: null,
        issues: [
          {
            path: "SKILL.md",
            code: "unsupported_entry_kind",
            message: "A symlink entry is not allowed.",
          },
        ],
      },
      {
        path: "skills/linked",
        name: "linked",
        issues: [{ path: "data.md", code: "unsupported_entry_kind" }],
      },
    ]);
    expect(asked).toEqual([[shaOf("skills/linked/SKILL.md")]]);
  });

  test("a submodule, a denied path, an engine manifest and a nested SKILL.md are refused on the tree", async () => {
    const { entries } = await listed({
      "a/SKILL.md": skillFile("a"),
      "a/vendor": { mode: "160000", type: "commit" },
      "b/SKILL.md": skillFile("b"),
      "b/hooks/run.sh": "x\n",
      "b/.mcp.json": "{}\n",
      "c/SKILL.md": skillFile("c"),
      "c/.claude-plugin/plugin.json": "{}\n",
      "d/SKILL.md": skillFile("d"),
      "d/inner/SKILL.md": skillFile("inner"),
    });
    const issues = Object.fromEntries(
      entries.map((entry) => [
        entry.path,
        entry.issues.map((issue) => `${issue.path} ${issue.code}`),
      ]),
    );
    expect(issues).toEqual({
      a: ["vendor unsupported_entry_kind"],
      b: ["hooks/run.sh denied_path", ".mcp.json denied_path"],
      c: [".claude-plugin/plugin.json engine_manifest"],
      d: ["inner/SKILL.md multiple_skills"],
      "d/inner": [],
    });
  });

  test("a root skill holds every file, a skill below it its own, and a sibling whose name starts the same none of the other's", async () => {
    const { entries } = await listed({
      "SKILL.md": skillFile("root"),
      "notes.md": "n\n",
      "a/SKILL.md": skillFile("a"),
      "a/x/deep.md": "d\n",
      "ab/SKILL.md": skillFile("ab"),
    });
    expect(
      entries.map((entry) => [entry.path, entry.fileCount, entry.totalBytes]),
    ).toEqual([
      [
        "",
        5,
        skillFile("root").length +
          skillFile("a").length +
          skillFile("ab").length +
          4,
      ],
      ["a", 2, skillFile("a").length + 2],
      ["ab", 1, skillFile("ab").length],
    ]);
  });

  test("20,000 skills are listed whole, each SKILL.md read once", async () => {
    const files: Record<string, string> = {};
    for (let n = 0; n < 20_000; n += 1) {
      files[`s${n}/SKILL.md`] = skillFile(`s${n}`);
      files[`s${n}/ref.md`] = "r\n";
    }
    const built = treeOf(files);
    const started = performance.now();
    const listing = await listSkillRepository(built.tree, built.readBlobs);
    const ms = performance.now() - started;
    if (listing.kind !== "listed") throw new Error(`listing ${listing.kind}`);
    expect(listing.entries).toHaveLength(20_000);
    expect(
      listing.entries.filter(
        (entry) => entry.fileCount === 2 && entry.issues.length === 0,
      ),
    ).toHaveLength(20_000);
    expect(built.asked.map((shas) => shas.length)).toEqual([20_000]);
    expect(new Set(built.asked[0]).size).toBe(20_000);
    // A pass of the whole tree per skill took seconds here.
    expect(ms).toBeLessThan(1_000);
  });

  test("the skill limits are judged on the tree's sizes", async () => {
    const big = treeOf({
      "s/SKILL.md": skillFile("s"),
      "s/a.md": { size: 600 },
      "s/b.md": { size: 300 },
      "s/c.md": { size: 300 },
    });
    const listing = await listSkillRepository(big.tree, big.readBlobs, {
      maxFiles: 4,
      maxFileBytes: 512,
      maxTotalBytes: 1024,
    });
    if (listing.kind !== "listed") throw new Error(listing.kind);
    expect(
      listing.entries[0]?.issues.map((issue) => `${issue.path} ${issue.code}`),
    ).toEqual(["a.md file_too_large", " too_many_files", " bundle_too_large"]);
    expect(listing.entries[0]?.name).toBe("s");
  });

  test("a SKILL.md past 64 KiB is not fetched and its directory cannot be switched on", async () => {
    const { entries, asked } = await listed({
      "huge/SKILL.md": { size: SKILL_REPOSITORY_LIMITS.maxSkillFileBytes + 1 },
      "edge/SKILL.md": skillFile("edge").padEnd(
        SKILL_REPOSITORY_LIMITS.maxSkillFileBytes,
        "x",
      ),
    });
    expect(entries).toMatchObject([
      { path: "edge", name: "edge", issues: [] },
      {
        path: "huge",
        name: null,
        description: null,
        issues: [{ path: "SKILL.md", code: "file_too_large" }],
      },
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(1);
  });

  test("a SKILL.md that cannot be parsed, or names nothing usable, keeps its reasons", async () => {
    const { entries } = await listed({
      "a/SKILL.md": "no frontmatter\n",
      "b/SKILL.md": "---\nname: Not A Name\ndescription: d\n---\n",
      "c/SKILL.md": "---\nname: c\ndescription: d\nallowed-tools: Bash\n---\n",
      "d/SKILL.md": "---\nname: d\ndescription: d\n---\nRun !`id`.\n",
    });
    expect(
      entries.map((entry) => [
        entry.path,
        entry.name,
        entry.issues.map((issue) => issue.code),
      ]),
    ).toEqual([
      ["a", null, ["bad_frontmatter"]],
      ["b", null, ["bad_frontmatter"]],
      ["c", "c", ["disallowed_frontmatter_key"]],
      ["d", "d", ["dynamic_context"]],
    ]);
  });

  test("a blob GitHub does not answer leaves the directory unreadable", async () => {
    const built = treeOf({ "a/SKILL.md": skillFile("a") });
    const listing = await listSkillRepository(
      built.tree,
      async () => new Map(),
    );
    if (listing.kind !== "listed") throw new Error(listing.kind);
    expect(listing.entries[0]).toMatchObject({
      name: null,
      issues: [{ path: "SKILL.md", code: "missing_skill_file" }],
    });
  });

  test("a blob that is not the size the tree gave is not read", async () => {
    const { entries } = await listed({
      "a/SKILL.md": { size: 10, text: skillFile("a") },
    });
    expect(entries[0]).toMatchObject({
      name: null,
      issues: [{ path: "SKILL.md", code: "missing_skill_file" }],
    });
  });

  test("a NUL in a value, or in a line an issue quotes, is not kept", async () => {
    const { entries } = await listed({
      "a/SKILL.md": "---\nname: a\ndescription: a\0b\n---\nBody.\n",
      "b/SKILL.md": skillFile("b", "license: MIT\0\n"),
      "c/SKILL.md": skillFile("c", "no\0key\n"),
    });
    expect(entries).toMatchObject([
      {
        name: "a",
        description: null,
        issues: [
          {
            path: "SKILL.md",
            code: "bad_frontmatter",
            message: '"description" holds a NUL character.',
          },
        ],
      },
      { name: "b", license: null, issues: [{ code: "bad_frontmatter" }] },
      { name: "c", issues: [{ code: "bad_frontmatter" }] },
    ]);
    expect(JSON.stringify(entries)).not.toContain("\\u0000");
  });

  test("a lone surrogate, in a value or cut into an issue's text, is replaced", async () => {
    const { entries } = await listed({
      "a/SKILL.md": '---\nname: a\ndescription: "a\\ud800b"\n---\nBody.\n',
      // The line an issue quotes is cut at 60 units, inside the pair.
      "b/SKILL.md": skillFile("b", `${"x".repeat(59)}😀 tail\n`),
    });
    expect(entries[0]).toMatchObject({ description: "a\u{FFFD}b", issues: [] });
    expect(entries[1]?.issues).toHaveLength(1);
    expect(
      entries.flatMap((entry) => entry.issues).map(({ message }) => message),
    ).not.toContainEqual(expect.stringMatching(/\p{Cs}/u));
  });

  test("the same name in two directories is listed twice", async () => {
    const { entries } = await listed({
      "one/SKILL.md": skillFile("same"),
      "two/SKILL.md": skillFile("same"),
    });
    expect(entries.map((entry) => entry.name)).toEqual(["same", "same"]);
  });

  test("a repository with no SKILL.md lists nothing and fetches nothing", async () => {
    const { entries, asked } = await listed({ "README.md": "x\n" });
    expect(entries).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("a repository past what a listing reads", () => {
  test("a skill directory's path is at most 1024 bytes; past it nothing is read", async () => {
    const at = (bytes: number) => ({
      [`${"p".repeat(bytes)}/SKILL.md`]: skillFile("a"),
    });
    expect(
      (await listed(at(SKILL_REPOSITORY_LIMITS.maxPathBytes))).entries,
    ).toHaveLength(1);
    const past = treeOf(at(SKILL_REPOSITORY_LIMITS.maxPathBytes + 1));
    expect(await listSkillRepository(past.tree, past.readBlobs)).toMatchObject({
      kind: "refused",
      issues: [{ code: "path_too_long" }],
    });
    expect(past.asked).toEqual([]);
    // Bytes, not characters, across several directories.
    const deep = (last: number) => ({
      [`${"가".repeat(170)}/${"나".repeat(170)}/${"p".repeat(last)}/SKILL.md`]:
        skillFile("a"),
    });
    expect((await listed(deep(2))).entries).toHaveLength(1);
    const over = treeOf(deep(3));
    expect((await listSkillRepository(over.tree, over.readBlobs)).kind).toBe(
      "refused",
    );
  });

  test("a tree GitHub cut short is refused before any content is read", async () => {
    const built = treeOf({ "a/SKILL.md": skillFile("a") });
    expect(
      await listSkillRepository(
        { ...built.tree, truncated: true },
        built.readBlobs,
      ),
    ).toMatchObject({ kind: "refused", issues: [{ code: "tree_truncated" }] });
    expect(built.asked).toEqual([]);
  });

  test("skill directories are not counted: a repository of 250 lists them all", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 250 }, (_, i) => [
        `s${i}/SKILL.md`,
        skillFile(`s${i}`),
      ]),
    );
    const all = await listed(files);
    expect(all.entries).toHaveLength(250);
  });

  test("SKILL.md files past 4 MiB together refuse the repository, counting only the ones it would fetch", async () => {
    const each = SKILL_REPOSITORY_LIMITS.maxSkillFileBytes;
    const fits = SKILL_REPOSITORY_LIMITS.maxListingBytes / each;
    const files = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          `s${i}/SKILL.md`,
          { size: each, text: skillFile(`s${i}`) },
        ]),
      );
    const most = await listed({
      ...files(fits),
      // Too large to fetch, so not counted.
      "huge/SKILL.md": { size: each + 1 },
    });
    expect(most.entries).toHaveLength(fits + 1);
    const over = treeOf(files(fits + 1));
    expect(await listSkillRepository(over.tree, over.readBlobs)).toMatchObject({
      kind: "refused",
      issues: [{ code: "listing_too_large" }],
    });
    expect(over.asked).toEqual([]);
  });

  test("other work gets its turn between two SKILL.md files", async () => {
    const { tree, readBlobs } = treeOf(
      Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [
          `s${i}/SKILL.md`,
          skillFile(`s${i}`),
        ]),
      ),
    );
    let turns = 0;
    let reading = true;
    const turn = () => {
      turns += 1;
      if (reading) setImmediate(turn);
    };
    const listing = await listSkillRepository(tree, (shas) => {
      setImmediate(turn);
      return readBlobs(shas);
    });
    reading = false;
    expect(listing).toMatchObject({ kind: "listed" });
    expect(turns).toBeGreaterThanOrEqual(7);
  });
});

describe("a repository with a marketplace file", () => {
  async function read(files: Parameters<typeof treeOf>[0]) {
    const built = treeOf(files);
    const listing = await listSkillRepository(built.tree, built.readBlobs);
    return { ...built, listing };
  }
  async function listedOnly(files: Parameters<typeof treeOf>[0]) {
    const built = await read(files);
    if (built.listing.kind !== "listed")
      throw new Error(`listing ${built.listing.kind}`);
    return { ...built, ...built.listing };
  }
  async function refusedWith(files: Parameters<typeof treeOf>[0]) {
    const { listing, asked } = await read(files);
    if (listing.kind !== "refused") throw new Error("listing listed");
    return { codes: listing.issues.map((issue) => issue.code), asked };
  }
  /** A repository whose marketplace file is `text`, beside two folder skills. */
  const besideFolders = (
    text:
      | string
      | { mode?: string; text?: string; size?: number; bytes?: Uint8Array },
  ) => ({
    "skills/pdf/SKILL.md": skillFile("pdf"),
    "skills/docx/SKILL.md": skillFile("docx"),
    [MARKETPLACE_FILE]: text,
  });

  test("anthropics/skills lists every path its plugins name, and only those", async () => {
    const files = anthropicSkillsMarketplace();
    const { entries, discovery, plugins, asked, shaOf } =
      await listedOnly(files);
    expect(discovery).toBe("marketplace");
    expect(entries.map((entry) => entry.path)).toEqual(
      [...ANTHROPIC_SKILLS_LISTED].sort(),
    );
    expect(entries.every((entry) => entry.issues.length === 0)).toBe(true);
    expect(entries.find((entry) => entry.path === "skills/pdf")).toMatchObject({
      name: "pdf",
      license: "Apache-2.0",
      treeSha: "tree:skills/pdf",
    });
    expect(plugins).toEqual(
      ANTHROPIC_SKILLS_PLUGINS.map((plugin) => ({
        name: plugin.name,
        external: false,
        paths: plugin.skills.map((skill) => `skills/${skill}`),
      })),
    );
    // The marketplace file first, then only the SKILL.md files it names.
    expect(asked[0]).toEqual([shaOf(MARKETPLACE_FILE)]);
    expect(asked[1]?.length).toBe(ANTHROPIC_SKILLS_LISTED.length);
    for (const path of ANTHROPIC_SKILLS_UNLISTED)
      expect(asked[1]).not.toContain(shaOf(`${path}/SKILL.md`));
  });

  test("without the file, the same repository lists every folder", async () => {
    const { entries, discovery, plugins } = await listedOnly(
      anthropicSkillsFolders(),
    );
    expect(discovery).toBe("folders");
    expect(plugins).toEqual([]);
    expect(entries.map((entry) => entry.path)).toEqual(
      [...ANTHROPIC_SKILLS_LISTED, ...ANTHROPIC_SKILLS_UNLISTED].sort(),
    );
  });

  test("a path two plugins name is one entry, in each plugin's paths", async () => {
    const { entries, plugins } = await listedOnly(
      besideFolders(
        marketplaceJson([
          { name: "a", source: "./", skills: ["./skills/pdf", "skills/pdf/"] },
          { name: "b", source: "./skills", skills: ["./pdf", "./docx"] },
        ]),
      ),
    );
    expect(entries.map((entry) => entry.path)).toEqual([
      "skills/docx",
      "skills/pdf",
    ]);
    expect(plugins).toEqual([
      { name: "a", external: false, paths: ["skills/pdf"] },
      { name: "b", external: false, paths: ["skills/pdf", "skills/docx"] },
    ]);
  });

  test("a plugin without skills names every skills/*/SKILL.md under its source", async () => {
    const { entries, plugins } = await listedOnly({
      "plugins/docs/skills/a/SKILL.md": skillFile("a"),
      "plugins/docs/skills/b/SKILL.md": skillFile("b"),
      "plugins/docs/skills/b/deeper/c/SKILL.md": skillFile("c"),
      "plugins/docs/other/SKILL.md": skillFile("other"),
      "skills/root/SKILL.md": skillFile("root"),
      [MARKETPLACE_FILE]: marketplaceJson([
        { name: "docs", source: "./plugins/docs" },
      ]),
    });
    expect(plugins).toEqual([
      {
        name: "docs",
        external: false,
        paths: ["plugins/docs/skills/a", "plugins/docs/skills/b"],
      },
    ]);
    expect(entries.map((entry) => entry.path)).toEqual([
      "plugins/docs/skills/a",
      "plugins/docs/skills/b",
    ]);
  });

  test("a plugin whose source is not a path names nothing and is kept by name", async () => {
    const { entries, plugins } = await listedOnly(
      MARKETPLACE_REFUSALS.external_source(),
    );
    expect(entries.map((entry) => entry.path)).toEqual(["skills/pdf"]);
    expect(plugins).toEqual([
      { name: "local", external: false, paths: ["skills/pdf"] },
      { name: "elsewhere", external: true, paths: [] },
    ]);
  });

  test("a named path with no SKILL.md is listed and cannot be switched on", async () => {
    const { entries, asked } = await listedOnly(
      MARKETPLACE_REFUSALS.missing_skill_file(),
    );
    expect(
      entries.map(({ path, name, fileCount, issues }) => ({
        path,
        name,
        fileCount,
        codes: issues.map((issue) => issue.code),
      })),
    ).toEqual([
      {
        path: "skills/empty",
        name: null,
        fileCount: 0,
        codes: ["missing_skill_file"],
      },
      {
        path: "skills/gone",
        name: null,
        fileCount: 0,
        codes: ["missing_skill_file"],
      },
      { path: "skills/pdf", name: "pdf", fileCount: 1, codes: [] },
    ]);
    expect(asked[1]?.length).toBe(1);
  });

  test("a symlink or a submodule on the way is never followed", async () => {
    const { entries } = await listedOnly({
      linked: { mode: "120000", text: "skills" },
      vendored: { type: "commit", text: "" },
      "skills/pdf/SKILL.md": skillFile("pdf"),
      "skills/odd/SKILL.md": { mode: "120000", text: "../pdf/SKILL.md" },
      "skills/plain": "a file, not a directory\n",
      [MARKETPLACE_FILE]: marketplaceJson([
        {
          name: "p",
          source: "./",
          skills: [
            "./linked/pdf",
            "./vendored/pdf",
            "./skills/odd",
            "./skills/plain",
            "./skills/pdf",
          ],
        },
      ]),
    });
    expect(
      Object.fromEntries(
        entries.map((entry) => [
          entry.path,
          entry.issues.map((issue) => issue.code),
        ]),
      ),
    ).toEqual({
      "linked/pdf": ["unsupported_entry_kind"],
      "skills/odd": ["unsupported_entry_kind"],
      "skills/pdf": [],
      "skills/plain": ["missing_skill_file"],
      "vendored/pdf": ["unsupported_entry_kind"],
    });
  });

  for (const code of [
    "marketplace_too_large",
    "marketplace_invalid",
    "path_outside_repository",
    "listing_too_large",
  ] as const) {
    test(`${code} refuses the repository, never falling back to its folders`, async () => {
      const { codes } = await refusedWith(MARKETPLACE_REFUSALS[code]());
      expect(codes).toEqual([code]);
    });
  }

  test("a marketplace file past 64 KiB is refused on the tree's size, never fetched", async () => {
    const { codes, asked } = await refusedWith(
      besideFolders({
        text: "{}",
        size: SKILL_REPOSITORY_LIMITS.maxMarketplaceBytes + 1,
      }),
    );
    expect(codes).toEqual(["marketplace_too_large"]);
    expect(asked).toEqual([]);
  });

  test("a marketplace file that cannot be followed refuses the repository", async () => {
    const plugin = { name: "p", source: "./", skills: ["./skills/pdf"] };
    const cases: Array<
      Parameters<typeof besideFolders>[0] | Record<string, unknown>
    > = [
      "not json",
      { bytes: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) },
      { mode: "120000", text: "../elsewhere.json" },
      JSON.stringify([plugin]),
      JSON.stringify({ name: "no plugins" }),
      JSON.stringify({ plugins: { p: plugin } }),
      marketplaceJson(["p"]),
      marketplaceJson([{ ...plugin, name: "" }]),
      marketplaceJson([{ ...plugin, name: 7 }]),
      marketplaceJson([{ ...plugin, name: String.fromCharCode(0) }]),
      marketplaceJson([
        { name: "p", source: { source: "github", repo: "a/b" }, skills: 42 },
      ]),
      { text: '{"plugins":[]}', size: 15 },
      marketplaceJson([
        {
          ...plugin,
          name: "n".repeat(SKILL_REPOSITORY_LIMITS.maxPluginNameLength + 1),
        },
      ]),
      marketplaceJson([{ name: "p", skills: ["./skills/pdf"] }]),
      marketplaceJson([{ ...plugin, source: 3 }]),
      marketplaceJson([{ ...plugin, skills: "./skills/pdf" }]),
      marketplaceJson([{ ...plugin, skills: ["./skills/pdf", 4] }]),
      marketplaceJson([
        { ...plugin, skills: [`./skills/${String.fromCharCode(0xd800)}`] },
      ]),
    ];
    for (const marketplace of cases) {
      const { codes } = await refusedWith(
        besideFolders(marketplace as Parameters<typeof besideFolders>[0]),
      );
      expect({ marketplace, codes }).toEqual({
        marketplace,
        codes: ["marketplace_invalid"],
      });
    }
  });

  test("a marketplace directory that is not a plain directory refuses the repository", async () => {
    for (const files of [
      {
        "skills/pdf/SKILL.md": skillFile("pdf"),
        ".claude-plugin": { mode: "120000", text: "elsewhere" },
      },
      {
        "skills/pdf/SKILL.md": skillFile("pdf"),
        ".claude-plugin": { type: "commit" as const, text: "" },
      },
      {
        "skills/pdf/SKILL.md": skillFile("pdf"),
        [`${MARKETPLACE_FILE}/inner.json`]: "{}",
      },
    ]) {
      expect((await refusedWith(files)).codes).toEqual(["marketplace_invalid"]);
    }
  });

  test("a .claude-plugin directory without the marketplace file, or a plain file of that name, lists folders", async () => {
    for (const beside of [
      { ".claude-plugin/plugin.json": "{}" },
      { ".claude-plugin": "not a directory\n" },
    ]) {
      const { discovery, entries } = await listedOnly({
        "skills/pdf/SKILL.md": skillFile("pdf"),
        ...beside,
      });
      expect(discovery).toBe("folders");
      expect(entries.map((entry) => entry.path)).toEqual(["skills/pdf"]);
    }
  });

  test("plugins and their paths are not counted: 250 plugins naming 1250 paths list", async () => {
    const folders = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [
        `skills/s${i}/SKILL.md`,
        skillFile(`s${i}`),
      ]),
    );
    const { entries, plugins: listed } = await listedOnly({
      ...folders,
      [MARKETPLACE_FILE]: marketplaceJson(
        Array.from({ length: 250 }, (_, i) => ({
          name: `p${i}`,
          source: "./",
          skills: Array.from({ length: 5 }, (_, s) => `skills/s${s}`),
        })),
      ),
    });
    expect(entries).toHaveLength(5);
    expect(listed).toHaveLength(250);
    expect(listed.flatMap((plugin) => plugin.paths)).toHaveLength(1250);
  });

  test("a path that could leave the repository refuses it", async () => {
    const outside = [
      { source: "./", skills: ["/etc/skills/pdf"] },
      { source: "./", skills: ["../skills/pdf"] },
      { source: "./", skills: ["./skills/../../pdf"] },
      { source: "./", skills: ["./skills/pdf/.."] },
      { source: "./", skills: ["skills\\pdf"] },
      { source: "./", skills: [`./skills/${String.fromCharCode(0)}pdf`] },
      { source: "../" },
      { source: "/", skills: ["./skills/pdf"] },
    ];
    for (const plugin of outside) {
      const { codes } = await refusedWith(
        besideFolders(marketplaceJson([{ name: "p", ...plugin }])),
      );
      expect({ plugin, codes }).toEqual({
        plugin,
        codes: ["path_outside_repository"],
      });
    }
  });

  test("paths are joined under the source with . steps and doubled slashes dropped", () => {
    expect(repositoryPath("./", "./skills/pdf")).toBe("skills/pdf");
    expect(repositoryPath("plugins//docs/", "./skills/./a/")).toBe(
      "plugins/docs/skills/a",
    );
    expect(repositoryPath("./", "")).toBe("");
    expect(repositoryPath("./", "a/../b")).toBeNull();
  });
});

test("the root files are the blobs outside any directory, by name", () => {
  const { tree } = treeOf({
    NOTICE: "n\n",
    "LICENSE.txt": "l\n",
    "skills/pdf/SKILL.md": skillFile("pdf"),
    "skills/pdf/NOTICE": "inner\n",
    vendor: { mode: "160000", type: "commit" },
  });
  expect(repositoryRootFiles(tree)).toEqual(["LICENSE.txt", "NOTICE"]);
});
