import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { GitHubAppCheckError, listSkillRepository } from "@werft-ai/platform";
import { type FakeGitHub, startFakeGitHub } from "@werft-ai/testkit";
import { createGitHubSkillReader } from "./forge-github.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey
  .export({ type: "pkcs1", format: "pem" })
  .toString();
const publicKey = keys.publicKey
  .export({ type: "spki", format: "pem" })
  .toString();
const INSTALLATION = 1;

let github: FakeGitHub;
let repositoryId: number;
let first: string;
beforeAll(async () => {
  github = await startFakeGitHub({ appId: 101, publicKey });
  await github.createRepository("acme", "skills", {
    "README.md": "top\n",
    "skills/review/SKILL.md": "---\nname: review\n---\nReview.\n",
    "skills/review/notes/checklist.md": "- one\n",
  });
  first = (await github.refs("acme", "skills"))["refs/heads/main"] ?? "";
  const app = { appId: 101, apiBase: github.origin, privateKey };
  const found = await createGitHubSkillReader().repository(
    app,
    INSTALLATION,
    "acme",
    "skills",
  );
  repositoryId = found?.id ?? 0;
});
afterAll(async () => {
  await github.stop();
});

const app = () => ({ appId: 101, apiBase: github.origin, privateKey });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("reading a skill from GitHub with the App's installation", () => {
  test("finds a repository by owner and name, and nothing for one it cannot see", async () => {
    const reader = createGitHubSkillReader();
    expect(
      await reader.repository(app(), INSTALLATION, "acme", "skills"),
    ).toEqual({
      id: repositoryId,
      fullName: "acme/skills",
      ownerId: 5000,
      public: false,
      defaultBranch: "main",
      license: null,
    });
    expect(
      await reader.repository(app(), INSTALLATION, "acme", "missing"),
    ).toBeNull();
  });

  test("resolves a branch, a tag and a commit to the commit, by repository id", async () => {
    const reader = createGitHubSkillReader();
    await github.setRef("acme", "skills", "refs/tags/v1", first);
    expect(
      await reader.resolve(app(), INSTALLATION, repositoryId, "main"),
    ).toBe(first);
    expect(await reader.resolve(app(), INSTALLATION, repositoryId, "v1")).toBe(
      first,
    );
    expect(await reader.resolve(app(), INSTALLATION, repositoryId, first)).toBe(
      first,
    );
    expect(
      await reader.resolve(app(), INSTALLATION, repositoryId, "gone"),
    ).toBeNull();
    expect(github.apiRequests.at(-1)?.path).toBe(
      `/repositories/${repositoryId}/commits/gone`,
    );
  });

  test("reads every file under the path, named from the skill's own root", async () => {
    const read = await createGitHubSkillReader().read(
      app(),
      INSTALLATION,
      repositoryId,
      first,
      "skills/review",
    );
    if (read.kind !== "files") throw new Error(`read ${read.kind}`);
    expect(
      read.files
        .map((file) => ({ ...file, bytes: text(file.bytes) }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    ).toEqual([
      {
        path: "notes/checklist.md",
        kind: "file",
        mode: 0o644,
        bytes: "- one\n",
      },
      {
        path: "SKILL.md",
        kind: "file",
        mode: 0o644,
        bytes: "---\nname: review\n---\nReview.\n",
      },
    ]);
  });

  test("a later commit is read as it is, and a path or commit that is not there is missing", async () => {
    const reader = createGitHubSkillReader();
    const next = await github.writeFiles("acme", "skills", "main", {
      "skills/review/SKILL.md": "---\nname: review\n---\nReview twice.\n",
      "skills/review/notes/checklist.md": null,
    });
    const read = await reader.read(
      app(),
      INSTALLATION,
      repositoryId,
      next,
      "skills/review",
    );
    if (read.kind !== "files") throw new Error(`read ${read.kind}`);
    expect(read.files.map((file) => [file.path, text(file.bytes)])).toEqual([
      ["SKILL.md", "---\nname: review\n---\nReview twice.\n"],
    ]);
    expect(
      await reader.read(app(), INSTALLATION, repositoryId, next, "skills/none"),
    ).toEqual({ kind: "missing" });
    expect(
      await reader.read(
        app(),
        INSTALLATION,
        repositoryId,
        "f".repeat(40),
        "skills/review",
      ),
    ).toEqual({ kind: "missing" });
  });

  test("a tree past the limits is refused before any file is read", async () => {
    const reader = createGitHubSkillReader({
      limits: { maxFiles: 2, maxFileBytes: 1024, maxTotalBytes: 4096 },
    });
    const before = github.apiRequests.length;
    expect(
      await reader.read(
        app(),
        INSTALLATION,
        repositoryId,
        first,
        "skills/review",
      ),
    ).toEqual({
      kind: "refused",
      issues: [
        {
          path: "",
          code: "too_many_files",
          message: "A skill holds at most 1 files",
        },
      ],
    });
    expect(
      github.apiRequests
        .slice(before)
        .some((request) => request.path.includes("/git/blobs/")),
    ).toBe(false);
    const small = createGitHubSkillReader({
      limits: { maxFiles: 10, maxFileBytes: 8, maxTotalBytes: 4096 },
    });
    expect(
      await small.read(
        app(),
        INSTALLATION,
        repositoryId,
        first,
        "skills/review",
      ),
    ).toMatchObject({
      kind: "refused",
      issues: [{ code: "file_too_large" }],
    });
    const tight = createGitHubSkillReader({
      limits: { maxFiles: 10, maxFileBytes: 1024, maxTotalBytes: 8 },
    });
    expect(
      await tight.read(
        app(),
        INSTALLATION,
        repositoryId,
        first,
        "skills/review",
      ),
    ).toMatchObject({
      kind: "refused",
      issues: [{ code: "bundle_too_large" }],
    });
    expect(
      github.apiRequests
        .slice(before)
        .some((request) => request.path.includes("/git/blobs/")),
    ).toBe(false);
  });

  test("GitHub refusing the installation token is a check error, not a missing ref", async () => {
    github.failTokens(true);
    try {
      const error = await createGitHubSkillReader({ retryAfterBaseMs: 1 })
        .resolve(app(), INSTALLATION, repositoryId, "main")
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitHubAppCheckError);
    } finally {
      github.failTokens(false);
    }
  });
});

describe("reading a public repository the installation does not cover", () => {
  let other: FakeGitHub;
  let closedId: number;
  beforeAll(async () => {
    other = await startFakeGitHub({
      appId: 101,
      publicKey,
      installedOn: ["acme/installed"],
    });
    await other.createRepository("acme", "installed", { "README.md": "x\n" });
    await other.createRepository(
      "anthropics",
      "open",
      { "skills/pdf/SKILL.md": "---\nname: pdf\n---\nPDF.\n" },
      { private: false, ownerId: 4242, license: "Apache-2.0" },
    );
    closedId = await other.createRepository(
      "anthropics",
      "closed",
      { "skills/pdf/SKILL.md": "---\nname: pdf\n---\nPDF.\n" },
      { private: true },
    );
  });
  afterAll(async () => {
    await other.stop();
  });
  const otherApp = () => ({ appId: 101, apiBase: other.origin, privateKey });

  test("finds it by name and by id with its owner's id, and reads its ref and files", async () => {
    const reader = createGitHubSkillReader();
    const open = await reader.repository(
      otherApp(),
      INSTALLATION,
      "anthropics",
      "open",
    );
    expect(open).toEqual({
      id: expect.any(Number),
      fullName: "anthropics/open",
      ownerId: 4242,
      public: true,
      defaultBranch: "main",
      license: "Apache-2.0",
    });
    const id = open?.id ?? 0;
    expect(await reader.repositoryById(otherApp(), INSTALLATION, id)).toEqual(
      open,
    );
    const head = (await other.refs("anthropics", "open"))["refs/heads/main"];
    expect(await reader.resolve(otherApp(), INSTALLATION, id, "main")).toBe(
      head ?? "",
    );
    const read = await reader.read(
      otherApp(),
      INSTALLATION,
      id,
      head ?? "",
      "skills/pdf",
    );
    if (read.kind !== "files") throw new Error(`read ${read.kind}`);
    expect(read.files.map((file) => [file.path, text(file.bytes)])).toEqual([
      ["SKILL.md", "---\nname: pdf\n---\nPDF.\n"],
    ]);
  });

  test("a private repository it does not cover is not there, by name or by id", async () => {
    const reader = createGitHubSkillReader();
    expect(
      await reader.repository(otherApp(), INSTALLATION, "anthropics", "closed"),
    ).toBeNull();
    expect(
      await reader.repositoryById(otherApp(), INSTALLATION, closedId),
    ).toBeNull();
    expect(
      await reader.resolve(otherApp(), INSTALLATION, closedId, "main"),
    ).toBeNull();
  });

  test("a private repository it covers reads, and says it is not public", async () => {
    const found = await createGitHubSkillReader().repository(
      otherApp(),
      INSTALLATION,
      "acme",
      "installed",
    );
    expect(found).toMatchObject({ fullName: "acme/installed", public: false });
    expect(
      await createGitHubSkillReader().repositoryById(
        otherApp(),
        INSTALLATION,
        found?.id ?? 0,
      ),
    ).toEqual(found);
  });

  test("an internal repository it covers is not public, by name or by id", async () => {
    const reader = createGitHubSkillReader();
    other.setInternal("acme", "installed");
    try {
      const found = await reader.repository(
        otherApp(),
        INSTALLATION,
        "acme",
        "installed",
      );
      expect(found).toMatchObject({
        fullName: "acme/installed",
        public: false,
      });
      expect(
        await reader.repositoryById(otherApp(), INSTALLATION, found?.id ?? 0),
      ).toMatchObject({ public: false });
    } finally {
      other.setPrivate("acme", "installed", true);
    }
  });

  test("a license GitHub could not name reads as none", async () => {
    await other.createRepository(
      "anthropics",
      "unnamed",
      { "LICENSE.txt": "Some terms.\n" },
      { private: false, license: "NOASSERTION" },
    );
    expect(
      await createGitHubSkillReader().repository(
        otherApp(),
        INSTALLATION,
        "anthropics",
        "unnamed",
      ),
    ).toMatchObject({ license: null });
  });

  test("lists the whole tree of a commit in one read, with each entry's mode, kind and size", async () => {
    const reader = createGitHubSkillReader();
    const id =
      (await reader.repository(otherApp(), INSTALLATION, "anthropics", "open"))
        ?.id ?? 0;
    const head = await other.writeFiles("anthropics", "open", "main", {
      NOTICE: "Notices.\n",
      "skills/pdf/link.md": { symlink: "SKILL.md" },
    });
    const before = other.apiRequests.length;
    const tree = await reader.tree(otherApp(), INSTALLATION, id, head);
    expect(tree?.truncated).toBe(false);
    expect(tree?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(
      tree?.entries.map(({ path, mode, type, size }) => ({
        path,
        mode,
        type,
        size,
      })),
    ).toEqual([
      { path: "NOTICE", mode: "100644", type: "blob", size: 9 },
      { path: "skills", mode: "040000", type: "tree", size: 0 },
      { path: "skills/pdf", mode: "040000", type: "tree", size: 0 },
      { path: "skills/pdf/SKILL.md", mode: "100644", type: "blob", size: 23 },
      { path: "skills/pdf/link.md", mode: "120000", type: "blob", size: 8 },
    ]);
    expect(
      other.apiRequests
        .slice(before)
        .filter((request) => request.path.includes("/git/trees/")),
    ).toHaveLength(1);
    expect(
      await reader.tree(otherApp(), INSTALLATION, id, "0".repeat(40)),
    ).toBeNull();
  });

  test("reads blobs by sha in one call, leaving out one that is not there", async () => {
    const reader = createGitHubSkillReader();
    const id =
      (await reader.repository(otherApp(), INSTALLATION, "anthropics", "open"))
        ?.id ?? 0;
    const head = (await other.refs("anthropics", "open"))["refs/heads/main"];
    const tree = await reader.tree(otherApp(), INSTALLATION, id, head ?? "");
    const skill = tree?.entries.find(
      (entry) => entry.path === "skills/pdf/SKILL.md",
    );
    const gone = "f".repeat(40);
    const before = other.tokenRequests.length;
    const blobs = await reader.blobs(otherApp(), INSTALLATION, id, [
      skill?.sha ?? "",
      gone,
    ]);
    expect([...blobs.keys()]).toEqual([skill?.sha ?? ""]);
    expect(text(blobs.get(skill?.sha ?? "") ?? new Uint8Array())).toBe(
      "---\nname: pdf\n---\nPDF.\n",
    );
    expect(other.tokenRequests.length - before).toBe(1);
  });

  test("a tree entry git cannot hold, or a blob other than the one asked for, is not read", async () => {
    const reader = createGitHubSkillReader();
    const id =
      (await reader.repository(otherApp(), INSTALLATION, "anthropics", "open"))
        ?.id ?? 0;
    const head =
      (await other.refs("anthropics", "open"))["refs/heads/main"] ?? "";
    const real = await reader.tree(otherApp(), INSTALLATION, id, head);
    const root = real?.sha ?? "";
    const sha = "a".repeat(40);
    const file = {
      path: "SKILL.md",
      mode: "100644",
      type: "blob",
      sha,
    } as const;
    const answer = (tree: unknown[], of = root) =>
      other.answerNext(/^\/git\/trees\//, { sha: of, tree, truncated: false });
    // One entry as git holds it is read; each of the others is not.
    answer([{ ...file, size: 1 }]);
    expect(
      (await reader.tree(otherApp(), INSTALLATION, id, head))?.entries,
    ).toEqual([{ ...file, size: 1 }]);
    const trees: unknown[][] = [
      [{ ...file, size: -1 }],
      [{ ...file, size: "12" }],
      [file],
      [{ ...file, mode: undefined, size: 1 }],
      [{ ...file, mode: "160000", size: 1 }],
      [{ ...file, type: "commit", size: 1 }],
      [{ ...file, sha: "short", size: 1 }],
      [{ ...file, path: "a\0b", size: 1 }],
      [{ ...file, path: "/SKILL.md", size: 1 }],
      [{ ...file, path: "", size: 1 }],
      [{ ...file, path: `a${String.fromCharCode(0xd800)}b`, size: 1 }],
      [
        { ...file, size: 1 },
        { ...file, size: 1 },
      ],
    ];
    for (const tree of trees) {
      answer(tree);
      await expect(
        reader.tree(otherApp(), INSTALLATION, id, head),
      ).rejects.toBeInstanceOf(GitHubAppCheckError);
    }
    // Another tree, another commit or another repository than the one asked.
    answer([], sha);
    await expect(
      reader.tree(otherApp(), INSTALLATION, id, head),
    ).rejects.toBeInstanceOf(GitHubAppCheckError);
    other.answerNext(/^\/git\/commits\//, { sha, tree: { sha: root } });
    await expect(
      reader.tree(otherApp(), INSTALLATION, id, head),
    ).rejects.toBeInstanceOf(GitHubAppCheckError);
    other.answerNext(/^$/, {
      id: id + 1,
      full_name: "anthropics/open",
      owner: { id: 1 },
      visibility: "public",
      default_branch: "main",
    });
    await expect(
      reader.repositoryById(otherApp(), INSTALLATION, id),
    ).rejects.toBeInstanceOf(GitHubAppCheckError);
    const skill =
      real?.entries.find((entry) => entry.path === "skills/pdf/SKILL.md")
        ?.sha ?? "";
    // Text whose bytes git does not name by the sha is left out, unread;
    // another object than asked fails the read.
    const blobAnswer = (blob: unknown) =>
      other.answerNext(/^\/graphql$/, {
        data: { node: { databaseId: id, b0: blob } },
      });
    blobAnswer({ oid: skill, text: "another file", isTruncated: false });
    expect(
      (await reader.blobs(otherApp(), INSTALLATION, id, [skill])).size,
    ).toBe(0);
    blobAnswer({ oid: sha, text: "another file", isTruncated: false });
    await expect(
      reader.blobs(otherApp(), INSTALLATION, id, [skill]),
    ).rejects.toBeInstanceOf(GitHubAppCheckError);
    other.answerNext(/^\/graphql$/, {
      data: { node: { databaseId: id + 1, b0: null } },
    });
    await expect(
      reader.blobs(otherApp(), INSTALLATION, id, [skill]),
    ).rejects.toBeInstanceOf(GitHubAppCheckError);
    expect(
      (await reader.blobs(otherApp(), INSTALLATION, id, [skill])).size,
    ).toBe(1);
    // A blob GitHub cut short goes by REST, which must answer the bytes asked.
    other.truncateBlobs(true);
    try {
      other.answerNext(/^\/git\/blobs\//, {
        sha: skill,
        encoding: "base64",
        content: Buffer.from("another file").toString("base64"),
      });
      await expect(
        reader.blobs(otherApp(), INSTALLATION, id, [skill]),
      ).rejects.toBeInstanceOf(GitHubAppCheckError);
      expect(
        text(
          (await reader.blobs(otherApp(), INSTALLATION, id, [skill])).get(
            skill,
          ) ?? new Uint8Array(),
        ),
      ).toBe("---\nname: pdf\n---\nPDF.\n");
    } finally {
      other.truncateBlobs(false);
    }
  });

  test("a blob GitHub cut short is read again by REST, once; the rest come in GraphQL queries of 100", async () => {
    const reader = createGitHubSkillReader();
    const id =
      (await reader.repository(otherApp(), INSTALLATION, "anthropics", "open"))
        ?.id ?? 0;
    const files = Object.fromEntries(
      Array.from({ length: 250 }, (_, n) => [
        `skills/s${n}/SKILL.md`,
        `---\nname: s${n}\n---\nSkill ${n}.\n`,
      ]),
    );
    const head = await other.writeFiles("anthropics", "open", "main", files);
    const tree = await reader.tree(otherApp(), INSTALLATION, id, head);
    const shaOf = (n: number) =>
      tree?.entries.find((entry) => entry.path === `skills/s${n}/SKILL.md`)
        ?.sha ?? "";
    const shas = Array.from({ length: 250 }, (_, n) => shaOf(n));
    const before = other.apiRequests.length;
    const blobs = await reader.blobs(otherApp(), INSTALLATION, id, shas);
    expect(blobs.size).toBe(250);
    expect(text(blobs.get(shaOf(249)) ?? new Uint8Array())).toBe(
      "---\nname: s249\n---\nSkill 249.\n",
    );
    // Besides the repository's node id: three queries and no REST blob read.
    const sent = other.apiRequests.slice(before);
    expect(sent.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /graphql",
      "POST /graphql",
      "POST /graphql",
    ]);
    expect(
      sent
        .map(
          (request) =>
            Object.keys(
              (request.body as { variables: Record<string, unknown> })
                .variables,
            ).length,
        )
        .sort((a, b) => b - a),
    ).toEqual([101, 101, 51]);

    // The first cut short, the other two whole: only the first is read
    // again by REST, once.
    other.answerNext(/^\/graphql$/, {
      data: {
        node: {
          databaseId: id,
          b0: { oid: shaOf(0), text: "---\n", isTruncated: true },
          b1: {
            oid: shaOf(1),
            text: "---\nname: s1\n---\nSkill 1.\n",
            isTruncated: false,
          },
          b2: {
            oid: shaOf(2),
            text: "---\nname: s2\n---\nSkill 2.\n",
            isTruncated: false,
          },
        },
      },
    });
    const again = other.apiRequests.length;
    const mixed = await reader.blobs(otherApp(), INSTALLATION, id, [
      shaOf(0),
      shaOf(1),
      shaOf(2),
    ]);
    expect([...mixed.keys()].sort()).toEqual(
      [shaOf(0), shaOf(1), shaOf(2)].sort(),
    );
    expect(text(mixed.get(shaOf(0)) ?? new Uint8Array())).toBe(
      "---\nname: s0\n---\nSkill 0.\n",
    );
    expect(
      other.apiRequests
        .slice(again)
        .filter((request) => request.path.includes("/git/blobs/"))
        .map((request) => request.path.split("/").at(-1)),
    ).toEqual([shaOf(0)]);
  });

  /** A public repository of `files`, its tree, and the reader to list it. */
  async function served(name: string, files: Record<string, string>) {
    const reader = createGitHubSkillReader();
    await other.createRepository("anthropics", name, files, {
      private: false,
    });
    const id =
      (await reader.repository(otherApp(), INSTALLATION, "anthropics", name))
        ?.id ?? 0;
    const head = (await other.refs("anthropics", name))["refs/heads/main"];
    const tree = await reader.tree(otherApp(), INSTALLATION, id, head ?? "");
    if (tree === null) throw new Error(`no tree of ${name}`);
    const shaOf = (path: string) =>
      tree.entries.find((entry) => entry.path === path)?.sha ?? "";
    const blobs = (shas: readonly string[]) =>
      reader.blobs(otherApp(), INSTALLATION, id, shas);
    return { tree, shaOf, blobs };
  }
  const blobReads = (from: number) =>
    other.apiRequests
      .slice(from)
      .filter((request) => request.path.includes("/git/blobs/")).length;
  const askedOids = (from: number) =>
    other.apiRequests
      .slice(from)
      .filter((request) => request.path === "/graphql")
      .flatMap((request) =>
        Object.entries(
          (request.body as { variables: Record<string, string> }).variables,
        )
          .filter(([name]) => name !== "repository")
          .map(([, oid]) => oid),
      );

  test("a SKILL.md GitHub holds as binary is left out, never read by REST, and its skill is listed with missing_skill_file", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 250 }, (_, n) => [
        `skills/b${n}/SKILL.md`,
        `b${n}\0`,
      ]),
    );
    const { tree, shaOf, blobs } = await served("binary", files);
    const shas = Array.from({ length: 250 }, (_, n) =>
      shaOf(`skills/b${n}/SKILL.md`),
    );
    expect(new Set(shas).size).toBe(250);
    const before = other.apiRequests.length;
    const read = await blobs(shas);
    expect(read.size).toBe(0);
    const sent = other.apiRequests.slice(before);
    expect(sent.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /graphql",
      "POST /graphql",
      "POST /graphql",
    ]);
    expect(
      sent
        .map(
          (request) =>
            Object.keys(
              (request.body as { variables: Record<string, unknown> })
                .variables,
            ).length,
        )
        // The queries go at once and are recorded as they end.
        .sort((a, b) => b - a),
    ).toEqual([101, 101, 51]);
    expect(blobReads(before)).toBe(0);

    const listing = await listSkillRepository(tree, blobs);
    if (listing.kind !== "listed") throw new Error(listing.kind);
    expect(listing.entries).toHaveLength(250);
    expect(
      new Set(
        listing.entries.map((entry) =>
          JSON.stringify([entry.name, entry.issues]),
        ),
      ),
    ).toEqual(
      new Set([
        JSON.stringify([
          null,
          [
            {
              path: "SKILL.md",
              code: "missing_skill_file",
              message: "SKILL.md could not be read.",
            },
          ],
        ]),
      ]),
    );
    expect(blobReads(before)).toBe(0);
  });

  test("a listing of text, binary and over-64-KiB SKILL.md files reads the text, marks only the binary missing, and never asks for the large one", async () => {
    const { tree, shaOf, blobs } = await served("mixed", {
      "skills/text/SKILL.md":
        "---\nname: text\ndescription: Text.\n---\nBody.\n",
      "skills/bin/SKILL.md": "---\nname: bin\ndescription: Bin.\n---\n\0\n",
      "skills/big/SKILL.md": `---\nname: big\ndescription: Big.\n---\n${"x".repeat(64 * 1024)}\n`,
    });
    const before = other.apiRequests.length;
    const listing = await listSkillRepository(tree, blobs);
    if (listing.kind !== "listed") throw new Error(listing.kind);
    expect(
      Object.fromEntries(
        listing.entries.map((entry) => [
          entry.path,
          [entry.name, entry.issues.map((issue) => issue.code)],
        ]),
      ),
    ).toEqual({
      "skills/big": [null, ["file_too_large"]],
      "skills/bin": [null, ["missing_skill_file"]],
      "skills/text": ["text", []],
    });
    // The large one is judged on the tree's size: in no query and no REST read.
    expect(askedOids(before).sort()).toEqual(
      [shaOf("skills/bin/SKILL.md"), shaOf("skills/text/SKILL.md")].sort(),
    );
    expect(askedOids(before)).not.toContain(shaOf("skills/big/SKILL.md"));
    expect(blobReads(before)).toBe(0);
  });

  test("SKILL.md files of 4 MiB together come back in answers no larger than they are and their framing", async () => {
    const reader = createGitHubSkillReader();
    const id =
      (await reader.repository(otherApp(), INSTALLATION, "anthropics", "open"))
        ?.id ?? 0;
    // 64 files of 64 KiB: 4 MiB, the most one listing reads.
    const files = Object.fromEntries(
      Array.from({ length: 64 }, (_, n) => [
        `big/b${n}/SKILL.md`,
        `${String(n).padStart(2, "0")}${"x".repeat(64 * 1024 - 2)}`,
      ]),
    );
    const head = await other.writeFiles("anthropics", "open", "main", files);
    const tree = await reader.tree(otherApp(), INSTALLATION, id, head);
    const shas = (tree?.entries ?? [])
      .filter((entry) => entry.path.startsWith("big/") && entry.type === "blob")
      .map((entry) => entry.sha);
    expect(shas).toHaveLength(64);
    const before = other.apiRequests.length;
    const blobs = await reader.blobs(otherApp(), INSTALLATION, id, shas);
    expect(
      [...blobs.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0),
    ).toBe(4 * 1024 * 1024);
    const answers = other.apiRequests
      .slice(before)
      .filter((request) => request.path === "/graphql")
      .map((request) => request.responseBytes);
    // One answer: the 4,194,304 bytes of text, and 5,595 of JSON around them
    // (each blob's key, oid and isTruncated; the node and its databaseId).
    expect(answers).toEqual([4_199_899]);
  });

  test("a tree GitHub cut short says so", async () => {
    const reader = createGitHubSkillReader();
    const id =
      (await reader.repository(otherApp(), INSTALLATION, "anthropics", "open"))
        ?.id ?? 0;
    const head = (await other.refs("anthropics", "open"))["refs/heads/main"];
    other.truncateTrees(true);
    try {
      expect(
        await reader.tree(otherApp(), INSTALLATION, id, head ?? ""),
      ).toMatchObject({ truncated: true });
    } finally {
      other.truncateTrees(false);
    }
  });
});

describe("reading only what is public", () => {
  const SKILL = "---\nname: pdf\n---\nPDF.\n";
  const reader = createGitHubSkillReader({
    publicOnly: true,
    retryAfterBaseMs: 1,
  });
  let hub: FakeGitHub;
  let open = { id: 0, commit: "", blob: "" };
  let closed = { id: 0, commit: "", blob: "" };
  const key = () => ({ appId: 101, apiBase: hub.origin, privateKey });
  const made = async (owner: string, name: string, isPrivate: boolean) => {
    const id = await hub.createRepository(
      owner,
      name,
      { "skills/pdf/SKILL.md": SKILL },
      { private: isPrivate },
    );
    const commit = (await hub.refs(owner, name))["refs/heads/main"] ?? "";
    const tree = await createGitHubSkillReader().tree(
      key(),
      INSTALLATION,
      id,
      commit,
    );
    const blob = tree?.entries.find((one) => one.type === "blob")?.sha ?? "";
    return { id, commit, blob };
  };
  beforeAll(async () => {
    hub = await startFakeGitHub({
      appId: 101,
      publicKey,
      installedOn: ["acme/closed"],
      permissions: { contents: "write", issues: "write", metadata: "read" },
    });
    open = await made("anthropics", "open", false);
    closed = await made("acme", "closed", true);
  });
  afterAll(async () => {
    await hub.stop();
  });
  /** What a read sent: each token's permissions, and the other requests. */
  const sentBy = async <T>(read: () => Promise<T>) => {
    const [tokens, requests] = [
      hub.tokenRequests.length,
      hub.apiRequests.length,
    ];
    const answer = await read().catch((error: unknown) => error);
    return {
      answer,
      tokens: hub.tokenRequests
        .slice(tokens)
        .map(({ body }) => (body as { permissions?: unknown }).permissions),
      paths: hub.apiRequests.slice(requests).map(({ path }) => path),
    };
  };
  const reads = (of: typeof open) => ({
    resolve: () => reader.resolve(key(), INSTALLATION, of.id, "main"),
    tree: () => reader.tree(key(), INSTALLATION, of.id, of.commit),
    read: () =>
      reader.read(key(), INSTALLATION, of.id, of.commit, "skills/pdf"),
    blobs: () => reader.blobs(key(), INSTALLATION, of.id, [of.blob]),
  });
  const blobPath = () => `/repositories/${open.id}/git/blobs/${open.blob}`;

  test("a public repository reads with a token that may read metadata alone", async () => {
    const found = await sentBy(() =>
      reader.repository(key(), INSTALLATION, "anthropics", "open"),
    );
    expect(found.answer).toMatchObject({ id: open.id, public: true });
    expect(found.tokens).toEqual([{ metadata: "read" }]);
    const { resolve, tree, read, blobs } = reads(open);
    for (const ask of [resolve, tree, read, blobs]) {
      expect((await sentBy<unknown>(ask)).tokens).toEqual([
        { metadata: "read" },
      ]);
    }
    expect(await resolve()).toBe(open.commit);
    expect(await read()).toMatchObject({
      kind: "files",
      files: [{ path: "SKILL.md" }],
    });
    const { answer, paths } = await sentBy(blobs);
    expect([...(answer as Map<string, Uint8Array>).values()].map(text)).toEqual(
      [SKILL],
    );
    expect(paths).not.toContain(blobPath());
  });

  test("nothing in a private repository reads, the App installed on it or not", async () => {
    expect(
      await reader.repositoryById(key(), INSTALLATION, closed.id),
    ).toMatchObject({ public: false });
    for (const ask of Object.values(reads(closed))) {
      const { answer, tokens } = await sentBy<unknown>(ask);
      expect(answer).toBeInstanceOf(GitHubAppCheckError);
      expect(tokens).toEqual([{ metadata: "read" }]);
    }
    // One that turned private since it was last asked for.
    hub.setPrivate("anthropics", "open", true);
    try {
      const { resolve, tree, read, blobs } = reads(open);
      expect(await resolve()).toBeNull();
      expect(await tree()).toBeNull();
      expect(await read()).toEqual({ kind: "missing" });
      expect(await blobs()).toEqual(new Map());
    } finally {
      hub.setPrivate("anthropics", "open", false);
    }
  });

  test.each([
    ["contents", { contents: "read" }],
    ["metadata it may write", { metadata: "write" }],
    ["issues", { issues: "read" }],
  ] as const)(
    "a token given %s too reads nothing, and no other is asked for",
    async (_, more) => {
      hub.widenTokens(more);
      try {
        for (const ask of Object.values(reads(open))) {
          const { answer, tokens, paths } = await sentBy<unknown>(ask);
          expect(answer).toBeInstanceOf(GitHubAppCheckError);
          expect(tokens).toEqual([{ metadata: "read" }]);
          expect(paths).toHaveLength(0);
        }
      } finally {
        hub.widenTokens(undefined);
      }
    },
  );

  test("an installation that gives no such token reads nothing", async () => {
    hub.setPermissions({ contents: "read" });
    try {
      const { answer, tokens, paths } = await sentBy(reads(open).resolve);
      expect(answer).toBeInstanceOf(GitHubAppCheckError);
      expect(tokens).toEqual([{ metadata: "read" }]);
      expect(paths).toHaveLength(0);
    } finally {
      hub.setPermissions({ contents: "write", metadata: "read" });
    }
  });

  const refused = [
    { type: "FORBIDDEN", message: "Resource not accessible by integration" },
  ];
  test.each([
    ["with an error", { data: { node: null }, errors: refused }, 200],
    ["with no repository", { data: { node: null } }, 200],
    ["with no blob", () => ({ data: { node: { databaseId: open.id } } }), 200],
    ["with a 403", { message: "Resource not accessible" }, 403],
  ] as const)(
    "a file GraphQL answers %s is read by REST, with a token that holds no more",
    async (_, body, status) => {
      hub.answerNext(
        /^\/graphql$/,
        typeof body === "function" ? body() : body,
        status,
      );
      const { answer, tokens, paths } = await sentBy(reads(open).blobs);
      expect(
        [...(answer as Map<string, Uint8Array>).values()].map(text),
      ).toEqual([SKILL]);
      expect(tokens).toEqual([{ metadata: "read" }]);
      expect(paths.at(-1)).toBe(blobPath());
    },
  );

  test("GitHub's rate limit is not passed by with REST, and says when to ask again", async () => {
    hub.rateLimitNext(1, "primary", 600, /^\/graphql$/);
    const graphql = await sentBy(reads(open).blobs);
    hub.rateLimitNext(1, "secondary", 600);
    const rest = await sentBy(reads(open).resolve);
    for (const { answer } of [graphql, rest]) {
      expect((answer as GitHubAppCheckError).retryAt).toBeInstanceOf(Date);
    }
    expect(graphql.paths).not.toContain(blobPath());
  });
});

describe("GitHub's rate limit past a minute on a skill read", () => {
  // The fake's clock, pinned to a whole second near the one the App's JWT is
  // signed by, so the reset it names is known.
  const at = new Date(Math.ceil(Date.now() / 1000) * 1000);
  const tenMinutesOn = new Date(at.getTime() + 10 * 60_000).toISOString();
  let held: FakeGitHub;
  let id = 0;
  let commit = "";
  beforeAll(async () => {
    held = await startFakeGitHub({ appId: 101, publicKey, now: () => at });
    await held.createRepository("acme", "waits", {
      "skills/one/SKILL.md": "---\nname: one\n---\nOne.\n",
    });
    commit = (await held.refs("acme", "waits"))["refs/heads/main"] ?? "";
    id =
      (
        await createGitHubSkillReader().repository(
          key(),
          INSTALLATION,
          "acme",
          "waits",
        )
      )?.id ?? 0;
  });
  afterAll(async () => {
    await held.stop();
  });
  const key = () => ({ appId: 101, apiBase: held.origin, privateKey });
  const refusal = (read: Promise<unknown>) =>
    read.then(
      () => {
        throw new Error("GitHub answered");
      },
      (error: unknown) => {
        expect(error).toBeInstanceOf(GitHubAppCheckError);
        return error as GitHubAppCheckError;
      },
    );

  test("a REST refusal of the primary limit carries its reset", async () => {
    held.rateLimitNext(1, "primary", 600);
    const error = await refusal(
      createGitHubSkillReader().resolve(key(), INSTALLATION, id, "main"),
    );
    expect(error.status).toBe(429);
    expect(error.retryAt?.toISOString()).toBe(tenMinutesOn);
  });

  test("GraphQL's RATE_LIMITED, answered 200, carries its reset", async () => {
    const reader = createGitHubSkillReader();
    const tree = await reader.tree(key(), INSTALLATION, id, commit);
    const sha =
      tree?.entries.find((entry) => entry.path === "skills/one/SKILL.md")
        ?.sha ?? "";
    held.rateLimitNext(1, "primary", 600, /^\/graphql$/);
    const error = await refusal(reader.blobs(key(), INSTALLATION, id, [sha]));
    expect(error.retryAt?.toISOString()).toBe(tenMinutesOn);
    expect(held.apiRequests.at(-1)).toMatchObject({
      path: "/graphql",
      status: 200,
    });
  });

  test("GraphQL's RATE_LIMITED with no rate limit header is a limit, tried again a minute on", async () => {
    const reader = createGitHubSkillReader();
    const tree = await reader.tree(key(), INSTALLATION, id, commit);
    const sha =
      tree?.entries.find((entry) => entry.path === "skills/one/SKILL.md")
        ?.sha ?? "";
    // The throttling plugin sends it again twice before it lets it through.
    held.rateLimitNext(3, "unheaded", 0, /^\/graphql$/);
    const before = Date.now();
    const error = await refusal(reader.blobs(key(), INSTALLATION, id, [sha]));
    const after = Date.now();
    held.rateLimitNext(0, "unheaded");
    const retryAt = error.retryAt?.getTime() ?? 0;
    expect(retryAt).toBeGreaterThanOrEqual(before + 60_000);
    expect(retryAt).toBeLessThanOrEqual(after + 60_000);
    expect(held.apiRequests.at(-1)).toMatchObject({
      path: "/graphql",
      status: 200,
    });
  });

  test("a secondary limit carries its retry-after from when it answered", async () => {
    held.rateLimitNext(1, "secondary", 600);
    const before = Date.now();
    const error = await refusal(
      createGitHubSkillReader().resolve(key(), INSTALLATION, id, "main"),
    );
    const after = Date.now();
    expect(error.status).toBe(403);
    const retryAt = error.retryAt?.getTime() ?? 0;
    expect(retryAt).toBeGreaterThanOrEqual(before + 600_000);
    expect(retryAt).toBeLessThanOrEqual(after + 600_000);
  });

  test("a refusal that is no rate limit carries no reset", async () => {
    held.failNext(3, 500);
    try {
      const error = await refusal(
        createGitHubSkillReader({ retryAfterBaseMs: 1 }).resolve(
          key(),
          INSTALLATION,
          id,
          "main",
        ),
      );
      expect(error.retryAt).toBeUndefined();
    } finally {
      held.failNext(0, 500);
    }
  });
});
