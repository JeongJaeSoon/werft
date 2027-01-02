import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RepositoryGuide } from "@werft-ai/runtime-core";
import { isolatedGit } from "@werft-ai/testkit/git";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { discard } from "./extension-bundles.ts";
import {
  repositoryGuides,
  repositoryGuidesDirectory,
} from "./repository-guides.ts";

let isolated: IsolatedWorkspace;
const git = isolatedGit(() => isolated.home);

beforeEach(async () => {
  isolated = await createIsolatedWorkspace({ prefix: "guides-" });
  await git(isolated.workspace, "init", "--quiet", "--initial-branch=main");
});
afterEach(async () => {
  discard(repositoryGuidesDirectory(isolated.home));
  await isolated.dispose();
});

const skill = (head: string, body = "Do it.") => `---\n${head}\n---\n${body}\n`;

/** A file by its text, or a link by where it leads. */
type Files = Record<string, string | { link: string } | Uint8Array>;

async function commit(files: Files): Promise<string> {
  const { workspace } = isolated;
  for (const [path, content] of Object.entries(files)) {
    const at = join(workspace, path);
    await mkdir(dirname(at), { recursive: true });
    if (typeof content === "object" && "link" in content) {
      await symlink(content.link, at);
    } else await writeFile(at, content);
  }
  await git(workspace, "add", "--all");
  await git(workspace, "commit", "--quiet", "--allow-empty", "-m", "files");
  return (await git(workspace, "rev-parse", "HEAD")).trim();
}

const guides = () =>
  repositoryGuides({
    home: isolated.home,
    root: isolated.workspace,
    instructionFiles: ["AGENTS.md", "CLAUDE.md"],
  });

async function guideOf(
  files: Files,
  registered: readonly string[] = [],
): Promise<RepositoryGuide> {
  const at = await commit(files);
  const all = guides();
  const url = "https://github.com/acme/web.git";
  await all.take(
    { id: "web", url, own: true, registered },
    { commit: at },
    new AbortController().signal,
  );
  return all.all()[0] as RepositoryGuide;
}

const leftOut = (guide: RepositoryGuide) =>
  Object.fromEntries(
    guide.skillsLeftOut.map(({ name, because }) => [name, because]),
  );

test("a repository's instructions and skills are laid out read-only beside the workspace, each skill with its folder", async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(9_000));
  await mkdir(join(isolated.workspace, ".claude/skills/deploy"), {
    recursive: true,
  });
  const script = join(isolated.workspace, ".claude/skills/deploy/run.sh");
  await writeFile(script, "echo hi\n");
  await chmod(script, 0o755);
  const guide = await guideOf({
    "AGENTS.md": "web rules\n",
    "CLAUDE.md": "other rules\n",
    ".claude/skills/deploy/SKILL.md": skill("description: |\n  Ships\n  it"),
    ".claude/skills/deploy/assets/logo.bin": bytes,
    ".agents/skills/review/SKILL.md": skill(
      "name: code-review\ndescription: r",
    ),
  });
  expect(guide).toMatchObject({
    repositoryId: "web",
    name: "acme/web",
    own: true,
    instructions: { file: "AGENTS.md", text: "web rules\n" },
    skillsLeftOut: [],
  });
  expect(
    guide.skills.map(({ name, description }) => [name, description]),
  ).toEqual([
    ["deploy", "Ships it"],
    ["code-review", "r"],
  ]);
  const deploy = dirname(guide.skills[0]?.path ?? "");
  expect(deploy.startsWith(isolated.workspace)).toBe(false);
  expect(new Uint8Array(readFileSync(join(deploy, "assets/logo.bin")))).toEqual(
    bytes,
  );
  expect(lstatSync(join(deploy, "run.sh")).mode & 0o777).toBe(0o555);
  for (const path of ["SKILL.md", ".", "assets", "assets/logo.bin"]) {
    expect(lstatSync(join(deploy, path)).mode & 0o222).toBe(0);
  }
  expect(() => writeFileSync(join(deploy, "more"), "")).toThrow();
  const { instructions } = guide;
  if (instructions === null || !("path" in instructions)) throw new Error();
  expect(readFileSync(instructions.path, "utf8")).toBe("web rules\n");
});

test("only a skill's name, its description and who may call it are read of its heading", async () => {
  const guide = await guideOf({
    ".claude/skills/ship/SKILL.md": skill(
      "name: ship\ndescription: Ships\ndisable-model-invocation: true",
    ),
    ".claude/skills/odd/SKILL.md": skill(
      "description: Use when: it is odd\ndisable-model-invocation: yes please",
    ),
    ".claude/skills/colon/SKILL.md": skill("description: Use when: it fits"),
    ".claude/skills/open/SKILL.md": skill(
      "description: o\ndisable-model-invocation: false\nallowed-tools: Bash\nmodel: other",
    ),
  });
  expect(
    guide.skills.map(({ name, description }) => [name, description]),
  ).toEqual([
    ["colon", "Use when: it fits"],
    ["odd", null],
    ["open", "o"],
    ["ship", null],
  ]);
  expect(Object.keys(guide.skills[2] ?? {}).sort()).toEqual([
    "description",
    "name",
    "path",
  ]);
});

test("a link is followed inside the repository and never out of it, and none is laid out", async () => {
  const outside = join(isolated.root, "outside");
  await mkdir(join(outside, "secret"), { recursive: true });
  await writeFile(
    join(outside, "secret/SKILL.md"),
    skill("description: from outside"),
  );
  const guide = await guideOf({
    "AGENTS.md": { link: join(outside, "secret/SKILL.md") },
    "tools/skills/shared/SKILL.md": skill("description: shared"),
    "tools/skills/shared/out.txt": { link: join(outside, "secret/SKILL.md") },
    ".agents/skills": { link: "../tools/skills" },
    ".claude/skills/linked": { link: "../../tools/skills/shared" },
    ".claude/skills/away": { link: join(outside, "secret") },
    ".claude/skills/up": { link: "../../../outside/secret" },
    ".claude/skills/all": { link: "../.." },
    ".claude/skills/file/SKILL.md": { link: join(outside, "secret/SKILL.md") },
  });
  expect(guide.skills.map(({ name }) => name)).toEqual(["linked", "shared"]);
  const folder = dirname(guide.skills[0]?.path ?? "");
  expect(existsSync(join(folder, "out.txt"))).toBe(false);
  expect(leftOut(guide)).toEqual({
    away: "it links outside the repository",
    up: "it links outside the repository",
    all: "it links to the whole repository",
    file: "its SKILL.md is a link, not a file",
  });
  expect(guide.instructions).toEqual({
    file: "AGENTS.md",
    leftOut: "it links outside the repository",
  });
});

test("[보안] a skill whose tree was made by hand to write beside its folder is not laid out", async () => {
  const { home, workspace } = isolated;
  const tree = async (entries: string) => {
    const child = Bun.spawn(["git", "mktree"], {
      cwd: workspace,
      env: { HOME: home, PATH: process.env.PATH },
      stdin: new Blob([entries]),
    });
    return (await new Response(child.stdout).text()).trim();
  };
  await commit({ "a.md": skill("description: a") });
  const file = (await git(workspace, "rev-parse", "HEAD:a.md")).trim();
  const above = await tree(`100644 blob ${file}\tbeside.md\n`);
  const bad = await tree(
    `100644 blob ${file}\tSKILL.md\n040000 tree ${above}\t..\n`,
  );
  const good = await tree(`100644 blob ${file}\tSKILL.md\n`);
  const skills = await tree(
    `040000 tree ${bad}\tbad\n040000 tree ${good}\tgood\n`,
  );
  const claude = await tree(`040000 tree ${skills}\tskills\n`);
  const root = await tree(`040000 tree ${claude}\t.claude\n`);
  const made = await git(workspace, "commit-tree", root, "-m", "by hand");
  const all = guides();
  await all.take(
    {
      id: "web",
      url: "https://github.com/acme/web.git",
      own: true,
      registered: [],
    },
    { commit: made.trim() },
    new AbortController().signal,
  );
  const [guide] = all.all();
  expect(guide?.skills.map(({ name }) => name)).toEqual(["good"]);
  expect(guide?.skillsLeftOut).toEqual([
    { name: "bad", because: "one of its paths leads out of its folder" },
  ]);
  const laidOut = dirname(dirname(guide?.skills[0]?.path ?? ""));
  expect(existsSync(join(laidOut, "beside.md"))).toBe(false);
});

test("what cannot be handed over is named with its reason, and the rest is there all the same", async () => {
  const guide = await guideOf({
    "AGENTS.md": "x".repeat(256 * 1024 + 1),
    ".claude/skills/bare/SKILL.md": "no heading\n",
    ".claude/skills/silent/SKILL.md": skill("name: silent"),
    ".claude/skills/long/SKILL.md": skill(
      "description: l",
      "x".repeat(256 * 1024),
    ),
    ".claude/skills/big/SKILL.md": skill("description: b"),
    ".claude/skills/big/data": new Uint8Array(8 * 1024 * 1024),
    ".claude/skills/notes/README.md": "no skill\n",
    ".claude/skills/fine/SKILL.md": skill("description: f"),
  });
  expect(guide.skills.map(({ name }) => name)).toEqual(["fine"]);
  expect(leftOut(guide)).toEqual({
    bare: "its SKILL.md has no heading",
    silent: "it has no description",
    long: "it is too large",
    big: "it is too large",
  });
  expect(guide.instructions).toMatchObject({
    leftOut: "it is larger than 262144 bytes",
  });
});

test("a heading that is no YAML is read all the same, a quoted key and one with a space before its colon too", async () => {
  const people = "disable-model-invocation";
  const guide = await guideOf({
    ".claude/skills/a/SKILL.md": skill(`description: a: b\n"${people}": true`),
    ".claude/skills/b/SKILL.md": skill(`description: a: b\n${people} : true`),
    ".claude/skills/c/SKILL.md": skill(`description: a: b\n'${people}': false`),
  });
  expect(
    guide.skills.map(({ name, description }) => [name, description]),
  ).toEqual([
    ["a", null],
    ["b", null],
    ["c", "a: b"],
  ]);
});

test("the worker's other work goes on while headings of any shape are read", async () => {
  const size = 250_000;
  const fill = (text: string) => text.repeat(size / text.length);
  const broken = "x: y: z\ndescription: d";
  const heads = {
    spaces: `${broken}${fill(" ")}e`,
    tabs: `${broken}${fill("\t")}e`,
    colons: `${broken}\n${fill(": ")}`,
    words: `${broken}\n${fill("a")}`,
    keys: `${broken}\n${fill("a: b\n")}`,
    dashes: `${broken}\n${fill("---  \t x\n")}`,
    yaml: `description: d${fill(" ")}e`,
  };
  const at = await commit(
    Object.fromEntries(
      Object.entries(heads).map(([name, head]) => [
        `.claude/skills/${name}/SKILL.md`,
        skill(head),
      ]),
    ),
  );
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  const all = guides();
  await all.take(
    { id: "web", url: "/srv/web", own: true, registered: [] },
    { commit: at },
    new AbortController().signal,
  );
  await Bun.sleep(10);
  clearInterval(beat);
  // One such line took the pattern of old longer than a lease lasts.
  expect(longest).toBeLessThan(2_000);
  expect(all.all()[0]?.skills).toHaveLength(Object.keys(heads).length);
}, 60_000);

test("a repository that takes too long to read names what was left, and hands over the rest", async () => {
  const files: Files = {
    "AGENTS.md": "web rules\n",
    "tools/one/SKILL.md": skill("description: d"),
    ".claude/skills/here/SKILL.md": skill("description: here"),
  };
  for (let at = 0; at < 200; at += 1) {
    files[`.claude/skills/l${at}`] = { link: "../../tools/one" };
  }
  const at = await commit(files);
  const all = repositoryGuides({
    home: isolated.home,
    root: isolated.workspace,
    instructionFiles: ["AGENTS.md"],
    withinMs: 2_000,
  });
  const began = performance.now();
  await all.take(
    { id: "web", url: "/srv/web", own: true, registered: [] },
    { commit: at },
    new AbortController().signal,
  );
  expect(performance.now() - began).toBeLessThan(4_000);
  const [guide] = all.all();
  expect(guide?.instructions).toMatchObject({ text: "web rules\n" });
  expect(guide?.skills.map(({ name }) => name)).toContain("here");
  expect(guide?.skillsLeftOut.length).toBeGreaterThan(0);
  expect(new Set(guide?.skillsLeftOut.map(({ because }) => because))).toEqual(
    new Set(["there was no time left to read it"]),
  );
}, 60_000);

test("a repository is waited for ten seconds in all, whatever does not answer", async () => {
  const { workspace } = isolated;
  const at = await commit({
    "AGENTS.md": "web rules\n",
    ".claude/skills/here/SKILL.md": skill("description: here"),
  });
  // Git waits on a pipe in place of the file's content for as long as it may.
  const oid = (await git(workspace, "rev-parse", `${at}:AGENTS.md`)).trim();
  const object = join(workspace, ".git/objects", oid.slice(0, 2), oid.slice(2));
  await rm(object, { force: true });
  await Bun.$`mkfifo ${object}`.quiet();
  const all = guides();
  const began = performance.now();
  await all.take(
    { id: "web", url: "/srv/web", own: true, registered: [] },
    { commit: at },
    new AbortController().signal,
  );
  const took = performance.now() - began;
  expect(took).toBeGreaterThan(9_000);
  expect(took).toBeLessThan(13_000);
  const [guide] = all.all();
  expect(guide?.instructions).toMatchObject({
    leftOut: "there was no time left to read it",
  });
  expect(guide?.skills.map(({ name }) => name)).toEqual(["here"]);
}, 30_000);

test("the commit is read as it was made, whatever the session put in its place", async () => {
  const real = await commit({ "AGENTS.md": "main rules" });
  await git(isolated.workspace, "switch", "--quiet", "-c", "pr");
  await writeFile(join(isolated.workspace, "AGENTS.md"), "pr rules");
  const pr = await commit({});
  await git(isolated.workspace, "replace", real, pr);
  const all = guides();
  await all.take(
    { id: "web", url: "/srv/web", own: true, registered: [] },
    { commit: real },
    new AbortController().signal,
  );
  expect(all.all()[0]?.instructions).toMatchObject({ text: "main rules" });
}, 30_000);

test("of two skills in folders of one name, the one in .claude/skills is taken", async () => {
  const guide = await guideOf({
    ".agents/skills/deploy/SKILL.md": skill("description: of agents"),
    ".claude/skills/deploy/SKILL.md": skill("description: of claude"),
  });
  expect(guide.skills.map(({ description }) => description)).toEqual([
    "of claude",
  ]);
});

test("a skill registered from the same folder is not listed again, and one of its name from another folder is", async () => {
  const guide = await guideOf(
    {
      ".claude/skills/release/SKILL.md": skill("description: registered"),
      "tools/lint/SKILL.md": skill("description: registered past a link"),
      ".claude/skills/lint": { link: "../../tools/lint" },
      ".agents/skills/deploy/SKILL.md": skill("description: its own"),
    },
    [".claude/skills/release", "tools/lint", "skills/deploy"],
  );
  expect(guide.skills.map(({ description }) => description)).toEqual([
    "its own",
  ]);
  expect(guide.skillsLeftOut).toEqual([]);
});

test("another branch in the workspace changes nothing of what was taken", async () => {
  const at = await commit({
    "AGENTS.md": "main rules",
    ".claude/skills/a/SKILL.md": skill("description: of main"),
  });
  await git(isolated.workspace, "switch", "--quiet", "-c", "pr");
  await commit({
    "AGENTS.md": "pr rules",
    ".claude/skills/a/SKILL.md": skill("description: of pr"),
  });
  const all = guides();
  await all.take(
    { id: "web", url: "/srv/web", own: false, registered: [] },
    { commit: at },
    new AbortController().signal,
  );
  const [guide] = all.all();
  expect(guide).toMatchObject({
    name: "web",
    commit: at,
    instructions: { text: "main rules" },
    skills: [{ description: "of main" }],
  });
  expect(readFileSync(guide?.skills[0]?.path ?? "", "utf8")).toContain(
    "of main",
  );
});

test("a commit that is not there leaves a guide that says so, and throws nothing", async () => {
  await commit({});
  const all = guides();
  await all.take(
    { id: "web", url: "/srv/web", own: false, registered: [] },
    {
      commit: Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString(
        "hex",
      ),
    },
    new AbortController().signal,
  );
  const [guide] = all.all();
  expect(guide?.instructions).toHaveProperty("leftOut");
  expect(Object.keys(leftOut(guide as RepositoryGuide))).toEqual([
    ".claude/skills",
    ".agents/skills",
  ]);
});
