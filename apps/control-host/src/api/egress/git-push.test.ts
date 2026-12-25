import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type GitHubCeiling,
} from "@werft-ai/contracts";
import { createPostgresAgentPushedBranches } from "@werft-ai/db";
import { connectionsOf, createGitPusher } from "@werft-ai/forge-github";
import {
  type AgentPushedBranches,
  createAuthorizationPolicy,
  createGitHubGate,
  createPullRequestService,
  createPushExecutor,
  createPushRequestService,
  createPushSender,
  createSessionPush,
  GitHubGateError,
  type GitHubMcpSessionState,
  type PullRequestStore,
  type PushCommand,
  type PushOutcome,
  type PushRequestStore,
  repositoryBinding,
  type SessionCatalog,
  type SessionPushRecord,
  signBuiltinMcpGrant,
} from "@werft-ai/platform";
import { releasePolicy } from "@werft-ai/platform/testing/github";
import { inProcessPushScanner } from "@werft-ai/platform/testing/push-scan";
import type { AttributionExpectation } from "@werft-ai/runtime-core";
import { defaultGitRunner, type GitCommandRunner } from "@werft-ai/system";
import {
  type FakeGitHub,
  startFakeGitHub,
  testCaller,
} from "@werft-ai/testkit";
import {
  commitAll,
  type GitHttpServer,
  runTestGit,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { routeGitPush } from "./git-push.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey
  .export({ type: "pkcs1", format: "pem" })
  .toString();

let github: FakeGitHub;
let database: PGlite;
let pushedBranches: AgentPushedBranches;
let root: string;
const servers: GitHttpServer[] = [];

beforeAll(async () => {
  github = await startFakeGitHub({
    appId: 101,
    installationId: 202,
    publicKey: keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
  });
  root = await mkdtemp(join(tmpdir(), "git-push-test-"));
  database = await migratedPGlite();
  pushedBranches = createPostgresAgentPushedBranches(
    drizzle(database) as never,
  );
});
afterAll(async () => {
  for (const server of servers) await server.stop();
  await github.stop();
  await database.close();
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
  /** Fails what the session is judged on. */
  unjudged: boolean;
  /** Fails the record of the branches agents pushed to. */
  unrecorded: boolean;
  /** Fails the session's own record of its pushes, at one of its ends. */
  unwritten: "begin" | "end" | null;
  /** What the secret scan finds, or answers instead. */
  scan: NonNullable<Parameters<typeof inProcessPushScanner>[0]>;
};

type Push = ReturnType<typeof createSessionPush>;
type Deps = Parameters<typeof createSessionPush>[0];

/** One host's push for several sessions, as the API has it. */
function sharedHost() {
  const of = new Map<string, Deps>();
  const at = (sessionId: string) => {
    const deps = of.get(sessionId);
    if (deps === undefined) throw new Error("no such session");
    return deps;
  };
  let push: Push | undefined;
  return (sessionId: string, deps: Deps): Push => {
    of.set(sessionId, deps);
    push ??= createSessionPush({
      ...deps,
      store: {
        sessionState: (id, attempt) => at(id).store.sessionState(id, attempt),
        recordToolCall: (input) =>
          at(input.sessionId).store.recordToolCall(input),
        recordRequesterRefusal: (input) =>
          at(input.sessionId).store.recordRequesterRefusal(input),
      },
      lendRefusal: (attempt) => at(attempt.sessionId).lendRefusal(attempt),
      pushRequests: (authorization) => ({
        judgeSessionPush: (actor, id, repository) =>
          at(id)
            .pushRequests(authorization)
            .judgeSessionPush(actor, id, repository),
      }),
      records: {
        begin: (record) => at(record.sessionId).records.begin(record),
        end: (record) => at(record.sessionId).records.end(record),
      },
      sender: {
        access: (target) => at(target.sessionId).sender.access(target),
        send: (target, ...rest) =>
          at(target.sessionId).sender.send(target, ...rest),
      },
    });
    return push;
  };
}

const packet = (text: string) =>
  `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;

let made = 0;

/** A session with one repository, on the fake GitHub and in a working copy. */
async function session(
  change: Partial<Session> = {},
  host: {
    pushTimeMs?: number;
    push?: (sessionId: string, deps: Deps) => Push;
  } = {},
) {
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
    unjudged: false,
    unrecorded: false,
    unwritten: null,
    scan: {},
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
  const connect = connectionsOf(catalog);
  const gate = createGitHubGate({
    catalog,
    // The fake serves on localhost; workflows run on github.com only.
    connections: (id, role) => {
      const found = connect(id, role);
      return found?.kind === "fixed"
        ? { ...found, connection: { ...found.connection, githubCom: true } }
        : found;
    },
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
          features: {
            ...GITHUB_FEATURES_NONE,
            workflows: settings.workflows,
            actions: true,
            merge: true,
          },
          actions_allow: [
            { workflow: "ci.yml", ref: "release/*" },
            { workflow: "ci.yml", ref: "main" },
          ],
        }),
        ceiling: { ...settings.ceiling, actions: true, merge: true },
        repositoryCeiling: {
          repository_ids: ["app"],
          github_app_repositories: "listed" as const,
        },
        ceilingRevision: 0,
      }),
      findDispatch: async () => null,
      holdForRun: async (...branch) => {
        if (settings.unrecorded) throw new Error("down");
        return await pushedBranches.holdForRun(...branch);
      },
      ownPullRequest: async () => ({ repositoryId: "app", opened: true }),
      recordReceipt: async () => crypto.randomUUID(),
    },
  });
  const branches = {
    markPushed: async (repository: number, branch: string) => {
      if (settings.unrecorded) throw new Error("down");
      return await pushedBranches.markPushed(repository, branch);
    },
    startMerge: async (repository: number, branch: string) => {
      if (settings.unrecorded) throw new Error("down");
      return await pushedBranches.startMerge(repository, branch);
    },
    endMerge: pushedBranches.endMerge,
  };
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
    scanner: inProcessPushScanner(settings.scan),
  });
  const logger = { info: () => {}, warn: () => {}, error: () => {} } as never;
  const records: SessionPushRecord[] = [];
  /** What was on record ahead of each send, and GitHub's refs at the time. */
  const begun: Array<
    PushCommand & {
      id: string;
      previousCommit: string | null;
      remote: Record<string, string>;
    }
  > = [];
  const calls: string[] = [];
  let judged = 0;
  const deps: Deps = {
    ...(host.pushTimeMs === undefined ? {} : { pushTimeMs: host.pushTimeMs }),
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
    lendRefusal: async () => {
      judged += 1;
      if (settings.unjudged) throw new Error("down");
      return settings.lendRefusal;
    },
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
    records: {
      begin: async ({ command, previousCommit }) => {
        if (settings.unwritten === "begin") throw new Error("down");
        const id = crypto.randomUUID();
        begun.push({
          id,
          ...command,
          previousCommit,
          remote: await github.refs("acme", name),
        });
        return id;
      },
      end: async (record) => {
        if (settings.unwritten === "end") throw new Error("down");
        records.push(record);
      },
    },
    sender: createPushSender({ gate, pusher, attributions, branches, logger }),
    receiver: pusher,
    logger,
    tempRoot: spool,
  };
  const push = (host.push ?? ((_, own) => createSessionPush(own)))(
    sessionId,
    deps,
  );
  const grantKey = randomBytes(32);
  const server = await startGitHttpServer({
    intercept: routeGitPush(
      { push, grantKey, logger },
      async () => new Response("not a push", { status: 418 }),
    ),
  });
  servers.push(server);
  const authorization = () =>
    `Bearer ${signBuiltinMcpGrant(grantKey, { sessionId, attemptId }, Date.now())}`;
  const url = `${server.origin}/git-push/app`;

  return {
    settings,
    name,
    sessionId,
    first,
    git,
    commit,
    bundleOf,
    argv,
    begun,
    records,
    calls,
    url,
    authorization,
    push,
    attempt: { sessionId, attemptId },
    /** Takes `settings.base` into the catalog, as a saved change does. */
    applyBase: () => {
      catalog.repositories.app = { ...entry, branch: settings.base };
    },
    /** How often the session has been judged. */
    judged: () => judged,
    left: () => readdir(spool),
    /** What the push's own directories hold, in bytes. */
    async held() {
      const files = await readdir(spool, {
        recursive: true,
        withFileTypes: true,
      });
      const sizes = files
        .filter((file) => file.isFile())
        .map((file) => Bun.file(join(file.parentPath, file.name)).size);
      return sizes.reduce((sum, size) => sum + size, 0);
    },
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
    /** What `ci.yml` on `ref` is started with; refused, why. */
    grantRun: (ref: string, by = sessionId) =>
      gate.grant({
        sessionId: by,
        purpose: "dispatch",
        workflow: { file: "ci.yml", ref },
      }),
    /** Starts `ci.yml` on `ref`, as the workflow tool does. */
    async startRun(ref: string, by = sessionId) {
      try {
        const grant = await this.grantRun(ref, by);
        await grant?.api.dispatchWorkflow({
          workflow: "ci.yml",
          ref,
          inputs: {},
          sendBefore: grant.sendBefore ?? 0,
        });
        return "started";
      } catch (error) {
        return error instanceof GitHubGateError ? error.reasonCode : "failed";
      }
    },
    runs: () =>
      github.workflowRuns("acme", name).map(({ head_branch }) => head_branch),
    /** Opens a pull request of `head` into `base` and merges it, as the tools do. */
    async mergeInto(base: string, head: string) {
      const id = crypto.randomUUID();
      const opening = await gate.grant({ sessionId, purpose: "pull_request" });
      if (opening === null) throw new Error("no grant");
      // Not by the client, which leaves three seconds between pull requests.
      const answer = await fetch(`${github.origin}/repos/acme/${name}/pulls`, {
        method: "POST",
        headers: { authorization: `token ${opening.gitCredential.password}` },
        body: JSON.stringify({ head, base, title: "change", body: "" }),
      });
      const opened = (await answer.json()) as {
        number: number;
        html_url: string;
        head: { sha: string };
      };
      const merging = createPullRequestService({
        authorization: createAuthorizationPolicy({
          sessions: {
            visibleTo: async () => true,
            originOf: async () => null,
            cleanedUp: async () => null,
          },
        }),
        catalog,
        gate,
        branches,
        redact: (line) => line,
        attribution: undefined as never,
        consoleOrigin: null,
        logger,
        store: {
          previewAgent: async () => null,
          isFrozenSession: async () => false,
          findSource: async () => ({
            id,
            sessionId,
            repositoryId: "app",
            state: "pushed",
            targetBranch: head,
            gitCommit: opened.head.sha,
          }),
          findPullRequest: async () => ({
            push_request_id: id,
            session_id: sessionId,
            repository_id: "app",
            number: opened.number,
            url: opened.html_url,
            head,
            base,
          }),
          recordReceipt: async () => crypto.randomUUID(),
          recordStateChange: async () => crypto.randomUUID(),
        } as unknown as PullRequestStore,
      });
      const owner = "11111111-1111-4111-8111-111111111111";
      return await merging.merge(
        {
          caller: testCaller(owner),
          principal: {
            kind: "api_key",
            id: "key-1",
            owner_id: owner,
            workspace_id: owner,
            scopes: ["sessions:approve"],
          },
          ownerId: owner,
        },
        sessionId,
        id,
      );
    },
    /** The merges the fake GitHub was asked for. */
    mergesAsked: () =>
      github.apiRequests.filter(
        ({ method, path }) =>
          method === "PUT" &&
          path.startsWith(`/repos/acme/${name}/`) &&
          path.endsWith("/merge-async"),
      ).length,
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
          stillAllowed: async () => true,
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
        branches,
        logger,
        tempRoot: spool,
      });
      await executor.runOnce();
      return ended;
    },
  };
}

const NONE = "0".repeat(40);
/** Stands for a secret in what is pushed. */
const MARKED = `marked-${randomBytes(12).toString("hex")}`;

/** A git that waits at `command` until `release`, and says who has come. */
function heldAt(command: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { waiting: 0, most: 0 };
  const git: GitCommandRunner = async (args, options) => {
    if (!args.includes(command)) return defaultGitRunner(args, options);
    state.waiting += 1;
    state.most = Math.max(state.most, state.waiting);
    await released;
    try {
      return await defaultGitRunner(args, options);
    } finally {
      state.waiting -= 1;
    }
  };
  return { git, state, release };
}

async function until(holds: () => boolean, what: string) {
  const by = Date.now() + 15_000;
  while (!holds()) {
    if (Date.now() > by) throw new Error(`never came: ${what}`);
    await Bun.sleep(10);
  }
}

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

  describe("is on record before it is sent", () => {
    const pushEnds =
      (code: number, line = ""): GitCommandRunner =>
      async (args, options) =>
        args.includes("push")
          ? { exitCode: code, stdout: line, stderr: "" }
          : defaultGitRunner(args, options);

    test("with its branch and the commits before and after, and only what is sent", async () => {
      const own = await session();
      const one = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/topic")).code).toBe(0);
      const two = await own.commit({ "a.txt": "b\n" });
      expect((await own.gitPush("HEAD:refs/heads/topic")).code).toBe(0);
      const topic = { ref: "refs/heads/topic" };
      expect(own.begun).toMatchObject([
        { ...topic, commit: one, previousCommit: null },
        { ...topic, commit: two, previousCommit: one },
      ]);
      expect(own.begun.map(({ remote }) => remote["refs/heads/topic"])).toEqual(
        [undefined, one],
      );
      expect(own.records.map(({ id, unknown }) => [id, unknown])).toEqual(
        own.begun.map(({ id }) => [id, false]),
      );
      expect((await own.gitPush("HEAD:refs/heads/main")).code).not.toBe(0);
      expect(own.begun).toHaveLength(2);
      expect(own.records.at(-1)?.id).toBeNull();
    });

    test("and is not sent when it cannot be written", async () => {
      const own = await session({ unwritten: "begin" });
      await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush("HEAD:refs/heads/topic");
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("so it was not sent");
      expect(own.sentTo()).toEqual([]);
      expect(await own.remote()).toEqual({ "refs/heads/main": own.first });
    });

    test("and a push whose result is not known is said to be so, not failed", async () => {
      const own = await session({ git: pushEnds(128) });
      await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush("HEAD:refs/heads/topic");
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("whether the branch moved is not known");
      expect(own.records).toMatchObject([
        { id: own.begun[0]?.id, unknown: true },
      ]);
    });

    test("and one GitHub turned down is known to have failed", async () => {
      const own = await session({
        git: pushEnds(1, "!\tx:refs/heads/topic\t[remote rejected] (no)\n"),
      });
      await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/topic")).code).not.toBe(0);
      expect(own.records).toMatchObject([
        {
          id: own.begun[0]?.id,
          unknown: false,
          outcome: { state: "failed", refusal: "remote_rejected" },
        },
      ]);
    });

    test("and its end not being written does not fail it", async () => {
      const own = await session({ unwritten: "end" });
      const commit = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/topic")).code).toBe(0);
      expect(own.begun).toMatchObject([{ commit }]);
    });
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
        name: "a secret in a file",
        change: { scan: { secrets: [MARKED] } },
        files: { "config.ts": `first\nconst key = "${MARKED}";\n` },
        ends: {
          state: "failed",
          refusal: "secret_found",
          files: [
            expect.stringMatching(/^config\.ts:2 \(test-secret, commit /),
          ],
        },
        said: "config.ts:2 (test-secret, commit ",
      },
      {
        name: "a file whose name says it is a secret",
        files: { ".env": "PORT=3000\n" },
        ends: {
          state: "failed",
          refusal: "secret_found",
          files: [expect.stringMatching(/^\.env \(secret file name, commit /)],
        },
        said: "git reset ",
      },
      {
        name: "a secret in a file's name",
        change: { scan: { secrets: [MARKED] } },
        files: { [`${MARKED}.txt`]: "a\n" },
        ends: {
          state: "failed",
          refusal: "secret_found",
          files: [
            expect.stringMatching(/^the name of a file \(test-secret, commit /),
          ],
        },
        said: "the name of a file (test-secret, commit ",
      },
      {
        name: "as many files with long names as an answer lists, and how to go on",
        files: Object.fromEntries(
          Array.from({ length: 25 }, (_, at) => [
            `${`${"long-".repeat(40)}/`.repeat(2)}${at}/.env`,
            "PORT=3000\n",
          ]),
        ),
        ends: { state: "failed", refusal: "secret_found" },
        said: "git reset ",
      },
      {
        name: "commits the secret check did not get through",
        change: {
          scan: { answer: () => ({ kind: "failed", reason: "timeout" }) },
        },
        ends: { state: "failed", refusal: "secret_check_unfinished" },
        said: "could not be checked for secrets",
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
        expect(
          JSON.stringify([pushed, one.own.records, requested]),
        ).not.toContain(MARKED);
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

  describe("is judged as things are when it goes", () => {
    const changes: Array<[Partial<Session>, string]> = [
      [{ lendRefusal: "not_lent" }, "does not reach GitHub here"],
      [{ lendRefusal: "access_lost" }, "can no longer use this session"],
      [{ lendRefusal: "budget_spent" }, "monthly budget is 0 or spent"],
      [
        { state: { requesterRefusal: "attempt_outside_requester" } },
        "guest or someone who could not be confirmed",
      ],
      [{ state: { readsOnly: true } }, "only reads"],
      [{ state: { turnId: null } }, "only while a turn runs"],
      [{ state: { turnId: "2" } }, "the turn that started this push has ended"],
      [{ state: null }, "does not reach"],
      [{ policy: { push: "deny" } }, "do not let this session push"],
      [{ policy: { stopped: true } }, "stopped"],
      [{ policy: { agentDeleted: true } }, "agent_deleted"],
    ];
    const cannotTell: Partial<Session> = { unjudged: true };

    test("after it waited for its turn", async () => {
      const push = sharedHost();
      const holding = heldAt("push");
      const holders = await Promise.all(
        [1, 2].map(() => session({ git: holding.git }, { push })),
      );
      const waiters = await Promise.all(
        [...changes, [cannotTell, ""] as const].map(async ([change, said]) => ({
          change,
          said,
          own: await session({}, { push }),
        })),
      );
      for (const own of [...holders, ...waiters.map(({ own }) => own)]) {
        await own.commit({ "a.txt": "a\n" });
      }
      const held = holders.map((own) => own.gitPush("HEAD:refs/heads/topic"));
      await until(() => holding.state.waiting === 2, "both turns taken");
      const waited = waiters.map(({ own }) =>
        own.gitPush("HEAD:refs/heads/topic"),
      );
      // Asked for its refs and arrived: judged twice, and allowed both times.
      await until(
        () => waiters.every(({ own }) => own.judged() === 2),
        "all waiting",
      );
      for (const { own, change } of waiters)
        Object.assign(own.settings, change);
      holding.release();
      for (const pushed of await Promise.all(held)) expect(pushed.code).toBe(0);
      const ends = await Promise.all(waited);
      for (const [at, { own, said }] of waiters.entries()) {
        expect(ends[at]?.code).not.toBe(0);
        expect(ends[at]?.said).toContain(said);
        expect(own.sentTo()).toEqual([]);
        expect(own.calls).not.toContain("git_push");
      }
      // The host opens every session's pack with the git of one of them.
      const opened = [...holders, ...waiters.map(({ own }) => own)]
        .flatMap(({ argv }) => argv)
        .filter((args) => args.includes("index-pack"));
      expect(opened).toHaveLength(2);
    }, 60_000);

    // The last thing read of the commits, and the send of the first branch.
    for (const [when, command, gone] of [
      ["while its commits were checked", "diff", []],
      ["between two branches", "push", ["refs/heads/one"]],
    ] as const) {
      test(`after something changed ${when}`, async () => {
        await Promise.all(
          [
            ...changes,
            [cannotTell, "could not be checked"] as const,
            // The gate has no token for a repository that moved, either.
            [
              { base: "two" },
              gone.length === 0 ? "settings have changed" : "no credential",
            ] as const,
          ].map(async ([change, said]) => {
            const own = await session();
            const commit = await own.commit({ "a.txt": "a\n" });
            own.settings.git = async (args, options) => {
              const result = await defaultGitRunner(args, options);
              if (args.includes(command)) {
                Object.assign(own.settings, change);
                own.applyBase();
              }
              return result;
            };
            const pushed = await own.gitPush(
              "HEAD:refs/heads/one",
              "HEAD:refs/heads/two",
            );
            expect(pushed.code).not.toBe(0);
            expect(pushed.said).toContain(said);
            expect(own.sentTo()).toHaveLength(gone.length);
            // Once it is over, nothing is read for the next branch either.
            const checked = own.argv.filter((args) =>
              args.includes("--symref"),
            );
            if (gone.length === 0 && change !== cannotTell) {
              expect(checked).toHaveLength(1);
            }
            expect(await own.remote()).toEqual({
              "refs/heads/main": own.first,
              ...Object.fromEntries(gone.map((ref) => [ref, commit])),
            });
            // Every branch has its line, whichever way it ended.
            const ends = own.records.filter(({ command }) => command !== null);
            expect(ends.map(({ outcome }) => outcome.state)).toEqual(
              gone.length === 0 ? ["failed", "failed"] : ["pushed", "failed"],
            );
            expect(await own.left()).toEqual([]);
          }),
        );
      }, 60_000);
    }
  });

  describe("takes no more of the server than its own share", () => {
    test("one branch's copy of the repository is gone before the next one's comes", async () => {
      const own = await session();
      const at: number[] = [];
      own.settings.git = async (args, options) => {
        if (args.includes("push")) at.push(await own.held());
        return defaultGitRunner(args, options);
      };
      await own.commit({
        "big.bin": randomBytes(1_000_000).toString("base64"),
      });
      const branches = Array.from(
        { length: 6 },
        (_, n) => `HEAD:refs/heads/b${n}`,
      );
      expect((await own.gitPush(...branches)).code).toBe(0);
      expect(at).toHaveLength(6);
      expect(Math.min(...at)).toBeGreaterThan(1_000_000);
      expect(Math.max(...at)).toBeLessThan(Math.min(...at) * 1.1);
      expect(await own.left()).toEqual([]);
    }, 30_000);

    test("50 branches are one push, and more are asked for in parts, with one line for them all", async () => {
      const own = await session();
      const commit = await own.commit({ "a.txt": "a\n" });
      const tags = (count: number) =>
        Array.from({ length: count }, (_, n): [string, string, string] => [
          NONE,
          commit,
          `refs/tags/v${n}`,
        ]);
      const pack = await own.pack(commit, own.first);
      expect((await own.raw(tags(50), pack)).match(/ng refs/g)).toHaveLength(
        50,
      );
      expect(own.records).toHaveLength(50);
      for (const count of [51, 5_000]) {
        const before = own.records.length;
        expect(await own.raw(tags(count), pack)).toContain(
          "at most 50 branches; push them in parts",
        );
        expect(own.records).toHaveLength(before + 1);
      }
      // What git prints of it.
      const pushed = await own.gitPush(
        ...Array.from({ length: 51 }, (_, n) => `HEAD:refs/heads/b${n}`),
      );
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("push them in parts");
      expect(own.records.at(-1)).toMatchObject({
        command: null,
        outcome: { state: "failed", refusal: "target_refused" },
      });
      expect(own.sentTo()).toEqual([]);
      expect(own.argv.flat()).not.toContain("index-pack");
    });

    test("branches left when its time is over end at once, with nothing asked of GitHub", async () => {
      const own = await session({}, { pushTimeMs: 4_000 });
      const commit = await own.commit({ "a.txt": "a\n" });
      let after = Number.POSITIVE_INFINITY;
      own.settings.git = async (args, options) => {
        if (!args.includes("push")) return defaultGitRunner(args, options);
        const result = await defaultGitRunner(args, options);
        await Bun.sleep(4_000);
        after = own.argv.length;
        return result;
      };
      const pushed = await own.gitPush(
        "HEAD:refs/heads/one",
        "HEAD:refs/heads/two",
        "HEAD:refs/heads/three",
      );
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("ran out of time before this branch");
      expect(await own.remote()).toEqual({
        "refs/heads/main": own.first,
        "refs/heads/one": commit,
      });
      expect(own.records.map(({ outcome }) => outcome.state)).toEqual([
        "pushed",
        "failed",
        "failed",
      ]);
      expect(own.argv).toHaveLength(after);
    }, 30_000);

    test("a session's pushes go one at a time, and another session's go meanwhile", async () => {
      const push = sharedHost();
      const holding = heldAt("push");
      const many = await session({ git: holding.git }, { push });
      const other = await session({}, { push });
      for (const own of [many, other]) await own.commit({ "a.txt": "a\n" });
      const held = ["one", "two", "three"].map((branch) =>
        many.gitPush(`HEAD:refs/heads/${branch}`),
      );
      await until(() => holding.state.waiting === 1, "the first of them");
      expect((await other.gitPush("HEAD:refs/heads/topic")).code).toBe(0);
      expect(holding.state.most).toBe(1);
      holding.release();
      for (const pushed of await Promise.all(held)) expect(pushed.code).toBe(0);
      expect(holding.state.most).toBe(1);
      expect(Object.keys(await many.remote())).toHaveLength(4);
    }, 30_000);

    test("the body of a push that waits behind the session's own is not read, and one hung up leaves the line", async () => {
      const own = await session();
      let release = (_: Uint8Array | null) => {};
      const first = own.push.receive(
        own.attempt,
        "app",
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
        new AbortController().signal,
      );
      const read: string[] = [];
      const next = (name: string, signal: AbortSignal) =>
        own.push.receive(
          own.attempt,
          "app",
          async () => {
            read.push(name);
            return null;
          },
          signal,
        );
      const hangUp = new AbortController();
      const gone = next("gone", hangUp.signal).catch(() => "hung up");
      const behind = next("behind", new AbortController().signal);
      hangUp.abort();
      expect(await gone).toBe("hung up");
      const last = next("last", new AbortController().signal);
      await Bun.sleep(20);
      expect(read).toEqual([]);
      release(null);
      expect(await Promise.all([first, behind, last])).toEqual([
        null,
        null,
        null,
      ]);
      expect(read).toEqual(["behind", "last"]);
    });

    test("branches are listed for four sessions at once, and once for each", async () => {
      const push = sharedHost();
      const holding = heldAt("ls-remote");
      const sessions = await Promise.all(
        Array.from({ length: 6 }, () =>
          session({ git: holding.git }, { push }),
        ),
      );
      const [first] = sessions;
      if (first === undefined) throw new Error("no session");
      const again = [first.advertised(), first.advertised()];
      await until(() => holding.state.waiting === 1, "the first session");
      const asked = sessions.slice(1).map((own) => own.advertised());
      await until(() => holding.state.waiting === 4, "four of them");
      await Bun.sleep(200);
      expect(holding.state.waiting).toBe(4);
      holding.release();
      for (const refs of await Promise.all([...again, ...asked])) {
        expect(refs).toContain("refs/heads/main");
      }
      expect(holding.state.most).toBe(4);
    }, 30_000);
  });

  describe("a branch a session has pushed to runs no workflow", () => {
    test("whichever session asks, while one nobody pushed to runs", async () => {
      const own = await session();
      await github.seedBranch(
        "acme",
        own.name,
        "release/people",
        await own.bundleOf("main"),
      );
      await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/release/one")).code).toBe(0);
      const other = crypto.randomUUID();
      expect(await own.startRun("release/one")).toBe("pushed_ref_refused");
      expect(await own.startRun("release/one", other)).toBe(
        "pushed_ref_refused",
      );
      expect(await own.startRun("release/people", other)).toBe("started");
      expect(own.runs()).toEqual(["release/people"]);
    });

    test("when how the push ended is not known", async () => {
      const own = await session({
        git: async (args, options) => {
          const result = await defaultGitRunner(args, options);
          return args.includes("push")
            ? { exitCode: 128, stdout: "", stderr: "" }
            : result;
        },
      });
      const commit = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/release/one")).code).not.toBe(
        0,
      );
      expect((await own.remote())["refs/heads/release/one"]).toBe(commit);
      expect(await own.startRun("release/one")).toBe("pushed_ref_refused");
    });

    test("and with no record to be had, neither a run nor a push goes", async () => {
      const own = await session({ unrecorded: true });
      await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush("HEAD:refs/heads/release/one");
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("could not be checked");
      expect(own.sentTo()).toEqual([]);
      expect(await own.startRun("release/people")).toBe("failed");
      expect(own.runs()).toEqual([]);
    });

    test("a run let through keeps a push off its branch until it has started, and the push ends the next one", async () => {
      const own = await session();
      await own.commit({ "a.txt": "a\n" });
      const push = () => own.gitPush("HEAD:refs/heads/release/one");
      await own.grantRun("release/one");
      expect((await push()).said).toContain("takes no push for a minute");
      expect(own.sentTo()).toEqual([]);
      // Another branch is not kept waiting.
      expect((await own.gitPush("HEAD:refs/heads/release/two")).code).toBe(0);
      await database.exec(
        "UPDATE agent_pushed_branches SET run_starts_before = now() - interval '1 second'",
      );
      expect((await push()).code).toBe(0);
      expect(await own.startRun("release/one")).toBe("pushed_ref_refused");
      expect(own.runs()).toEqual([]);
    });
  });

  test("a run that waited until its branch took a push again is not sent", async () => {
    const own = await session();
    await own.commit({ "a.txt": "a\n" });
    const run = await own.grantRun("release/one");
    await database.exec(
      "UPDATE agent_pushed_branches SET run_starts_before = now() - interval '1 second'",
    );
    expect((await own.gitPush("HEAD:refs/heads/release/one")).code).toBe(0);
    // As if granted the minute ago that the hold lasts. The clock itself stays:
    // the client's queue goes by it, for every other test too.
    const sendBefore = (run?.sendBefore ?? 0) - 60_000;
    await expect(
      run?.api.dispatchWorkflow({
        workflow: "ci.yml",
        ref: "release/one",
        inputs: {},
        sendBefore,
      }),
    ).rejects.toMatchObject({ unsent: true });
    expect(own.runs()).toEqual([]);
  });

  describe("a branch a session has merged into runs no workflow", () => {
    /** `release/x` is a person's branch; the session's change is on `work`. */
    const ready = async (change: Partial<Session> = {}) => {
      const own = await session(change);
      await github.seedBranch(
        "acme",
        own.name,
        "release/x",
        await own.bundleOf("main"),
      );
      await own.commit({ "a.txt": "a\n" });
      await github.seedBranch(
        "acme",
        own.name,
        "work",
        await own.bundleOf("main"),
      );
      return own;
    };

    test("whichever session asks, while the default branch runs after a merge", async () => {
      const own = await ready();
      expect(await own.mergeInto("release/x", "work")).toMatchObject({
        merged: true,
        changed: true,
      });
      expect(await own.startRun("release/x")).toBe("pushed_ref_refused");
      expect(await own.startRun("release/x", crypto.randomUUID())).toBe(
        "pushed_ref_refused",
      );
      expect(await own.mergeInto("main", "work")).toMatchObject({
        merged: true,
      });
      expect(await own.startRun("main")).toBe("started");
      expect(own.runs()).toEqual(["main"]);
    });

    test.each([
      ["when how the merge ended is not known", 502, "pushed_ref_refused"],
      ["but not when GitHub refused the merge", 405, "started"],
    ] as const)("%s", async (_when, status, run) => {
      const own = await ready();
      github.failNext(1, status, /\/merge-async$/);
      await expect(own.mergeInto("release/x", "work")).rejects.toThrow();
      expect(own.mergesAsked()).toBe(1);
      expect(await own.startRun("release/x")).toBe(run);
    });

    test("and with no record to be had, the merge is not sent", async () => {
      const own = await ready({ unrecorded: true });
      await expect(own.mergeInto("release/x", "work")).rejects.toThrow("down");
      expect(own.mergesAsked()).toBe(0);
    });

    test("a run let through keeps a merge off its branch until it has started", async () => {
      const own = await ready();
      await own.grantRun("release/x");
      await expect(own.mergeInto("release/x", "work")).rejects.toMatchObject({
        details: {
          refusal: "merge_blocked",
          reason: expect.stringContaining("workflow run was just started"),
        },
      });
      expect(own.mergesAsked()).toBe(0);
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
