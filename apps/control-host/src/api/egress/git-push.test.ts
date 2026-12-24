import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type GitHubCeiling,
} from "@werft-ai/contracts";
import { connectionsOf, createGitPusher } from "@werft-ai/forge-github";
import {
  createGitHubGate,
  createPushExecutor,
  createPushRequestService,
  createPushSender,
  createSessionPush,
  type GitHubMcpSessionState,
  type PushOutcome,
  type PushRequestStore,
  repositoryBinding,
  type SessionCatalog,
  type SessionPushRecord,
  signBuiltinMcpGrant,
} from "@werft-ai/platform";
import { releasePolicy } from "@werft-ai/platform/testing/github";
import type { AttributionExpectation } from "@werft-ai/runtime-core";
import { defaultGitRunner, type GitCommandRunner } from "@werft-ai/system";
import { type FakeGitHub, startFakeGitHub } from "@werft-ai/testkit";
import { commitAll, runTestGit } from "@werft-ai/testkit/git-http";
import { routeGitPush } from "./git-push.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey
  .export({ type: "pkcs1", format: "pem" })
  .toString();

let github: FakeGitHub;
let root: string;
const servers: Array<{ stop(force?: boolean): void }> = [];

beforeAll(async () => {
  github = await startFakeGitHub({
    appId: 101,
    installationId: 202,
    publicKey: keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
  });
  root = await mkdtemp(join(tmpdir(), "git-push-test-"));
});
afterAll(async () => {
  for (const server of servers) server.stop(true);
  await github.stop();
  await rm(root, { force: true, recursive: true });
});

const PLATFORM_AUTHOR: AttributionExpectation = {
  author: { name: "platform", email: "platform@example.test" },
  coAuthor: null,
  agentSession: null,
};

type Session = {
  state: Partial<GitHubMcpSessionState> | null;
  lendRefusal: "not_lent" | "access_lost" | "budget_spent" | null;
  /** What the push request store says of the session. */
  policy: Record<string, unknown>;
  fenced: boolean;
  workflows: boolean;
  ceiling: GitHubCeiling;
  issued: AttributionExpectation[] | Error;
  /** The catalog's own branch of the repository. */
  base: string;
  /** Stands in front of the pusher's git. */
  git: GitCommandRunner;
};

const packet = (text: string) =>
  `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;

let made = 0;

/** A session with one repository, on the fake GitHub and in a working copy. */
async function session(change: Partial<Session> = {}) {
  made += 1;
  const name = `app-${made}`;
  const sessionId = `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`;
  const attemptId = crypto.randomUUID();
  const settings: Session = {
    state: {},
    lendRefusal: null,
    policy: {},
    fenced: true,
    workflows: false,
    ceiling: GITHUB_CEILING_NONE,
    issued: [],
    base: "main",
    git: defaultGitRunner,
    ...change,
  };
  const directory = join(root, name);
  const work = join(directory, "work");
  const spool = join(directory, "spool");
  await mkdir(work, { recursive: true });
  await mkdir(spool);
  await runTestGit(["init", "--quiet", "--initial-branch", "main"], work);
  const git = async (...args: string[]) =>
    (await runTestGit(args, work)).trim();
  const commit = async (
    files: Record<string, string>,
    author?: AttributionExpectation["author"],
  ) => {
    for (const [path, contents] of Object.entries(files)) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await writeFile(join(work, path), contents);
    }
    await commitAll(
      work,
      "change",
      author && {
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
      },
    );
    return await git("rev-parse", "HEAD");
  };
  const bundleOf = async (branch: string) => {
    const file = join(directory, "out.bundle");
    await git("bundle", "create", "--quiet", file, branch);
    return {
      bytes: await Bun.file(file).bytes(),
      ref: `refs/heads/${branch}`,
      sha256: "",
      commit: await git("rev-parse", branch),
    };
  };
  await github.createRepository("acme", name, { "README.md": "hello\n" });
  const first = await commit({ "README.md": "hello\n" });
  await github.seedBranch("acme", name, "main", await bundleOf("main"));

  const catalog: SessionCatalog = {
    connections: {},
    repositories: {
      app: {
        url: `${github.origin}/acme/${name}.git`,
        branch: settings.base,
        auth: {
          kind: "github_app",
          app_id: 101,
          installation_id: 202,
          api_base: github.origin,
          value: privateKey,
          ref: { stored: "repository:app" },
        },
      },
    },
  };
  const entry = catalog.repositories.app;
  if (entry === undefined) throw new Error("no repository");
  const release = { id: crypto.randomUUID() };
  const gate = createGitHubGate({
    catalog,
    connections: connectionsOf(catalog),
    store: {
      context: async () => ({
        ownerId: "owner-a",
        sessionId,
        repositoryId: "app",
        attachedRepositoryIds: null,
        repository: { url: entry.url, branch: entry.branch },
        startedBy: null,
        agent: null,
        release,
        policy: releasePolicy({
          repositories: ["app"],
          features: { ...GITHUB_FEATURES_NONE, workflows: settings.workflows },
          actions_allow: [],
        }),
        ceiling: settings.ceiling,
        repositoryCeiling: {
          repository_ids: ["app"],
          github_app_repositories: "listed" as const,
        },
        ceilingRevision: 0,
      }),
      findDispatch: async () => null,
      ownPullRequest: async () => null,
      recordReceipt: async () => crypto.randomUUID(),
    },
  });
  const attributions = {
    record: async () => {},
    recordTurnCoAuthor: async () => {},
    list: async () => {
      if (settings.issued instanceof Error) throw settings.issued;
      return settings.issued;
    },
  };
  const argv: string[][] = [];
  const pusher = createGitPusher({
    gitRunner: (args, options) => {
      argv.push([...args]);
      return settings.git(args, options);
    },
    internalOrigins: ["http://proxy.internal:3129"],
  });
  const logger = { info: () => {}, warn: () => {}, error: () => {} } as never;
  const records: SessionPushRecord[] = [];
  const calls: string[] = [];
  const push = createSessionPush({
    store: {
      sessionState: async () =>
        settings.state === null
          ? null
          : ({
              ownerId: "owner-a",
              agentId: "agent-a",
              actor: {
                principal: { kind: "user", id: "user-a" },
                actor_user_id: "user-a",
                agent_id: "agent-a",
              },
              readsOnly: false,
              requesterRefusal: null,
              turnId: "1",
              ...settings.state,
            } as GitHubMcpSessionState),
      recordToolCall: async ({ tool }) => {
        if (!settings.fenced) return { outcome: "fenced" } as never;
        calls.push(tool);
        return { outcome: "recorded", receiptId: crypto.randomUUID() };
      },
      recordRequesterRefusal: async ({ reason }) => {
        calls.push(`refused: ${reason}`);
      },
    },
    lendRefusal: async () => settings.lendRefusal,
    pushRequests: (authorization) =>
      createPushRequestService({
        authorization,
        store: {
          findSession: async () => ({
            repositoryId: "app",
            attached: null,
            push: "allow",
            policyApproval: {
              releaseId: release.id,
              source: "agent",
              settingsRevision: 3,
            },
            policyFields: {
              policy_source: "agent",
              agent_settings_revision: 3,
            },
            ...settings.policy,
          }),
        } as unknown as PushRequestStore,
        intents: undefined as never,
        source: undefined as never,
        catalog,
      }),
    record: async (record) => {
      records.push(record);
    },
    sender: createPushSender({ gate, pusher, attributions, logger }),
    receiver: pusher,
    logger,
    tempRoot: spool,
  });
  const grantKey = randomBytes(32);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: routeGitPush(
      { push, grantKey, logger },
      async () => new Response("not a push", { status: 418 }),
    ),
  });
  servers.push(server);
  const authorization = () =>
    `Bearer ${signBuiltinMcpGrant(grantKey, { sessionId, attemptId }, Date.now())}`;
  const url = `http://127.0.0.1:${server.port}/git-push/app`;

  return {
    settings,
    name,
    sessionId,
    first,
    git,
    commit,
    bundleOf,
    argv,
    records,
    calls,
    url,
    authorization,
    left: () => readdir(spool),
    remote: () => github.refs("acme", name),
    /** Pushes the fake GitHub was sent for this repository. */
    sentTo: () =>
      github.gitRequests.filter(
        (request) =>
          request.push &&
          request.method === "POST" &&
          request.path.startsWith(`/acme/${name}.git/`),
      ),
    /** The session's own client: its exit code and what it printed. */
    async gitPush(...args: string[]) {
      const child = Bun.spawn(
        [
          "git",
          "-c",
          `http.extraHeader=Authorization: ${authorization()}`,
          "push",
          url,
          ...args,
        ],
        {
          cwd: work,
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: work,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_TERMINAL_PROMPT: "0",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [said, code] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { code, said };
    },
    /** A push request written by hand, for what no git client would send. */
    async raw(
      commands: Array<[from: string, to: string, ref: string]>,
      pack: Uint8Array,
    ) {
      const lines = commands.map(([from, to, ref], at) =>
        packet(`${from} ${to} ${ref}${at === 0 ? "\0report-status" : ""}\n`),
      );
      const response = await fetch(`${url}/git-receive-pack`, {
        method: "POST",
        headers: { authorization: authorization() },
        body: Buffer.concat([Buffer.from(`${lines.join("")}0000`), pack]),
      });
      return await response.text();
    },
    /** The objects of `commit` that `without` does not hold. */
    async pack(commit: string, without: string) {
      const child = Bun.spawn(
        ["git", "pack-objects", "--revs", "--stdout", "--quiet"],
        { cwd: work, stdin: Buffer.from(`${commit}\n^${without}\n`) },
      );
      return await new Response(child.stdout).bytes();
    },
    async advertised() {
      const response = await fetch(
        `${url}/info/refs?service=git-receive-pack`,
        { headers: { authorization: authorization() } },
      );
      return await response.text();
    },
    /** The same commit through a push request, the platform's other way. */
    async pushRequest(branch: string): Promise<PushOutcome | undefined> {
      const bundle = await bundleOf("main");
      let ended: PushOutcome | undefined;
      const executor = createPushExecutor({
        store: {
          claimNextApproved: async () => ({
            id: crypto.randomUUID(),
            ownerId: "owner-a",
            sessionId,
            repositoryId: "app",
            repositoryBinding: repositoryBinding("app", entry),
            checkpointRevision: 1,
            gitCommit: bundle.commit,
            targetBranch: branch,
            attempt: 1,
          }),
          finish: async (_job: unknown, outcome: PushOutcome) => {
            ended = outcome;
            return true;
          },
        } as unknown as PushRequestStore,
        catalog,
        gate,
        bundles: {
          async spoolPushBundles({ directory: into }) {
            const file = join(into, "push.bundle");
            await writeFile(file, bundle.bytes);
            return { status: "ready", files: [file] };
          },
        },
        pusher,
        attributions,
        logger,
        tempRoot: spool,
      });
      await executor.runOnce();
      return ended;
    },
  };
}

const NONE = "0".repeat(40);

describe("[보안] a session's own git push", () => {
  test("reaches GitHub in the App's name, with a write token for that one repository, and leaves its line", async () => {
    const own = await session();
    const commit = await own.commit({ "a.txt": "a\n" });
    const tokens = github.tokenRequests.length;
    const pushed = await own.gitPush("HEAD:refs/heads/topic");
    expect(pushed.said).toContain("[new branch]");
    expect(pushed.code).toBe(0);
    expect(await own.remote()).toEqual({
      "refs/heads/main": own.first,
      "refs/heads/topic": commit,
    });
    // A token GitHub issued, not what the client carried.
    expect(own.sentTo()).toMatchObject([{ token: expect.any(Number) }]);
    expect(
      new Set(
        github.tokenRequests
          .slice(tokens)
          .map((request) => JSON.stringify(request.body)),
      ),
    ).toContain(
      JSON.stringify({
        repositories: [own.name],
        permissions: { contents: "write" },
      }),
    );
    expect(own.calls).toEqual(["git_push"]);
    expect(own.records).toEqual([
      expect.objectContaining({
        sessionId: own.sessionId,
        turnId: "1",
        repositoryId: "app",
        command: { ref: "refs/heads/topic", commit },
        reason: null,
        outcome: expect.objectContaining({
          state: "pushed",
          previousCommit: null,
        }),
      }),
    ]);

    const next = await own.commit({ "a.txt": "b\n" });
    expect((await own.gitPush("HEAD:refs/heads/topic")).code).toBe(0);
    expect(own.records.at(-1)).toMatchObject({
      command: { commit: next },
      outcome: { state: "pushed", previousCommit: commit },
    });
    // A branch on a commit GitHub has already: the client sends no object.
    expect((await own.gitPush("HEAD~1:refs/heads/older")).code).toBe(0);
    expect((await own.remote())["refs/heads/older"]).toBe(commit);
    expect(await own.left()).toEqual([]);
  });

  test("pushes several branches at once, each judged alone, and a body sent in chunks", async () => {
    const own = await session();
    // Past git's 1 MiB http.postBuffer, so it probes and sends chunks.
    await own.commit({
      "big.bin": randomBytes(1_200_000).toString("base64"),
    });
    await own.git("tag", "v1");
    const pushed = await own.gitPush(
      "HEAD:refs/heads/one",
      "HEAD:refs/heads/main",
      "refs/tags/v1",
    );
    expect(pushed.code).not.toBe(0);
    expect(pushed.said).toMatch(/\[new branch\].*one/);
    expect(pushed.said).toContain("default branch");
    expect(pushed.said).toContain("never a tag");
    expect(await own.remote()).toEqual({
      "refs/heads/main": own.first,
      "refs/heads/one": await own.git("rev-parse", "HEAD"),
    });
    expect(own.records.map(({ outcome }) => outcome.state)).toEqual([
      "failed",
      "pushed",
      "failed",
    ]);
  });

  test("a branch is not deleted and a tag not pushed, with the reason", async () => {
    const own = await session();
    await own.commit({ "a.txt": "a\n" });
    expect((await own.gitPush("HEAD:refs/heads/topic")).code).toBe(0);
    const before = await own.remote();
    const deleted = await own.gitPush("--delete", "topic");
    expect(deleted.code).not.toBe(0);
    expect(deleted.said).toContain("branches are not deleted from a session");
    await own.git("tag", "v1");
    const tagged = await own.gitPush("v1");
    expect(tagged.code).not.toBe(0);
    expect(tagged.said).toContain("never a tag");
    expect(await own.remote()).toEqual(before);
    expect(own.sentTo()).toHaveLength(1);
    expect(own.records.slice(1).map(({ outcome }) => outcome)).toMatchObject([
      { state: "failed", refusal: "target_refused" },
      { state: "failed", refusal: "target_refused" },
    ]);
  });

  describe("a push that would drop commits of a branch does not go, however it is forced", () => {
    const unread: GitCommandRunner = async (args, options) =>
      args.includes("--is-ancestor")
        ? { exitCode: 128, stdout: "", stderr: "" }
        : defaultGitRunner(args, options);
    const forms: Array<
      [string, (from: string, branch: string, there: string) => string[]]
    > = [
      ["--force", (from, branch) => ["--force", `${from}:${branch}`]],
      [
        "--force-with-lease, on the commit that is there",
        (from, branch, there) => [
          `--force-with-lease=${branch}:${there}`,
          `${from}:${branch}`,
        ],
      ],
      ["a + refspec", (from, branch) => [`+${from}:${branch}`]],
    ];
    for (const [form, args] of forms) {
      test(form, async () => {
        const own = await session();
        await own.commit({ "a.txt": "a\n" });
        const there = await own.commit({ "a.txt": "b\n" });
        const branches = [`agent/${own.sessionId}`, "topic"].map(
          (name) => `refs/heads/${name}`,
        );
        for (const branch of branches) {
          expect((await own.gitPush(`HEAD:${branch}`)).code).toBe(0);
        }
        const before = await own.remote();
        await own.git("checkout", "--quiet", "-b", "rewritten", "HEAD~1");
        await own.commit({ "a.txt": "c\n" });
        const refused = async (from: string, branch: string) => {
          const pushed = await own.gitPush(...args(from, branch, there));
          expect(pushed.code).not.toBe(0);
          expect(pushed.said).toContain(
            "the platform never force-pushes; fetch the branch, build on it and push again",
          );
          expect(own.records.at(-1)?.outcome).toMatchObject({
            state: "failed",
            refusal: "non_fast_forward",
          });
        };
        for (const branch of branches) {
          await refused("rewritten", branch);
          await refused("rewritten~1", branch);
        }
        // What cannot be told to build on the branch does not go either.
        own.settings.git = unread;
        await own.git("checkout", "--quiet", "main");
        await own.commit({ "a.txt": "d\n" });
        await refused("main", "refs/heads/topic");
        expect(await own.remote()).toEqual(before);
        expect(own.sentTo()).toHaveLength(branches.length);
        // Seven pushes, each of several git processes.
      }, 30_000);
    }
  });

  describe("answers as a push request does on the same commit, branch and settings", () => {
    const workflowRefused: GitCommandRunner = (args, options) =>
      args.includes("push")
        ? Promise.resolve({
            exitCode: 1,
            stdout: `!\t${args.at(-1)}\t[remote rejected] (refusing to allow a GitHub App to create or update workflow \`.github/workflows/x.yml\` without \`workflows\` permission)\n`,
            stderr: "",
          })
        : defaultGitRunner(args, options);
    type Own = Awaited<ReturnType<typeof session>>;
    /** A person's commit under the session's, on `feature` of `repository`. */
    const personsBranch = async (own: Own, repository = own.name) => {
      const commit = await own.commit({ "person.txt": "p\n" });
      await github.seedBranch(
        "acme",
        repository,
        "feature",
        await own.bundleOf("main"),
      );
      return commit;
    };
    const branchesUnread: GitCommandRunner = (args, options) =>
      args.includes("+refs/heads/*:refs/push/branches/*")
        ? Promise.resolve({ exitCode: 128, stdout: "", stderr: "" })
        : defaultGitRunner(args, options);
    const cases: Array<{
      name: string;
      change?: Partial<Session>;
      files?: Record<string, string>;
      /** Who the session's own commit is by; absent, not the issued author. */
      by?: AttributionExpectation["author"];
      remote?: (own: Own, branch: string) => Promise<unknown>;
      orphan?: true;
      ends: Record<string, unknown>;
      said?: string;
    }> = [
      { name: "a new branch", ends: { state: "pushed", previousCommit: null } },
      {
        name: "a branch that fast-forwards",
        remote: async (own, branch) =>
          github.seedBranch("acme", own.name, branch, {
            ...(await own.bundleOf("main")),
          }),
        ends: { state: "pushed", previousCommit: expect.any(String) },
      },
      {
        name: "a branch that moved on",
        remote: (own, branch) =>
          github.writeUnrelatedCommit("acme", own.name, branch),
        ends: { state: "failed", refusal: "non_fast_forward" },
        said: "never force-pushes",
      },
      {
        name: "a history of another repository",
        orphan: true,
        ends: { state: "failed", refusal: "unrelated_history" },
        said: "shares no history",
      },
      {
        name: "a commit without the issued author",
        change: { issued: [PLATFORM_AUTHOR] },
        ends: { state: "failed", refusal: "attribution_mismatch" },
        said: "author, committer",
      },
      {
        name: "work on top of a person's branch",
        change: { issued: [PLATFORM_AUTHOR] },
        by: PLATFORM_AUTHOR.author,
        remote: (own) => personsBranch(own),
        ends: { state: "pushed", previousCommit: null },
      },
      {
        name: "a commit without the issued author on top of a person's branch",
        change: { issued: [PLATFORM_AUTHOR] },
        remote: (own) => personsBranch(own),
        ends: {
          refusal: "attribution_mismatch",
          mismatches: [
            { commit: expect.any(String), problems: ["author", "committer"] },
          ],
        },
      },
      {
        name: "another's commit the repository does not have",
        change: { issued: [PLATFORM_AUTHOR] },
        by: PLATFORM_AUTHOR.author,
        remote: (own) => own.commit({ "person.txt": "p\n" }),
        ends: { refusal: "attribution_mismatch" },
      },
      {
        name: "another's commit only a pull request's ref has",
        change: { issued: [PLATFORM_AUTHOR] },
        by: PLATFORM_AUTHOR.author,
        remote: async (own) => {
          const commit = await personsBranch(own);
          const set = (ref: string, to: string | null) =>
            github.setRef("acme", own.name, ref, to);
          await set("refs/pull/1/head", commit);
          await set("refs/heads/feature", null);
        },
        ends: { refusal: "attribution_mismatch" },
      },
      {
        name: "another's commit only another repository's branch has",
        change: { issued: [PLATFORM_AUTHOR] },
        by: PLATFORM_AUTHOR.author,
        remote: async (own) => {
          const other = `${own.name}-other`;
          await github.createRepository("acme", other, { "README.md": "x\n" });
          await personsBranch(own, other);
        },
        ends: { refusal: "attribution_mismatch" },
      },
      {
        name: "work on top of a person's branch while the branches cannot be read",
        change: { issued: [PLATFORM_AUTHOR], git: branchesUnread },
        by: PLATFORM_AUTHOR.author,
        remote: (own) => personsBranch(own),
        ends: { state: "failed", refusal: "push_failed" },
      },
      {
        name: "a lockfile with the installation's own address",
        files: {
          "bun.lock": "http://proxy.internal:3129/packages/npm/left-pad\n",
        },
        ends: {
          state: "failed",
          refusal: "internal_registry_address",
          files: ["bun.lock"],
        },
        said: "bun.lock",
      },
      {
        name: "a workflow file with workflows off",
        change: { git: workflowRefused },
        ends: { refusal: "push_failed", reasonCode: "workflows_both_off" },
        said: "no workflows permission (workflows_both_off)",
      },
      {
        name: "a workflow file GitHub refuses with workflows on",
        change: {
          git: workflowRefused,
          workflows: true,
          ceiling: { ...GITHUB_CEILING_NONE, workflows: true },
        },
        ends: {
          refusal: "push_failed",
          reasonCode: "workflows_permission_missing",
        },
        said: "workflows_permission_missing",
      },
    ];
    for (const each of cases) {
      const { name, change, files, by, remote, orphan, ends, said } = each;
      test(name, async () => {
        const prepare = async () => {
          const own = await session(change);
          const branch = `agent/${own.sessionId}`;
          await remote?.(own, branch);
          if (orphan) {
            await own.git("checkout", "--quiet", "--orphan", "fresh");
            await own.commit({ "other.txt": "x\n" });
            await own.git("branch", "--force", "main", "fresh");
          } else await own.commit(files ?? { "a.txt": "a\n" }, by);
          return { own, branch };
        };
        const [one, two] = [await prepare(), await prepare()];
        const requested = await one.own.pushRequest(one.branch);
        // Forced, or git itself would not send what does not fast-forward.
        const pushed = await two.own.gitPush(`+main:refs/heads/${two.branch}`);
        expect(requested).toMatchObject(ends);
        expect(two.own.records.at(-1)?.outcome).toMatchObject(ends);
        expect(pushed.code === 0).toBe(ends.state === "pushed");
        if (said !== undefined) expect(pushed.said).toContain(said);
        const of = (refs: Record<string, string>, branch: string) =>
          refs[`refs/heads/${branch}`] !== undefined;
        expect(of(await one.own.remote(), one.branch)).toBe(
          of(await two.own.remote(), two.branch),
        );
        expect(one.own.sentTo()).toHaveLength(two.own.sentTo().length);
      });
    }

    test("the default branch, GitHub's and the catalog's own", async () => {
      const own = await session({ base: "release" });
      await own.commit({ "a.txt": "a\n" });
      for (const branch of ["main", "release"]) {
        const pushed = await own.gitPush(`HEAD:refs/heads/${branch}`);
        expect(pushed.code).not.toBe(0);
        expect(pushed.said).toContain("default branch");
        expect(own.records.at(-1)?.outcome).toMatchObject({
          refusal: "default_branch",
        });
      }
      expect(own.sentTo()).toEqual([]);
      expect(await own.remote()).toEqual({ "refs/heads/main": own.first });
    });
  });

  describe("what was checked is what goes", () => {
    test("exactly the commit named, to exactly the ref named", async () => {
      const own = await session();
      const commit = await own.commit({ "a.txt": "a\n" });
      await own.gitPush("HEAD:refs/heads/topic");
      const sent = own.argv.filter((args) => args.includes("push"));
      expect(sent.map((args) => args.at(-1))).toEqual([
        `${commit}:refs/heads/topic`,
      ]);
      expect(sent.flat()).not.toContain("--force");

      // One commit named, another sent: the name decides, and it is nowhere.
      const other = await own.commit({ "a.txt": "b\n" });
      const pack = await own.pack(other, commit);
      const absent = "1".repeat(40);
      const answer = await own.raw([[NONE, absent, "refs/heads/x"]], pack);
      expect(answer).toContain("ng refs/heads/x ");
      // A ref git would split into two halves of a refspec.
      const split = await own.raw(
        [[NONE, other, "refs/heads/x:refs/heads/main"]],
        pack,
      );
      expect(split).toContain("ng refs/heads/x:refs/heads/main");
      expect(await own.remote()).toEqual({
        "refs/heads/main": own.first,
        "refs/heads/topic": commit,
      });
      expect(own.sentTo()).toHaveLength(1);
    });

    const failing =
      (wanted: string): GitCommandRunner =>
      async (args, options) =>
        args.includes(wanted)
          ? { exitCode: 128, stdout: "", stderr: "" }
          : defaultGitRunner(args, options);
    const unchecked: Array<[string, Partial<Session>]> = [
      ["the pack does not index", { git: failing("index-pack") }],
      ["the commits do not walk", { git: failing("rev-list") }],
      [
        "the list of commits is cut off",
        {
          git: async (args, options) => ({
            ...(await defaultGitRunner(args, options)),
            ...(args.includes("--missing=print") ? { truncated: true } : {}),
          }),
        },
      ],
      ["the new lines do not read", { git: failing("diff") }],
      ["the remote does not list", { git: failing("--symref") }],
      ["the ledger does not answer", { issued: new Error("down") }],
    ];
    for (const [why, change] of unchecked) {
      test(`nothing goes when ${why}`, async () => {
        const own = await session(change);
        await own.commit({ "a.txt": "a\n" });
        const pushed = await own.gitPush("HEAD:refs/heads/topic");
        expect(pushed.code).not.toBe(0);
        expect(pushed.said).toContain("[remote rejected]");
        expect(own.sentTo()).toEqual([]);
        expect(await own.remote()).toEqual({ "refs/heads/main": own.first });
        expect(own.records.at(-1)?.outcome).toMatchObject({
          state: "failed",
          refusal: "push_failed",
        });
        expect(await own.left()).toEqual([]);
      });
    }

    test("a branch that moves between the check and the send keeps its commits", async () => {
      for (const there of [true, false]) {
        const own = await session();
        await own.commit({ "a.txt": "a\n" });
        if (there) await own.gitPush("HEAD:refs/heads/topic");
        await own.commit({ "a.txt": "b\n" });
        let theirs = "";
        own.settings.git = async (args, options) => {
          if (args.includes("push")) {
            theirs = await github.writeUnrelatedCommit(
              "acme",
              own.name,
              "topic",
            );
          }
          return defaultGitRunner(args, options);
        };
        const pushed = await own.gitPush("HEAD:refs/heads/topic");
        expect(pushed.code).not.toBe(0);
        expect(theirs).not.toBe("");
        expect((await own.remote())["refs/heads/topic"]).toBe(theirs);
        expect(own.records.at(-1)?.outcome).toMatchObject({
          state: "failed",
          refusal: "non_fast_forward",
        });
      }
    });

    test("a shallow copy's push builds on what GitHub has, and a stray body on nothing", async () => {
      const own = await session();
      const second = await own.commit({ "a.txt": "a\n" });
      await own.gitPush("HEAD:refs/heads/topic");
      const third = await own.commit({ "a.txt": "b\n" });
      const response = await fetch(`${own.url}/git-receive-pack`, {
        method: "POST",
        headers: { authorization: own.authorization() },
        body: Buffer.concat([
          Buffer.from(
            `${packet(`shallow ${second}\n`)}${packet(`${second} ${third} refs/heads/topic\0report-status\n`)}0000`,
          ),
          await own.pack(third, second),
        ]),
      });
      expect(await response.text()).toContain("ok refs/heads/topic");
      for (const body of ["", "zzzz", "0010not a command", "ffff"]) {
        const stray = await fetch(`${own.url}/git-receive-pack`, {
          method: "POST",
          headers: { authorization: own.authorization() },
          body,
        });
        expect(await stray.text()).toContain("could not be read");
      }
      expect(own.sentTo()).toHaveLength(2);
    });
  });

  describe("goes nowhere, asked for its refs or sent alone, when", () => {
    const rows: Array<[string, Partial<Session>, string]> = [
      [
        "the App's name is not lent: GitHub off, an archived agent, a private session",
        { lendRefusal: "not_lent" },
        "does not reach GitHub here",
      ],
      [
        "whoever asked lost the session",
        { lendRefusal: "access_lost" },
        "can no longer use this session",
      ],
      [
        "the monthly budget is 0 or spent",
        { lendRefusal: "budget_spent" },
        "monthly budget is 0 or spent",
      ],
      [
        "a guest or someone unconfirmed took part",
        { state: { requesterRefusal: "attempt_outside_requester" } },
        "guest or someone who could not be confirmed",
      ],
      ["a look-around run asks", { state: { readsOnly: true } }, "only reads"],
      ["no turn runs", { state: { turnId: null } }, "only while a turn runs"],
      ["nobody stands behind it", { state: { actor: null } }, "does not reach"],
      ["the session has no agent", { state: null }, "does not reach"],
      [
        "the push policy is not allow",
        { policy: { push: "deny" } },
        "do not let this session push",
      ],
      [
        "the repository is not the agent's",
        { policy: { repositoryId: null, github: null } },
        "do not let this session push",
      ],
      ["the session is stopped", { policy: { stopped: true } }, "stopped"],
      [
        "the agent was deleted",
        { policy: { agentDeleted: true } },
        "agent_deleted",
      ],
    ];
    for (const [when, change, said] of rows) {
      test(when, async () => {
        const own = await session(change);
        const commit = await own.commit({ "a.txt": "a\n" });
        const tokens = github.tokenRequests.length;
        const advertised = await own.advertised();
        expect(advertised.slice(4, 8)).toBe("ERR ");
        expect(advertised).toContain(said);
        const answer = await own.raw(
          [[NONE, commit, "refs/heads/topic"]],
          await own.pack(commit, own.first),
        );
        expect(answer).toContain("ng refs/heads/topic ");
        expect(answer).toContain(said);
        expect(github.tokenRequests).toHaveLength(tokens);
        expect(own.argv).toEqual([]);
        expect(own.calls).not.toContain("git_push");
        // A refusal of the policy's leaves its receipt, one of who asked its own.
        const policy = change.policy !== undefined;
        expect(own.records).toHaveLength(policy ? 2 : 0);
      });
    }

    test("the attempt no longer holds the session", async () => {
      const own = await session({ fenced: false });
      await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush("HEAD:refs/heads/topic");
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("no longer holds the session");
      expect(own.sentTo()).toEqual([]);
    });

    test("no grant of this listener's comes with it, and other paths are not taken", async () => {
      const own = await session();
      for (const authorization of [
        undefined,
        "Bearer something",
        `Bearer ${signBuiltinMcpGrant(randomBytes(32), { sessionId: own.sessionId, attemptId: "a" }, Date.now())}`,
      ]) {
        const response = await fetch(
          `${own.url}/info/refs?service=git-receive-pack`,
          { headers: authorization === undefined ? {} : { authorization } },
        );
        expect(response.status).toBe(401);
      }
      expect((await fetch(`${own.url}/git-upload-pack`)).status).toBe(418);
      expect(own.argv).toEqual([]);
    });
  });
});
