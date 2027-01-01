import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type GitHubCeiling,
  type ToldError,
} from "@werft-ai/contracts";
import { createPostgresAgentPushedBranches } from "@werft-ai/db";
import { connectionsOf, createGitPusher } from "@werft-ai/forge-github";
import {
  type AgentPushedBranches,
  createAuthorizationPolicy,
  createGitHubGate,
  createPullRequestService,
  createPushSender,
  createSessionPush,
  createSessionPushPolicy,
  GitHubGateError,
  type GitHubMcpSessionState,
  type PullRequestStore,
  type PushCommand,
  type SessionCatalog,
  type SessionPushRecord,
  type SharedToolsRefusal,
  signBuiltinMcpGrant,
} from "@werft-ai/platform";
import { releasePolicy } from "@werft-ai/platform/testing/github";
import { inProcessPushScanner } from "@werft-ai/platform/testing/push-scan";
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
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { drizzle } from "drizzle-orm/pglite";
import { routeGitPush } from "./git-push.ts";

// Every case runs git itself several times over.
setDefaultTimeout(30_000);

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

type Session = {
  state: Partial<GitHubMcpSessionState> | null;
  lendRefusal: "not_lent" | "access_lost" | "budget_spent" | null;
  /** Why the session's channel keeps it from connected tools. */
  toolsRefused: SharedToolsRefusal | null;
  /** What the session is judged on. */
  policy: Record<string, unknown>;
  fenced: boolean;
  workflows: boolean;
  /** Merging pull requests, on for the agent and in the workspace. */
  merge: { agent: boolean; workspace: boolean };
  /** It updates packages for a routine, or goes on from one that does. */
  neverMerges: boolean;
  /** No person asked for the turn that runs. */
  unasked: boolean;
  ceiling: GitHubCeiling;
  /** The catalog's own branch of the repository. */
  base: string;
  /** Stands in front of the pusher's git. */
  git: GitCommandRunner;
  /** Fails what the session is judged on. */
  unjudged: boolean;
  /** Fails the record of the branches agents pushed to. */
  unrecorded: boolean;
  /** Fails the session's own record of its pushes, at one of its ends. */
  unwritten: "begin" | "sending" | "end" | null;
  /** What the secret scan finds, or answers instead. */
  scan: NonNullable<Parameters<typeof inProcessPushScanner>[0]>;
  /** What the disk has room for; all of it when null. */
  room: number | null;
  /** The repository is on github.com, not on an Enterprise Server. */
  githubCom: boolean;
  /** GitHub has the App installed on the repository. */
  installed: boolean;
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
      tools: (of) => {
        if (!("sessionId" in of)) throw new Error("no session");
        return at(of.sessionId).tools(of);
      },
      lendRefusal: (attempt) => at(attempt.sessionId).lendRefusal(attempt),
      policy: (authorization) => (actor, id, repository) =>
        at(id).policy(authorization)(actor, id, repository),
      records: {
        begin: (record) => at(record.sessionId).records.begin(record),
        end: (record) => at(record.sessionId).records.end(record),
        sending: async () => {},
        list: async () => [],
      },
      told: {
        keep: (attempt, told) => at(attempt.sessionId).told.keep(attempt, told),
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

/** The body of a push, for what no git client would send. */
function bodyOf(
  commands: ReadonlyArray<
    readonly [from: string | null, to: string | null, ref: string]
  >,
  pack: Uint8Array,
) {
  const lines = commands.map(([from, to, ref], at) =>
    packet(
      `${from ?? NONE} ${to ?? NONE} ${ref}${at === 0 ? "\0report-status" : ""}\n`,
    ),
  );
  return Buffer.concat([Buffer.from(`${lines.join("")}0000`), pack]);
}

let made = 0;

/** A session with one repository, on the fake GitHub and in a working copy. */
async function session(
  change: Partial<Session> = {},
  hosted: (sessionId: string, deps: Deps) => Push = (_, deps) =>
    createSessionPush(deps),
) {
  made += 1;
  const name = `app-${made}`;
  const sessionId = `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`;
  const attemptId = crypto.randomUUID();
  const settings: Session = {
    state: {},
    lendRefusal: null,
    toolsRefused: null,
    policy: {},
    fenced: true,
    workflows: false,
    merge: { agent: true, workspace: true },
    neverMerges: false,
    unasked: false,
    ceiling: GITHUB_CEILING_NONE,
    base: "main",
    git: defaultGitRunner,
    unjudged: false,
    unrecorded: false,
    unwritten: null,
    scan: {},
    room: null,
    githubCom: true,
    installed: true,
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
  const commit = async (files: Record<string, string>) => {
    for (const [path, contents] of Object.entries(files)) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await writeFile(join(work, path), contents);
    }
    await commitAll(work, "change");
    return await git("rev-parse", "HEAD");
  };
  /** Puts what `from` holds on a branch of GitHub's, as a person would. */
  const seed = async (branch: string, from = "main") => {
    const file = join(directory, "seed.bundle");
    await git("bundle", "create", "--quiet", file, from);
    await github.seedBranch("acme", name, branch, {
      bytes: await Bun.file(file).bytes(),
      ref: `refs/heads/${from}`,
      sha256: "",
      commit: await git("rev-parse", from),
    });
  };
  await github.createRepository("acme", name, { "README.md": "hello\n" });
  const first = await commit({ "README.md": "hello\n" });
  await seed("main");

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
      const { githubCom } = settings;
      return found?.kind === "fixed"
        ? { ...found, connection: { ...found.connection, githubCom } }
        : found;
    },
    store: {
      context: async () => ({
        ownerId: "owner-a",
        sessionId,
        neverMerges: settings.neverMerges,
        unasked: settings.unasked,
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
            merge: settings.merge.agent,
          },
          actions_allow: [
            { workflow: "ci.yml", ref: "release/*" },
            { workflow: "ci.yml", ref: "main" },
          ],
        }),
        ceiling: {
          ...settings.ceiling,
          actions: true,
          merge: settings.merge.workspace,
        },
        repositoryCeiling: {
          repository_ids: ["app"],
          github_app_repositories: "listed" as const,
        },
        ceilingRevision: 0,
      }),
      findDispatch: async () => null,
      holdForRun: async (...run) => {
        if (settings.unrecorded) throw new Error("down");
        return await pushedBranches.holdForRun(...run);
      },
      ownPullRequest: async () => ({ repositoryId: "app", opened: true }),
      recordReceipt: async () => crypto.randomUUID(),
    },
  });
  const branches: Pick<
    AgentPushedBranches,
    "markPushed" | "startMerge" | "endMerge"
  > = {
    markPushed: async (...pushed) => {
      if (settings.unrecorded) throw new Error("down");
      return await pushedBranches.markPushed(...pushed);
    },
    startMerge: async (...into) => {
      if (settings.unrecorded) throw new Error("down");
      return await pushedBranches.startMerge(...into);
    },
    endMerge: pushedBranches.endMerge,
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
  /** The pushes said to be still on their way, each time it was said. */
  const heard: string[] = [];
  /** What was on record ahead of each send, and GitHub's refs at the time. */
  const begun: Array<
    PushCommand & { id: string; remote: Record<string, string> }
  > = [];
  const calls: string[] = [];
  /** What the agent was told, as it is kept beside git's one line. */
  const kept: ToldError[] = [];
  let judged = 0;
  const deps: Deps = {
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
        if (!settings.fenced) return { outcome: "stale_epoch" };
        calls.push(tool);
        return { outcome: "recorded", receiptId: crypto.randomUUID() };
      },
      recordRequesterRefusal: async ({ reason }) => {
        calls.push(`refused: ${reason}`);
      },
    },
    tools: async () =>
      settings.toolsRefused === null
        ? { refused: null, shared: false }
        : { refused: settings.toolsRefused },
    lendRefusal: async () => {
      judged += 1;
      if (settings.unjudged) throw new Error("down");
      return settings.lendRefusal;
    },
    policy: (authorization) =>
      createSessionPushPolicy({
        authorization,
        targets: {
          findSession: async () =>
            ({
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
            }) as never,
        },
        catalog,
        installations: { installed: async () => settings.installed },
      }),
    records: {
      begin: async ({ command }) => {
        if (settings.unwritten === "begin") throw new Error("down");
        const id = crypto.randomUUID();
        begun.push({
          id,
          ...command,
          remote: await github.refs("acme", name),
        });
        return id;
      },
      end: async (record) => {
        if (settings.unwritten === "end") throw new Error("down");
        records.push(record);
      },
      sending: async (id) => {
        heard.push(id);
        if (settings.unwritten === "sending") throw new Error("down");
      },
      list: async () => [],
    },
    sendingEveryMs: 5,
    sender: createPushSender({ gate, pusher, branches, logger }),
    receiver: pusher,
    told: {
      keep: async (attempt, told) => {
        expect(attempt).toEqual({ sessionId, attemptId });
        kept.push(...told);
      },
    },
    logger,
    tempRoot: spool,
    roomOf: async () => settings.room ?? Number.MAX_SAFE_INTEGER,
  };
  const push = hosted(sessionId, deps);
  const grantKey = randomBytes(32);
  const server = await startGitHttpServer({
    intercept: routeGitPush(
      { push, grantKey: async () => grantKey, logger },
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
    seed,
    argv,
    begun,
    records,
    heard,
    calls,
    kept,
    url,
    push,
    attempt: { sessionId, attemptId },
    /** Takes `settings.base` into the catalog, as a saved change does. */
    applyBase: () => {
      catalog.repositories.app = { ...entry, branch: settings.base };
    },
    /** How often the session has been judged. */
    judged: () => judged,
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
    async raw(body: Uint8Array<ArrayBuffer> | string) {
      const response = await fetch(`${url}/git-receive-pack`, {
        method: "POST",
        headers: { authorization: authorization() },
        body,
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
    /** Opens a pull request of `head` into `base`. */
    async openPull(base: string, head: string) {
      const opening = await gate.grant({ sessionId, purpose: "pull_request" });
      if (opening === null) throw new Error("no grant");
      // Not by the client, which leaves three seconds between pull requests.
      const answer = await fetch(`${github.origin}/repos/acme/${name}/pulls`, {
        method: "POST",
        headers: { authorization: `token ${opening.gitCredential.password}` },
        body: JSON.stringify({ head, base, title: "change", body: "" }),
      });
      expect(answer.status).toBe(201);
      return (await answer.json()) as {
        number: number;
        html_url: string;
        head: { sha: string };
      };
    },
    /** Opens one and merges it, as the tools do. */
    async mergeInto(base: string, head: string) {
      const opened = await this.openPull(base, head);
      const merging = createPullRequestService({
        authorization: createAuthorizationPolicy({
          sessions: {
            visibleTo: async () => true,
            originOf: async () => null,
            cleanedUp: async () => null,
            hiddenByAdmin: async () => false,
          },
        }),
        catalog,
        gate,
        branches,
        work: { takeOver: async () => "unknown" },
        checkText: async () => null,
        redact: (line) => line,
        attribution: undefined as never,
        consoleOrigin: null,
        logger,
        store: {
          previewAgent: async () => null,
          isFrozenSession: async () => false,
          repositoryOf: async () => "app",
          findPush: async () => ({ turnSequence: 1 }),
          findPullRequest: async () => ({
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
        opened.number,
        {
          readBody: async () => ({
            title: "change",
            opened_by: "werft[bot]",
            commit_sha: opened.head.sha,
          }),
        },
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
  };
}

const NONE = "0".repeat(40);
/** Stands for a secret in what is pushed. */
const MARKED = `marked-${randomBytes(12).toString("hex")}`;
const TOPIC = "refs/heads/topic";

/** A git whose `command` ends so, with nothing run. */
const ending =
  (command: string, exitCode: number, stdout = "", stderr = "") =>
  async (...given: Parameters<GitCommandRunner>) =>
    given[0].includes(command)
      ? { exitCode, stdout, stderr }
      : defaultGitRunner(...given);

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

describe("a session's own git push", () => {
  test("reaches GitHub in the App's name, with a write token for that one repository, and leaves its line", async () => {
    const own = await session();
    const commit = await own.commit({ "a.txt": "a\n" });
    const tokens = github.tokenRequests.length;
    const pushed = await own.gitPush(`HEAD:${TOPIC}`);
    expect(pushed.said).toContain("[new branch]");
    expect(pushed.code).toBe(0);
    expect(await own.remote()).toEqual({
      "refs/heads/main": own.first,
      [TOPIC]: commit,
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
        command: { ref: TOPIC, previous: null, commit },
        reason: null,
        unknown: false,
        outcome: expect.objectContaining({ state: "pushed" }),
      }),
    ]);
    // A branch on a commit GitHub has already: the client sends no object.
    await own.commit({ "a.txt": "b\n" });
    expect((await own.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
    expect((await own.gitPush("HEAD~1:refs/heads/older")).code).toBe(0);
    expect((await own.remote())["refs/heads/older"]).toBe(commit);
    expect(await own.left()).toEqual([]);
  });

  describe("is on record before it is sent", () => {
    test("with its ref and what it held before and after, and only when it is sent", async () => {
      const own = await session({ scan: { secrets: [MARKED] } });
      const one = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
      const two = await own.commit({ "a.txt": "b\n" });
      expect((await own.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
      expect((await own.gitPush("--delete", "topic")).code).toBe(0);
      expect(own.begun).toMatchObject([
        { ref: TOPIC, previous: null, commit: one },
        { ref: TOPIC, previous: one, commit: two },
        { ref: TOPIC, previous: two, commit: null },
      ]);
      expect(own.begun.map(({ remote }) => remote[TOPIC])).toEqual([
        undefined,
        one,
        two,
      ]);
      expect(own.records.map(({ id, unknown }) => [id, unknown])).toEqual(
        own.begun.map(({ id }) => [id, false]),
      );
      await own.commit({ "a.txt": MARKED });
      expect((await own.gitPush(`HEAD:${TOPIC}`)).code).not.toBe(0);
      expect(own.begun).toHaveLength(3);
      expect(own.records.at(-1)?.id).toBeNull();
    });

    for (const unwritten of [null, "sending"] as const) {
      test(`and is said to be on its way until it has ended${unwritten ? ", though that is not written" : ""}`, async () => {
        const held = heldAt("push");
        const own = await session({ git: held.git, unwritten });
        await own.commit({ "a.txt": "a\n" });
        const pushed = own.gitPush(`HEAD:${TOPIC}`);
        await until(() => own.heard.length >= 3, "a word of the sender's");
        expect(own.records).toEqual([]);
        held.release();
        expect((await pushed).code).toBe(0);
        expect(new Set(own.heard)).toEqual(new Set([own.begun[0]?.id ?? ""]));
        const said = own.heard.length;
        await Bun.sleep(50);
        expect(own.heard).toHaveLength(said);
      });
    }

    test("and is not sent when it cannot be written", async () => {
      const own = await session({ unwritten: "begin" });
      await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush(`HEAD:${TOPIC}`);
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("could not check the commits");
      expect(own.sentTo()).toEqual([]);
      expect(await own.remote()).toEqual({ "refs/heads/main": own.first });
    });

    test("and a push whose result is not known is said to be so, not failed", async () => {
      const own = await session({ git: ending("push", 128) });
      await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush(`HEAD:${TOPIC}`);
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("tag moved is not known");
      expect(own.kept).toMatchObject([
        {
          error: { next: "check_first", reason: "unknown" },
          names: ["repository/app"],
        },
      ]);
      expect(own.records).toMatchObject([
        { id: own.begun[0]?.id, unknown: true },
      ]);
    });

    test("and one GitHub turned down has failed, with what GitHub said of that branch, its secrets masked", async () => {
      const own = await session();
      const secret = fakeSecret("github-pat");
      own.settings.git = async (args, options) =>
        args.includes("push") && args.at(-1)?.endsWith("/closed")
          ? {
              exitCode: 1,
              stdout: `To https://github.com/acme/app.git\n!\t${args.at(-1)}\t[remote rejected] (protected branch hook declined)\n`,
              stderr: `remote: error: GH013: Repository rule violations found.\nremote: - Changes must be made through a pull request.\nremote: - Found ${secret}\n`,
            }
          : defaultGitRunner(args, options);
      const commit = await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush(
        "HEAD:refs/heads/closed",
        "HEAD:refs/heads/open",
      );
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toMatch(
        /closed .*GitHub turned the push down\. .* GitHub said: protected branch hook declined .*Changes must be made through a pull request/,
      );
      // First: a matcher takes the place of the text it matched.
      expect(JSON.stringify(own.kept)).toContain("Found ");
      expect(JSON.stringify([own.kept, pushed.said])).not.toContain(secret);
      expect(own.kept).toMatchObject([
        {
          error: {
            code: "push_rejected",
            outside_text: expect.stringContaining("hook declined"),
          },
        },
      ]);
      expect((await own.remote())["refs/heads/open"]).toBe(commit);
      expect(own.records).toMatchObject([
        {
          id: own.begun[0]?.id,
          unknown: false,
          outcome: { state: "failed", refusal: "remote_rejected" },
        },
        { outcome: { state: "pushed" } },
      ]);
    });

    test("and its end not being written does not fail it", async () => {
      const own = await session({ unwritten: "end" });
      const commit = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
      expect(own.begun).toMatchObject([{ commit }]);
    });
  });

  describe("does what a git push does", () => {
    test("to the default branch, a tag and another branch at once, and deletes them", async () => {
      const own = await session();
      // Past git's 1 MiB http.postBuffer, so it probes and sends chunks.
      const commit = await own.commit({
        "big.bin": randomBytes(1_200_000).toString("base64"),
      });
      await own.git(
        ...["-c", "user.name=t", "-c", "user.email=t@example.test"],
        ...["tag", "-a", "v1", "-m", "first"],
      );
      const tag = await own.git("rev-parse", "v1");
      expect(tag).not.toBe(commit);
      const pushed = await own.gitPush(
        "HEAD:refs/heads/main",
        `HEAD:${TOPIC}`,
        "refs/tags/v1",
      );
      expect(pushed.code).toBe(0);
      expect(await own.remote()).toEqual({
        "refs/heads/main": commit,
        [TOPIC]: commit,
        "refs/tags/v1": tag,
      });
      expect((await own.gitPush("--delete", "topic", "v1")).code).toBe(0);
      expect(await own.remote()).toEqual({ "refs/heads/main": commit });
      expect(own.records.map(({ command }) => command)).toEqual([
        { ref: "refs/heads/main", previous: own.first, commit },
        { ref: TOPIC, previous: null, commit },
        { ref: "refs/tags/v1", previous: null, commit: tag },
        { ref: TOPIC, previous: commit, commit: null },
        { ref: "refs/tags/v1", previous: tag, commit: null },
      ]);
    });

    test("a branch written anew goes when it is forced, and drops nobody's commit unseen", async () => {
      const own = await session();
      await own.commit({ "a.txt": "a\n" });
      const seen = await own.commit({ "a.txt": "b\n" });
      expect((await own.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
      await own.git("checkout", "--quiet", "-b", "anew", "HEAD~1");
      const anew = await own.commit({ "a.txt": "c\n" });
      // Not forced, git itself does not send it.
      expect((await own.gitPush(`anew:${TOPIC}`)).code).not.toBe(0);
      const forced = await own.gitPush(
        `--force-with-lease=${TOPIC}:${seen}`,
        `anew:${TOPIC}`,
      );
      expect(forced.code).toBe(0);
      expect((await own.remote())[TOPIC]).toBe(anew);

      const theirs = await github.appendCommit("acme", own.name, "topic");
      await own.commit({ "a.txt": "d\n" });
      const late = await own.gitPush(
        `--force-with-lease=${TOPIC}:${anew}`,
        `anew:${TOPIC}`,
      );
      expect(late.code).not.toBe(0);
      expect((await own.remote())[TOPIC]).toBe(theirs);
    });

    test("to a GitHub Enterprise Server", async () => {
      const own = await session({ githubCom: false });
      const commit = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
      expect((await own.remote())[TOPIC]).toBe(commit);
    });

    test("of any number of branches", async () => {
      const own = await session();
      const commit = await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush(
        ...Array.from({ length: 51 }, (_, n) => `HEAD:refs/heads/b${n}`),
      );
      expect(pushed.code).toBe(0);
      const there = Object.values(await own.remote());
      expect(there.filter((id) => id === commit)).toHaveLength(51);
      // Each is checked and sent by several git processes.
    }, 60_000);
  });

  describe("goes nowhere, with the reason, when it holds", () => {
    const workflowRefused: GitCommandRunner = (args, options) =>
      ending(
        "push",
        1,
        `!\t${args.at(-1)}\t[remote rejected] (refusing to allow a GitHub App to create or update workflow \`.github/workflows/x.yml\` without \`workflows\` permission)\n`,
      )(args, options);
    const cases: Array<{
      name: string;
      change?: Partial<Session>;
      files?: Record<string, string>;
      /** Changes the work after the files are committed. */
      prepare?: (own: Awaited<ReturnType<typeof session>>) => Promise<unknown>;
      to?: string;
      ends: Record<string, unknown>;
      said: string;
    }> = [
      {
        name: "the history of another repository",
        prepare: async (own) => {
          await own.git("checkout", "--quiet", "--orphan", "fresh");
          await own.commit({ "other.txt": "x\n" });
        },
        ends: { refusal: "unrelated_history" },
        said: "shares no history",
      },
      {
        name: "the history of another repository, for the default branch",
        prepare: async (own) => {
          await own.git("checkout", "--quiet", "--orphan", "fresh");
          await own.commit({ "other.txt": "x\n" });
        },
        to: "refs/heads/main",
        ends: { refusal: "unrelated_history" },
        said: "shares no history",
      },
      {
        name: "a lockfile with the installation's own address",
        files: {
          "bun.lock": "http://proxy.internal:3129/packages/npm/left-pad\n",
        },
        ends: { refusal: "internal_registry_address", files: ["bun.lock"] },
        said: "bun.lock",
      },
      {
        name: "a secret in a file",
        files: { "config.ts": `first\nconst key = "${MARKED}";\n` },
        ends: {
          refusal: "secret_found",
          files: [
            expect.stringMatching(/^config\.ts:2 \(test-secret, commit /),
          ],
        },
        said: "config.ts:2 (test-secret, commit ",
      },
      {
        name: "a secret in a file, for the default branch",
        files: { "config.ts": `const key = "${MARKED}";\n` },
        to: "refs/heads/main",
        ends: { refusal: "secret_found" },
        said: "config.ts:1 (test-secret, commit ",
      },
      {
        name: "a secret in a file, for a tag",
        files: { "config.ts": `const key = "${MARKED}";\n` },
        to: "refs/tags/v1",
        ends: { refusal: "secret_found" },
        said: "config.ts:1 (test-secret, commit ",
      },
      {
        name: "a file whose name says it is a secret",
        files: { ".env": "PORT=3000\n" },
        ends: {
          refusal: "secret_found",
          files: [expect.stringMatching(/^\.env \(secret file name, commit /)],
        },
        said: "has to leave every commit",
      },
      {
        name: "a secret in a file's name",
        files: { [`${MARKED}.txt`]: "a\n" },
        ends: { refusal: "secret_found" },
        said: "the name of a file (test-secret, commit ",
      },
      {
        name: "secrets in as many files with long names as an answer lists",
        files: Object.fromEntries(
          Array.from({ length: 25 }, (_, at) => [
            `${`${"long-".repeat(40)}/`.repeat(2)}${at}/.env`,
            "PORT=3000\n",
          ]),
        ),
        ends: { refusal: "secret_found" },
        said: "has to leave every commit",
      },
      {
        name: "commits the secret check did not get through",
        change: {
          scan: { answer: () => ({ kind: "failed", reason: "timeout" }) },
        },
        ends: { refusal: "secret_check_unfinished" },
        said: "could not check the commits",
      },
      {
        name: "a workflow file, with workflows off",
        change: { git: workflowRefused },
        ends: { refusal: "push_failed", reasonCode: "workflows_both_off" },
        said: "this workspace's settings in Werft let no agent change files under .github/workflows",
      },
      {
        name: "a workflow file, with workflows off in the agent's settings alone",
        change: {
          git: workflowRefused,
          ceiling: { ...GITHUB_CEILING_NONE, workflows: true },
        },
        ends: { refusal: "push_failed", reasonCode: "workflows_off" },
        said: "this agent's settings in Werft do not let it change files under .github/workflows",
      },
      {
        name: "a workflow file, with workflows off in the workspace alone",
        change: { git: workflowRefused, workflows: true },
        ends: { refusal: "push_failed", reasonCode: "workflows_ceiling_off" },
        said: "this workspace's settings in Werft let no agent change files under .github/workflows",
      },
      {
        name: "a workflow file GitHub refuses, with workflows on",
        change: {
          git: workflowRefused,
          workflows: true,
          ceiling: { ...GITHUB_CEILING_NONE, workflows: true },
        },
        ends: {
          refusal: "push_failed",
          reasonCode: "workflows_permission_missing",
        },
        said: "GitHub App lacks a permission",
      },
    ];
    for (const each of cases) {
      const { name, change, files, prepare, to = TOPIC, ends, said } = each;
      test(name, async () => {
        const own = await session({ scan: { secrets: [MARKED] }, ...change });
        await own.commit(files ?? { "a.txt": "a\n" });
        await prepare?.(own);
        // Forced, or git itself would not send what does not fast-forward.
        const pushed = await own.gitPush(`+HEAD:${to}`);
        expect(pushed.code).not.toBe(0);
        expect(pushed.said).toContain(said);
        expect(own.records).toMatchObject([
          { unknown: false, outcome: { state: "failed", ...ends } },
        ]);
        expect(JSON.stringify([pushed, own.records])).not.toContain(MARKED);
        expect(await own.remote()).toEqual({ "refs/heads/main": own.first });
        expect(own.sentTo()).toEqual([]);
      });
    }
  });

  describe("what was checked is what goes", () => {
    test("exactly the commit named, to exactly the ref named", async () => {
      const own = await session();
      const commit = await own.commit({ "a.txt": "a\n" });
      await own.gitPush(`HEAD:${TOPIC}`);
      const sent = own.argv.filter((args) => args.includes("push"));
      expect(sent.map((args) => args.at(-1))).toEqual([`${commit}:${TOPIC}`]);
      expect(sent.flat()).not.toContain("--force");

      // One commit named, another sent: the name decides, and it is nowhere.
      const other = await own.commit({ "a.txt": "b\n" });
      const pack = await own.pack(other, commit);
      const absent = "1".repeat(40);
      for (const [from, to, ref] of [
        [null, absent, "refs/heads/x"],
        // Not what the branch holds: someone else moved it, as far as git knows.
        [absent, other, TOPIC],
        // A ref git would split into two halves of a refspec.
        [null, other, "refs/heads/x:refs/heads/main"],
        [null, other, "refs/notes/x"],
        [null, other, "HEAD"],
      ] as const) {
        expect(await own.raw(bodyOf([[from, to, ref]], pack))).toContain(
          `ng ${ref} `,
        );
      }
      expect(own.records.at(-1)?.outcome).toMatchObject({
        refusal: "target_refused",
      });
      expect(await own.remote()).toEqual({
        "refs/heads/main": own.first,
        [TOPIC]: commit,
      });
      expect(own.sentTo()).toHaveLength(1);
    });

    const unchecked: Array<[string, Partial<Session>]> = [
      ["the pack does not index", { git: ending("index-pack", 128) }],
      ["the commits do not walk", { git: ending("rev-list", 128) }],
      [
        "the list of commits is cut off",
        {
          git: async (args, options) => ({
            ...(await defaultGitRunner(args, options)),
            ...(args.includes("--missing=print") ? { truncated: true } : {}),
          }),
        },
      ],
      ["the new lines do not read", { git: ending("diff", 128) }],
      ["the remote does not list", { git: ending("--symref", 128) }],
      ["the common history does not read", { git: ending("merge-base", 128) }],
    ];
    for (const [why, change] of unchecked) {
      test(`nothing goes when ${why}`, async () => {
        const own = await session(change);
        await own.commit({ "a.txt": "a\n" });
        const pushed = await own.gitPush(`HEAD:${TOPIC}`);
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
        if (there) await own.gitPush(`HEAD:${TOPIC}`);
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
        const pushed = await own.gitPush("--force", `HEAD:${TOPIC}`);
        expect(pushed.code).not.toBe(0);
        expect(theirs).not.toBe("");
        expect((await own.remote())[TOPIC]).toBe(theirs);
        expect(own.records.at(-1)).toMatchObject({
          unknown: false,
          outcome: { state: "failed", refusal: "non_fast_forward" },
        });
      }
    });

    test("a shallow copy's push builds on what GitHub has, and a stray body on nothing", async () => {
      const own = await session();
      const second = await own.commit({ "a.txt": "a\n" });
      await own.gitPush(`HEAD:${TOPIC}`);
      const third = await own.commit({ "a.txt": "b\n" });
      const shallow = await own.raw(
        Buffer.concat([
          Buffer.from(packet(`shallow ${second}\n`)),
          bodyOf([[second, third, TOPIC]], await own.pack(third, second)),
        ]),
      );
      expect(shallow).toContain(`ok ${TOPIC}`);
      for (const body of ["", "zzzz", "0010not a command", "ffff"]) {
        expect(await own.raw(body)).toContain("could not be read");
      }
      expect(own.sentTo()).toHaveLength(2);
    });
  });

  describe("is judged as things are when it goes", () => {
    const changes: Array<[Partial<Session>, string]> = [
      [{ lendRefusal: "not_lent" }, "do not let it push"],
      [{ lendRefusal: "access_lost" }, "may no longer use this session"],
      [{ lendRefusal: "budget_spent" }, "budget for the month is 0 or used up"],
      [
        { state: { requesterRefusal: "attempt_outside_requester" } },
        "someone who could not be confirmed",
      ],
      [
        { toolsRefused: "shared_tools_channel_off" },
        "in a channel that another organization shares, and this is one",
      ],
      [{ state: { readsOnly: true } }, "only reads"],
      [{ state: { turnId: null } }, "no turn of this session is running"],
      [{ state: { turnId: "2" } }, "the turn that started this push has ended"],
      [{ state: null }, "do not let it push"],
      [{ policy: { push: "deny" } }, "do not let it push"],
      [{ policy: { stopped: true } }, "a person stopped this session"],
      [{ policy: { agentDeleted: true } }, "this agent was deleted"],
    ];
    const cannotTell: Partial<Session> = { unjudged: true };

    test("after it waited for its turn", async () => {
      const host = sharedHost();
      const holding = heldAt("push");
      const holders = await Promise.all(
        [1, 2].map(() => session({ git: holding.git }, host)),
      );
      const waiters = await Promise.all(
        [...changes, [cannotTell, ""] as const].map(async ([change, said]) => ({
          change,
          said,
          own: await session({}, host),
        })),
      );
      for (const own of [...holders, ...waiters.map(({ own }) => own)]) {
        await own.commit({ "a.txt": "a\n" });
      }
      const held = holders.map((own) => own.gitPush(`HEAD:${TOPIC}`));
      await until(() => holding.state.waiting === 2, "both turns taken");
      const waited = waiters.map(({ own }) => own.gitPush(`HEAD:${TOPIC}`));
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
      // The host opens every session's pack with the git of one of them, and
      // reads each twice: only the two that went were opened.
      const opened = [...holders, ...waiters.map(({ own }) => own)]
        .flatMap(({ argv }) => argv)
        .filter((args) => args.includes("index-pack"));
      expect(opened).toHaveLength(holders.length * 2);
    }, 60_000);

    // The last thing read of the commits, and the send of the first branch.
    for (const [when, command, gone] of [
      ["while its commits were checked", "diff", []],
      ["between two branches", "push", ["refs/heads/one"]],
    ] as const) {
      test(`after a change ${when}`, async () => {
        await Promise.all(
          [
            ...changes,
            [cannotTell, "could not check the commits"] as const,
            // The gate has no token for a repository that moved, either.
            [
              { base: "two" },
              gone.length === 0
                ? "settings in Werft changed"
                : "No access to GitHub was to be had",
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

    test("and one its client hung up on sends no further branch", async () => {
      const holding = heldAt("push");
      const own = await session({ git: holding.git });
      const commit = await own.commit({ "a.txt": "a\n" });
      const body = bodyOf(
        [
          [null, commit, "refs/heads/one"],
          [null, commit, "refs/heads/two"],
        ],
        await own.pack(commit, own.first),
      );
      const client = new AbortController();
      const answer = own.push.receive(
        own.attempt,
        "app",
        new Blob([body]).stream(),
        client.signal,
      );
      await until(() => holding.state.waiting === 1, "the first of them");
      client.abort();
      holding.release();
      // The first was on its way and has gone; it is on record as pushed.
      expect(await answer).toContain(
        "ng refs/heads/two Not pushed: git's connection closed",
      );
      expect(await own.remote()).toEqual({
        "refs/heads/main": own.first,
        "refs/heads/one": commit,
      });
      expect(own.records.map(({ outcome }) => outcome.state)).toEqual([
        "pushed",
        "failed",
      ]);
    });
  });

  describe("takes no more of the server than its own share", () => {
    test("one the disk has no room for is told so, and leaves nothing there", async () => {
      const own = await session({ room: 0 });
      await own.commit({
        "big.bin": randomBytes(1_200_000).toString("base64"),
      });
      const pushed = await own.gitPush(`HEAD:${TOPIC}`);
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("no disk space left for a push");
      expect(own.records).toMatchObject([
        { command: null, outcome: { state: "failed", refusal: "push_failed" } },
      ]);
      expect(own.argv.flat()).not.toContain("index-pack");
      expect(own.sentTo()).toEqual([]);
      expect(await own.left()).toEqual([]);
      own.settings.room = null;
      expect((await own.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
    });

    test("a session's pushes go one at a time, and another session's go meanwhile", async () => {
      const host = sharedHost();
      const holding = heldAt("push");
      const many = await session({ git: holding.git }, host);
      const other = await session({}, host);
      for (const own of [many, other]) await own.commit({ "a.txt": "a\n" });
      const held = ["one", "two", "three"].map((branch) =>
        many.gitPush(`HEAD:refs/heads/${branch}`),
      );
      await until(() => holding.state.waiting === 1, "the first of them");
      expect((await other.gitPush(`HEAD:${TOPIC}`)).code).toBe(0);
      expect(holding.state.most).toBe(1);
      holding.release();
      for (const pushed of await Promise.all(held)) expect(pushed.code).toBe(0);
      expect(holding.state.most).toBe(1);
      expect(Object.keys(await many.remote())).toHaveLength(4);
    }, 30_000);

    test("the body of a push that waits behind the session's own is not read, and one hung up leaves the line", async () => {
      const own = await session();
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const read: string[] = [];
      const next = (name: string, signal = new AbortController().signal) => {
        async function* body() {
          read.push(name);
          if (name === "first") await held;
          yield Buffer.from("0000");
        }
        return own.push.receive(own.attempt, "app", body(), signal);
      };
      const first = next("first");
      const hangUp = new AbortController();
      const gone = next("gone", hangUp.signal).catch(() => "hung up");
      const behind = next("behind");
      hangUp.abort();
      expect(await gone).toBe("hung up");
      const last = next("last");
      await Bun.sleep(20);
      expect(read).toEqual(["first"]);
      release();
      // The request git sends ahead of a large push has nothing to be told.
      expect(await Promise.all([first, behind, last])).toEqual(["", "", ""]);
      expect(read).toEqual(["first", "behind", "last"]);
    });

    test("branches are listed for four sessions at once, and once for each", async () => {
      const host = sharedHost();
      const holding = heldAt("ls-remote");
      const sessions = await Promise.all(
        Array.from({ length: 6 }, () => session({ git: holding.git }, host)),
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

  describe("a name a session has pushed to runs no workflow", () => {
    test("whichever session asks, while one nobody pushed to runs", async () => {
      const own = await session();
      await own.seed("release/people");
      await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/release/one")).code).toBe(0);
      expect((await own.gitPush("HEAD:refs/tags/release/two")).code).toBe(0);
      await own.seed("release/two");
      const other = crypto.randomUUID();
      for (const [name, by] of [
        ["release/one", own.sessionId],
        ["release/one", other],
        ["release/two", other],
      ] as const) {
        expect(await own.startRun(name, by)).toBe("pushed_ref_refused");
      }
      expect(await own.startRun("release/people", other)).toBe("started");
      expect(own.runs()).toEqual(["release/people"]);
    });

    test("the default branch and a tag", async () => {
      const own = await session();
      const commit = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(0);
      expect((await own.remote())["refs/heads/main"]).toBe(commit);
      expect(await own.startRun("main")).toBe("started");
      expect((await own.gitPush("HEAD:refs/tags/main")).code).not.toBe(0);
      await database.exec(
        "UPDATE agent_pushed_branches SET run_starts_before = now() - interval '1 second'",
      );
      expect((await own.gitPush("HEAD:refs/tags/main")).code).toBe(0);
      expect(await own.startRun("main")).toBe("pushed_ref_refused");
      expect(own.runs()).toEqual(["main"]);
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
      expect(pushed.said).toContain("could not check the commits");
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
      expect(own.begun).toEqual([]);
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

  describe("while merging is off, brings no open pull request into the branch it merges into", () => {
    const OFF = {
      agent: { agent: false, workspace: true },
      workspace: { agent: true, workspace: false },
      both: { agent: false, workspace: false },
    } as const;
    /** `work` is open into `into`, and the copy's HEAD is `work`'s. */
    const opened = async (merge: Session["merge"], into = "main") => {
      const own = await session({ merge });
      if (into !== "main") await own.seed(into);
      await own.commit({ "a.txt": "a\n" });
      await own.seed("work");
      const { head } = await own.openPull(into, "work");
      return { own, head: head.sha };
    };

    test.each(["agent", "workspace", "both"] as const)(
      "off for the %s: neither its commit nor a merge of it, into the default branch or another",
      async (side) => {
        for (const into of ["main", "release/x"]) {
          const { own } = await opened(OFF[side], into);
          const before = await own.remote();
          const ref = `refs/heads/${into}`;
          for (const how of ["as it is", "in a merge commit"]) {
            if (how === "in a merge commit") {
              await own.git("checkout", "--quiet", "-b", "side", own.first);
              await own.git(
                ...["-c", "user.name=t", "-c", "user.email=t@example.test"],
                ...["merge", "--quiet", "--no-ff", "-m", "join", "main"],
              );
            }
            const { code, said } = await own.gitPush(`HEAD:${ref}`);
            expect([how, code]).toEqual([how, 1]);
            // The client wraps nothing: the reason is one line to the agent.
            expect(said).toContain("merging is turned off for this agent");
            expect(said).toContain("The push can go without those commits");
          }
          expect(await own.remote()).toEqual(before);
          expect(own.sentTo()).toEqual([]);
          expect(own.begun).toEqual([]);
        }
      },
    );

    test("a branch no pull request merges into, one of its own, and other commits go", async () => {
      const { own, head } = await opened(OFF.both);
      // The pull request's own branch, and another there already.
      await own.git("branch", "older", own.first);
      await own.seed("other", "older");
      expect((await own.gitPush("HEAD:refs/heads/other")).code).toBe(0);
      expect((await own.gitPush("HEAD:refs/heads/new")).code).toBe(0);
      await own.commit({ "b.txt": "b\n" });
      expect((await own.gitPush("HEAD:refs/heads/work")).code).toBe(0);
      // What the pull request is open on, without its commits.
      await own.git("checkout", "--quiet", "-b", "side", own.first);
      const alone = await own.commit({ "c.txt": "c\n" });
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(0);
      expect(await own.remote()).toMatchObject({
        "refs/heads/main": alone,
        "refs/heads/other": head,
      });
    });

    test("with both on it goes as any push does, and no pull request is read", async () => {
      const { own, head } = await opened({ agent: true, workspace: true });
      const reads = () =>
        github.apiRequests.filter(
          ({ method, path }) =>
            method === "GET" &&
            path.startsWith(`/repos/acme/${own.name}/pulls`),
        ).length;
      const before = reads();
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(0);
      expect((await own.remote())["refs/heads/main"]).toBe(head);
      expect(reads()).toBe(before);
    });

    test("a session that never merges does not either, with both on, and still pushes its own branch", async () => {
      const own = await session({ neverMerges: true });
      await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/work")).code).toBe(0);
      await own.openPull("main", "work");
      const { code, said } = await own.gitPush("HEAD:refs/heads/main");
      expect(code).toBe(1);
      expect(said).toContain("on GitHub, or ask in a new session");
      expect(said).not.toContain("merging is turned off for this agent");
      expect((await own.remote())["refs/heads/main"]).toBe(own.first);
      await own.commit({ "b.txt": "b\n" });
      expect((await own.gitPush("HEAD:refs/heads/work")).code).toBe(0);
    });

    test("a turn no person asked for does not either, with both on, and still pushes its own branch; a person's does", async () => {
      const change = { unasked: true };
      const own = await session(change);
      const head = await own.commit({ "a.txt": "a\n" });
      expect((await own.gitPush("HEAD:refs/heads/work")).code).toBe(0);
      await own.openPull("main", "work");
      const { code, said } = await own.gitPush("HEAD:refs/heads/main");
      expect(code).toBe(1);
      expect(said).toContain("no person asked for it");
      expect((await own.remote())["refs/heads/main"]).toBe(own.first);
      own.settings.unasked = false;
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(0);
      expect((await own.remote())["refs/heads/main"]).toBe(head);
    });

    test("when the open pull requests cannot be read, nothing goes", async () => {
      const { own } = await opened(OFF.agent);
      const before = await own.remote();
      github.failNext(1, 403, /\/pulls(\?|$)/);
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(1);
      expect(await own.remote()).toEqual(before);
      expect(own.sentTo()).toEqual([]);
    });

    test("nor when the commits of one cannot be", async () => {
      const own = await session({
        merge: OFF.both,
        git: async (args, options) =>
          args.some((arg) => arg.includes(":refs/held/"))
            ? { exitCode: 128, stdout: "", stderr: "" }
            : await defaultGitRunner(args, options),
      });
      await own.commit({ "a.txt": "a\n" });
      await own.seed("work");
      await own.openPull("main", "work");
      await own.git("checkout", "--quiet", "-b", "side", own.first);
      await own.commit({ "c.txt": "c\n" });
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(1);
      expect((await own.remote())["refs/heads/main"]).toBe(own.first);
    });

    test("nor any earlier commit that only the pull request has", async () => {
      const own = await session({ merge: OFF.both });
      const one = await own.commit({ "a.txt": "a\n" });
      await own.commit({ "b.txt": "b\n" });
      await own.seed("work");
      await own.openPull("main", "work");
      const { code, said } = await own.gitPush(`${one}:refs/heads/main`);
      expect(code).toBe(1);
      expect(said).toContain("merging is turned off for this agent");
      // Nor with work of its own on it.
      await own.git("checkout", "--quiet", "-b", "side", one);
      await own.commit({ "c.txt": "c\n" });
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(1);
      expect((await own.remote())["refs/heads/main"]).toBe(own.first);
    });

    test("nor what it had before its branch went on, by commits this push does not know", async () => {
      const { own, head } = await opened(OFF.both);
      await own.git("checkout", "--quiet", "-b", "ahead");
      await own.git(
        ...["-c", "user.name=t", "-c", "user.email=t@example.test"],
        ...["commit", "--quiet", "--allow-empty", "-m", "nothing"],
      );
      await own.seed("work", "ahead");
      await own.git("checkout", "--quiet", "main");
      await own.git("branch", "--quiet", "-D", "ahead");
      expect((await own.gitPush(`${head}:refs/heads/main`)).code).toBe(1);
      expect((await own.remote())["refs/heads/main"]).toBe(own.first);
    });

    test("nor the default branch, while a pull request of it is open", async () => {
      const own = await session({ merge: OFF.both });
      await own.seed("release/x");
      await own.commit({ "a.txt": "a\n" });
      await own.seed("main");
      await own.openPull("release/x", "main");
      expect((await own.gitPush("HEAD:refs/heads/release/x")).code).toBe(1);
      expect((await own.remote())["refs/heads/release/x"]).toBe(own.first);
    });

    test("nor into the branch deleted and made again", async () => {
      const { own } = await opened(OFF.both, "release/x");
      const gone = await own.gitPush(":refs/heads/release/x");
      const again = await own.gitPush("HEAD:refs/heads/release/x");
      expect([gone.code, again.code]).toEqual([0, 1]);
      expect(await own.remote()).not.toHaveProperty(["refs/heads/release/x"]);
    });

    test("nor when merging goes off while the push is checked; pushed again, it is told why", async () => {
      const merge = { agent: true, workspace: true };
      let turnsOff = true;
      const own = await session({
        merge,
        git: async (args, options) => {
          if (turnsOff && args.includes("--symref")) merge.agent = false;
          return await defaultGitRunner(args, options);
        },
      });
      await own.commit({ "a.txt": "a\n" });
      await own.seed("work");
      await own.openPull("main", "work");
      merge.agent = true;
      const pushed = await own.gitPush("HEAD:refs/heads/main");
      expect([merge.agent, pushed.code]).toEqual([false, 1]);
      expect(pushed.said).toContain("settings in Werft changed");
      expect(own.begun).toEqual([]);
      turnsOff = false;
      const again = await own.gitPush("HEAD:refs/heads/main");
      expect(again.said).toContain("merging is turned off for this agent");
      expect((await own.remote())["refs/heads/main"]).toBe(own.first);
    });

    test("what a merged pull request had goes, and so does a branch that took the default one in", async () => {
      const own = await session({ merge: OFF.both });
      await own.git("checkout", "--quiet", "-b", "done");
      const done = await own.commit({ "a.txt": "a\n" });
      await own.seed("done", "done");
      // A person merged it into the default branch.
      await own.openPull("main", "done");
      await own.seed("main", "done");
      for (const pull of github.pullRequests("acme", own.name)) {
        pull.state = "closed";
      }
      // One is open into each branch, and has the default branch's commits.
      await own.seed("release/x", "main");
      const theirs = await own.commit({ "b.txt": "b\n" });
      await own.seed("work", "done");
      await own.seed("backport", "done");
      await own.openPull("main", "work");
      await own.openPull("release/x", "backport");
      expect((await own.gitPush(`${done}:refs/heads/release/x`)).code).toBe(0);
      await own.git("checkout", "--quiet", "-b", "side", done);
      const next = await own.commit({ "c.txt": "c\n" });
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(0);
      expect(await own.remote()).toMatchObject({
        "refs/heads/main": next,
        "refs/heads/release/x": done,
        "refs/heads/work": theirs,
      });
    });

    test("GitHub is asked once and git fetches once, however many are open and however long they are", async () => {
      const own = await session({ merge: OFF.both });
      for (const branch of ["one", "two", "three"]) {
        await own.git("checkout", "--quiet", "-b", branch, own.first);
        for (const at of [1, 2, 3]) {
          await own.commit({ [`${branch}-${at}.txt`]: `${at}\n` });
        }
        await own.seed(branch, branch);
        await own.openPull("main", branch);
      }
      await own.git("checkout", "--quiet", "-b", "side", own.first);
      await own.commit({ "c.txt": "c\n" });
      const reads = () =>
        github.apiRequests.filter(
          ({ method, path }) =>
            method === "GET" &&
            path.startsWith(`/repos/acme/${own.name}/pulls`),
        ).length;
      const before = reads();
      own.argv.length = 0;
      expect((await own.gitPush("HEAD:refs/heads/main")).code).toBe(0);
      expect(reads() - before).toBe(1);
      expect(
        own.argv.filter((args) =>
          args.some((arg) => arg.includes(":refs/held/")),
        ),
      ).toHaveLength(1);
    });
  });

  describe("a branch a session has merged into runs no workflow", () => {
    /** `release/x` is a person's branch; the session's change is on `work`. */
    const ready = async (change: Partial<Session> = {}) => {
      const own = await session(change);
      await own.seed("release/x");
      await own.commit({ "a.txt": "a\n" });
      await own.seed("work");
      return own;
    };

    test("whichever session asks, while the default branch runs after a merge", async () => {
      const own = await ready();
      expect(await own.mergeInto("release/x", "work")).toMatchObject({
        merged: true,
        changed: true,
        method: "squash",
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
        "the App's name is not lent: GitHub off, an archived agent",
        { lendRefusal: "not_lent" },
        "do not let it push",
      ],
      [
        "whoever asked lost the session",
        { lendRefusal: "access_lost" },
        "may no longer use this session",
      ],
      [
        "the monthly budget is 0 or spent",
        { lendRefusal: "budget_spent" },
        "budget for the month is 0 or used up",
      ],
      [
        "a guest or someone unconfirmed took part",
        { state: { requesterRefusal: "attempt_outside_requester" } },
        "guest or someone who could not be confirmed",
      ],
      [
        "the session's channel has connected tools off",
        { toolsRefused: "shared_tools_channel_off" },
        "in a channel that another organization shares, and this is one",
      ],
      [
        "it has them off and the session's folder is being brought back, before any turn",
        { toolsRefused: "shared_tools_channel_off", state: { turnId: null } },
        "in a channel that another organization shares, and this is one",
      ],
      ["a look-around run asks", { state: { readsOnly: true } }, "only reads"],
      [
        "no turn runs",
        { state: { turnId: null } },
        "no turn of this session is running",
      ],
      [
        "nobody stands behind it",
        { state: { actor: null } },
        "do not let it push",
      ],
      ["the session has no agent", { state: null }, "do not let it push"],
      [
        "the push policy is not allow",
        { policy: { push: "deny" } },
        "do not let it push",
      ],
      [
        "the repository is not the agent's",
        { policy: { repositoryId: null, github: null } },
        "do not let it push",
      ],
      [
        "the session is stopped",
        { policy: { stopped: true } },
        "a person stopped this session",
      ],
      [
        "the agent was deleted",
        { policy: { agentDeleted: true } },
        "this agent was deleted",
      ],
      [
        "the App is no longer installed on the repository",
        { installed: false },
        "GitHub",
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
          bodyOf([[null, commit, TOPIC]], await own.pack(commit, own.first)),
        );
        expect(answer).toContain(`ng ${TOPIC} `);
        expect(answer).toContain(said);
        expect(github.tokenRequests).toHaveLength(tokens);
        expect(own.argv).toEqual([]);
        expect(own.calls).not.toContain("git_push");
        // A refusal of the policy's leaves its receipt, one of who asked its own.
        const policy =
          change.policy !== undefined || change.installed === false;
        expect(own.records).toHaveLength(policy ? 2 : 0);
      });
    }

    test("the attempt no longer holds the session", async () => {
      const own = await session({ fenced: false });
      await own.commit({ "a.txt": "a\n" });
      const pushed = await own.gitPush(`HEAD:${TOPIC}`);
      expect(pushed.code).not.toBe(0);
      expect(pushed.said).toContain("another worker has this session now");
      expect(own.sentTo()).toEqual([]);
    });

    test("no grant of this listener's comes with it, and other paths are not taken", async () => {
      const own = await session();
      for (const token of [
        undefined,
        "none",
        signBuiltinMcpGrant(randomBytes(32), own.attempt, Date.now()),
      ]) {
        const response = await fetch(
          `${own.url}/info/refs?service=git-receive-pack`,
          token === undefined
            ? {}
            : { headers: { authorization: `Bearer ${token}` } },
        );
        expect(response.status).toBe(401);
      }
      expect((await fetch(`${own.url}/git-upload-pack`)).status).toBe(418);
      expect(own.argv).toEqual([]);
    });
  });
});
