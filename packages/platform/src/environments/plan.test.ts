import { expect, test } from "bun:test";
import type { GitHubHistoryReads } from "../action/ports/github-history.ts";
import { readEnvironmentPlan, secretsNamedIn } from "./plan.ts";

const branch = (files: Record<string, string>, commitSha = "c1") => ({
  getBranchHead: async () => ({ commitSha, treeSha: "t" }),
  readBlob: async (sha: string) => new TextEncoder().encode(files[sha]),
  // A blob's hash is its path here.
  history: {
    files: async () => ({
      whole: true,
      files: Object.entries(files).map(([path, text]) => ({
        path,
        sha: path,
        size: text.length,
      })),
    }),
  } as unknown as GitHubHistoryReads,
});
const CONFIG = `version: 1
tools: { node: "22" }
setup:
  - npm ci
  - run: npm run build
  - { run: "npm run db:migrate", when: [session_start] }
  - { run: "npm run both", when: [session_start, resume] }
  - { run: "npm run seed", when: on_request }
start:
  - npm run dev
`;
const planOf = async (files: Record<string, string>) => {
  const read = await readEnvironmentPlan(branch(files), "main", null);
  if (read === null) throw new Error("not read");
  return read.plan;
};

test("only the setup lines that name no moment are prepared with, not one that names both", async () => {
  const plan = await planOf({ ".werft/config.yaml": CONFIG });
  expect(plan.commands).toEqual(["npm ci", "npm run build"]);
  expect(plan.tools).toEqual([
    { tool: "node", version: "22", file: ".werft/config.yaml" },
  ]);
});

test("a config that is missing or wrong has nothing to prepare", async () => {
  expect((await planOf({ "package.json": "{}" })).commands).toEqual([]);
  expect(
    (await planOf({ ".werft/config.yaml": "version: 1\nsetup: 3\n" })).commands,
  ).toEqual([]);
});

test("the hash moves with the prepared lines, a lockfile and a tool version, and with nothing only a session runs", async () => {
  const files = { ".werft/config.yaml": CONFIG, "a/go.sum": "" };
  const { hash } = await planOf(files);
  const changed = async (over: Record<string, string>) =>
    (await planOf({ ...files, ...over })).hash !== hash;
  const config = (from: string, to: string) => ({
    ".werft/config.yaml": CONFIG.replace(from, to),
  });
  expect(await changed(config("- npm ci", "- npm install"))).toBe(true);
  expect(await changed(config('"22"', '"24"'))).toBe(true);
  expect(await changed({ "b/go.sum": "" })).toBe(true);
  expect(await changed(config("db:migrate", "db:push"))).toBe(false);
  expect(await changed(config("npm run dev", "npm start"))).toBe(false);
  expect(await changed({ "README.md": "new" })).toBe(false);
});

test("a branch still at the commit read before is not read again", async () => {
  expect(await readEnvironmentPlan(branch({}), "main", "c1")).toBeNull();
});

test("a secret is named only by its whole name, in a command or in env", () => {
  const named = (command: string, env = {}) =>
    secretsNamedIn({ commands: [command], env }, ["NPM_TOKEN", "KEY"]);
  expect(named("echo $NPM_TOKEN")).toEqual(["NPM_TOKEN"]);
  expect(named("x", { A: "${KEY}" })).toEqual(["KEY"]);
  expect(named("x", { KEY: "" })).toEqual(["KEY"]);
  expect(named("echo $MY_NPM_TOKEN $NPM_TOKEN_2 MONKEY")).toEqual([]);
});
