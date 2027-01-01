// Test fixtures only: a workspace whose agents work on one GitHub repository,
// what people write there, and the two passes over it. GitHub is a list in
// memory and the judgment is given; everything between is the api's own.
import { randomBytes, randomUUID } from "node:crypto";
import {
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  GITHUB_LINK_TENANT,
  type SessionId,
} from "@werft-ai/contracts";
import {
  agentGitHubSettings,
  agents,
  catalogRepositories,
  createPostgresAgentStore,
  createPostgresGitHubGateStore,
  createPostgresPullRequests,
  createPostgresSessionAttributionStore,
  createPostgresSessionPushes,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  type Database,
  githubApps,
  githubMentionReads,
  githubMentions,
  githubWork,
  githubWorkspaceSettings,
  linkedAccounts,
  sessions as sessionRows,
  turns,
} from "@werft-ai/db";
import { markMentionsSince } from "@werft-ai/db/github-work";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  type Caller,
  createGitHubGate,
  createInterruptService,
  createSessionStop,
  GitHubCallError,
  type GitHubMentionApi,
  GitHubUnavailableError,
  type GitHubWords,
  type GitHubWordsSource,
  type MentionJudged,
  type SessionServiceError,
} from "@werft-ai/platform";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { wireMentionAnswer, wireMentions } from "../wiring/github-mentions.ts";
import { wireGitHubWork } from "../wiring/github-work.ts";
import { testCatalog } from "./catalog.ts";
import {
  anotherAgent,
  handoffSessions,
  makeReceiverPrivate,
  runLastTurn,
} from "./handoffs.ts";
import { allowRepositories } from "./releases.ts";

export const SLUG = "harbor-werft";
export const REPOSITORY = "app";
export const GITHUB_REPOSITORY = 77;
/** The App's own account on GitHub. */
const APP = { id: 1, login: `${SLUG}[bot]`, isBot: true };
/** What the check for secrets finds in a text here. */
export const HELD_TEXT = "(held by the check)";
/** The branch of each pull request, and the commit `main` is on. */
const HEAD = "fix/login";
export const MAIN = "b".repeat(40);

export type Person = { id: number; login: string; isBot: boolean };
type Permission = Awaited<ReturnType<GitHubMentionApi["permissionOfAccount"]>>;
type Judge = Parameters<typeof wireMentions>[0]["judge"];
type Written = GitHubWords & {
  edits: { at: Date; editor: { login: string } | null }[];
};

/** A repository on GitHub, as `GitHubMentionApi` reads and writes it. */
export function fakeGitHub() {
  let ids = 100;
  const written: Written[] = [];
  const permissions = new Map<number, Permission>();
  const seen: number[] = [];
  /** What the App posted, in order: a comment upserted again is one. */
  const posts: { number: number; body: string; replyTo: number | null }[] = [];
  /** What GitHub answers with an error of its own for now. */
  const failing = new Set<"permissions" | "posts" | "pulls">();
  const answers = (what: "permissions" | "posts" | "pulls") => {
    if (failing.has(what)) throw new GitHubCallError(what, 502, null);
  };
  const pull = { headSha: "a".repeat(40), base: "main" };
  /** What each commit that `main` has not was built on. */
  const builtOn = new Map<string, readonly string[]>([[pull.headSha, [MAIN]]]);
  const commits = (...on: string[]) => {
    const sha = randomBytes(20).toString("hex");
    builtOn.set(sha, on);
    return sha;
  };
  /** The commits merges were asked of GitHub for. */
  const merges: string[] = [];

  const add = (
    words: Pick<GitHubWords, "source" | "number" | "body" | "author"> &
      Partial<GitHubWords>,
  ): Written => {
    ids += 1;
    const at = words.createdAt ?? new Date();
    const one: Written = {
      id: words.source === "item" ? 0 : ids,
      onPullRequest: true,
      title: words.source === "item" ? "Fix login timeout" : null,
      byThisApp: words.author?.id === APP.id,
      viaApp: null,
      replyTo: null,
      at: null,
      nodeId: `node-${ids}`,
      createdAt: at,
      updatedAt: at,
      edits: [],
      ...words,
    };
    written.push(one);
    return one;
  };
  const find = (source: GitHubWordsSource, number: number, id: number) =>
    written.find(
      (one) => one.source === source && one.number === number && one.id === id,
    );
  const say = (
    source: GitHubWordsSource,
    number: number,
    body: string,
    replyTo: number | null,
  ) => {
    const { onPullRequest } = find("item", number, 0) ?? {};
    const one = add({
      source,
      number,
      body,
      author: APP,
      replyTo,
      onPullRequest: onPullRequest ?? true,
    });
    posts.push({ number, body, replyTo });
    return { id: one.id, url: "https://github.com/acme/api" };
  };

  const api = {
    maxBodyLength: 65_536,
    getRepository: async () => ({ id: GITHUB_REPOSITORY }),
    async listChangedWords(source: GitHubWordsSource, since: Date) {
      const words = written
        .filter((one) => one.source === source && one.updatedAt >= since)
        .sort((one, other) => +one.updatedAt - +other.updatedAt);
      return { words, more: false };
    },
    readWords: async (
      source: GitHubWordsSource,
      { number, id }: { number: number; id: number },
    ) => find(source, number, id) ?? null,
    listNewestWords: async (source: GitHubWordsSource, number: number) => ({
      words: written.filter(
        (one) => one.source === source && one.number === number,
      ),
      older: false,
    }),
    listCommitTitles: async () => ({
      commits: [{ sha: "a".repeat(40), title: "Retry once" }],
      more: false,
    }),
    listPullRequestFiles: async () => ({ files: [] }),
    getCommitCi: async () => ({ checkRuns: [], truncated: false }),
    async getPullRequest(number: number) {
      answers("pulls");
      return {
        pullRequest: {
          number,
          state: "open",
          mergedAt: null,
          head: HEAD,
          headSha: pull.headSha,
          base: pull.base,
          title: "Fix login timeout",
          openedBy: "octocat",
          url: `https://github.com/acme/api/pull/${number}`,
          changedFiles: 0,
        },
      };
    },
    findPullRequestForBranch: async () => null,
    getBranchHead: async () => ({ commitSha: MAIN, treeSha: MAIN }),
    async parentsSince(_: string, head: string) {
      const found = new Map<string, readonly string[]>();
      const take = (sha: string) => {
        const on = builtOn.get(sha);
        if (on === undefined || found.has(sha)) return;
        found.set(sha, on);
        on.forEach(take);
      };
      take(head);
      return found;
    },
    // GitHub merges the commit the request names, or nothing.
    async mergePullRequest({ sha }: { sha: string }) {
      merges.push(sha);
      if (sha !== pull.headSha) {
        throw new GitHubCallError("pull request merge", 409, null);
      }
      return { merged: true, sha: "c".repeat(40) };
    },
    async permissionOfAccount(id: number) {
      answers("permissions");
      return permissions.get(id) ?? "none";
    },
    async markSeen(_: GitHubWordsSource, { id }: { id: number }) {
      if (!seen.includes(id)) seen.push(id);
    },
    listItemEdits: async (_: number, nodes: readonly string[]) => ({
      texts: written
        .filter(({ nodeId }) => nodes.includes(nodeId))
        .map(({ nodeId, edits }) => ({
          id: nodeId,
          latest: edits,
          total: edits.length,
        })),
      whole: true,
    }),
    async upsertComment(number: number, marker: string | null, body: string) {
      answers("posts");
      const before = written.find(
        (one) =>
          one.source === "comment" &&
          one.byThisApp &&
          marker !== null &&
          one.body.includes(marker),
      );
      return before === undefined
        ? say("comment", number, `${body}\n\n${marker}`, null)
        : { id: before.id, url: "https://github.com/acme/api" };
    },
    replyToReviewComment: async (number: number, to: number, body: string) =>
      say("line", number, body, to),
  } as unknown as GitHubMentionApi;

  return {
    api,
    /** Asks `beforeWrite` ahead of each write, as the adapter does. */
    writesAfter: (beforeWrite: () => Promise<void>): GitHubMentionApi => ({
      ...api,
      async markSeen(...of) {
        await beforeWrite();
        return await api.markSeen(...of);
      },
      async upsertComment(...of) {
        await beforeWrite();
        return await api.upsertComment(...of);
      },
      async replyToReviewComment(...of) {
        await beforeWrite();
        return await api.replyToReviewComment(...of);
      },
    }),
    /** As `writesAfter`, for a merge; `atLast` comes as GitHub is asked. */
    mergesAfter: (
      beforeWrite: () => Promise<void>,
      atLast: () => void,
    ): GitHubMentionApi => ({
      ...api,
      async mergePullRequest(input) {
        await beforeWrite();
        atLast();
        return await api.mergePullRequest(input);
      },
    }),
    seen,
    posts,
    merges,
    permissions,
    failing,
    head: () => pull.headSha,
    /** A commit on those, which no branch has yet. */
    commits,
    /** `sha`, or else one more commit, is each pull request's head now. */
    pushes(sha = commits(pull.headSha)) {
      pull.headSha = sha;
      return sha;
    },
    /** Each pull request is to be merged into this branch now. */
    retargets(base: string) {
      pull.base = base;
    },
    /** All that is written there becomes older by `ms`. */
    ages(ms: number) {
      for (const one of written) {
        one.createdAt = new Date(+one.createdAt - ms);
        one.updatedAt = new Date(+one.updatedAt - ms);
      }
    },
    /** The issue or pull request itself. */
    opens: (number: number, author: Person, more: Partial<GitHubWords> = {}) =>
      add({ source: "item", number, body: "", author, ...more }),
    comments: (
      number: number,
      author: Person,
      body: string,
      more: Partial<GitHubWords> = {},
    ) =>
      add({
        source: "comment",
        number,
        author,
        body,
        onPullRequest: find("item", number, 0)?.onPullRequest ?? true,
        ...more,
      }),
    /** Edited by `editor` once more; GitHub shows the edit. */
    edits(words: GitHubWords, body: string, editor: Person) {
      const one = written.find(({ nodeId }) => nodeId === words.nodeId);
      if (one === undefined) throw new Error("no such text");
      const at = new Date(Math.max(Date.now(), +one.updatedAt + 1));
      Object.assign(one, { body, updatedAt: at });
      one.edits.push({ at, editor: { login: editor.login } });
    },
    deletes(words: GitHubWords) {
      written.splice(
        written.findIndex(({ nodeId }) => nodeId === words.nodeId),
        1,
      );
    },
  };
}

export type MentionWorld = Awaited<ReturnType<typeof mentionWorld>>;

let accounts = 1_000;

export async function mentionWorld(db: Database) {
  await markMentionsSince(db);
  const workspaceId = randomUUID();
  const github = fakeGitHub();
  const catalog = testCatalog({
    repositories: {
      [REPOSITORY]: {
        url: "https://github.com/acme/api.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  });
  const authorization = databasePolicy(db);
  const sessions = handoffSessions(db, { catalog });
  const connectionId = randomUUID();
  const working = new Set<string>();
  const callers = new Map<string, Caller>();
  /** What the judge says next, and what it was asked. */
  const asked: Parameters<Judge>[0][] = [];
  let answers: MentionJudged | ((input: Parameters<Judge>[0]) => unknown) = {
    outcome: "undecided",
  };
  const warnings: unknown[] = [];
  /** What this api has read of its repositories, and of its agents' settings. */
  const has = { repositories: true, settings: true };
  const interrupts = createInterruptService({
    authorization,
    store: createPostgresTurnInterrupts(db, {
      logger: { info() {}, warn() {}, error() {} } as never,
    }),
  });

  const { agentId } = await anotherAgent(db, workspaceId);
  /** The list an agent's manager keeps, as the console saves it. */
  const worksOnRepositories = (id: string, repositories: string[]) =>
    db
      .insert(agentGitHubSettings)
      .values({
        agentId: id,
        workspaceId,
        repositories,
        features: GITHUB_FEATURES_NONE,
        actionsAllow: [],
        pushAttached: "ask",
      })
      .onConflictDoUpdate({
        target: agentGitHubSettings.agentId,
        set: { repositories },
      });
  const agentNamed = async (id: string, name: string) => {
    await db.update(agents).set({ name }).where(eq(agents.id, id));
    await worksOnRepositories(id, [REPOSITORY]);
    working.add(id);
    return id;
  };
  await agentNamed(agentId, "Reviewer");
  await allowRepositories(db, workspaceId, [REPOSITORY]);
  await db
    .insert(catalogRepositories)
    .values({
      id: REPOSITORY,
      owner: "acme",
      name: "api",
      url: "https://github.com/acme/api",
      branch: "main",
      source: "seed",
      githubRepositoryId: GITHUB_REPOSITORY,
    })
    .onConflictDoNothing();
  await db.insert(githubApps).values({
    id: connectionId,
    workspaceId,
    role: "author",
    appId: 7,
    slug: SLUG,
    name: "Harbor Werft",
    htmlUrl: `https://github.com/apps/${SLUG}`,
    apiBase: "https://api.github.com",
  });

  /** What happens on GitHub as a merge is asked of it. */
  let atLast = () => {};
  // The platform's own gate over the database, on one App of this GitHub.
  const connection = {
    kind: "app",
    githubCom: true,
    appId: 7,
    installed: async () => true,
    installedOn: async () => new Map([["acme/api", true]]),
    quotaKey: async () => "app",
    credential: async () => ({ credential: {}, fresh: false }),
    api: () => github.api,
    writeApi: (beforeWrite: () => Promise<void>) =>
      github.mergesAfter(beforeWrite, () => atLast()),
    mentionApi: github.writesAfter,
  };
  const gate = createGitHubGate({
    store: createPostgresGitHubGateStore(db),
    catalog,
    connections: () =>
      ({
        kind: "registered",
        candidates: [{ id: connectionId, appId: 7, connection }],
      }) as never,
  });
  const posting: Omit<Parameters<typeof wireMentionAnswer>[0], "receipts"> = {
    db,
    gate: {
      grant: (work) => gate.grant(work),
      mentionWork: async (at, beforeWrite) =>
        has.repositories ? await gate.mentionWork(at, beforeWrite) : null,
      async conversationRepositories({ agentId: id }) {
        if (!has.settings) throw new GitHubUnavailableError("not read");
        return {
          repositories:
            has.repositories && working.has(id)
              ? [
                  {
                    id: REPOSITORY,
                    repo: { owner: "acme", name: "api" },
                    branch: "main",
                  },
                ]
              : [],
          ci: true,
        };
      },
    },
    agents: createPostgresAgentStore(db),
    checkText: async ({ body }) =>
      String(body).includes(HELD_TEXT)
        ? { refusal: "secret_found", places: ["body line 1"] }
        : null,
    consoleOrigin: "https://werft.example",
  };
  const wired = () =>
    wireMentions({
      ...posting,
      sessions,
      authorization,
      interrupts,
      repositoriesKnown: () => has.repositories,
      logger: {
        info() {},
        warn: (message: string, fields?: object) =>
          warnings.push({ message, ...fields }),
        error() {},
      } as never,
      judge: async (input) => {
        asked.push(input);
        return (
          typeof answers === "function" ? await answers(input) : answers
        ) as MentionJudged;
      },
    });

  /** A GitHub account; `may` in the repository, linked or not in Werft. */
  async function writer({
    may = "write" as Permission,
    linked = true,
  } = {}): Promise<Person & { caller: Caller }> {
    accounts += 1;
    const account = { id: accounts, login: `user-${accounts}`, isBot: false };
    github.permissions.set(account.id, may);
    const caller = await person(db, workspaceId, "member");
    callers.set(idOf(caller), caller);
    await joinFixtureTeam(db, workspaceId, idOf(caller));
    if (linked) {
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId,
        userId: idOf(caller),
        provider: "github",
        externalTenant: GITHUB_LINK_TENANT,
        externalUserId: String(account.id),
        externalUserName: account.login,
        verifiedVia: "github_oauth",
        verifiedAt: new Date(),
      });
    }
    return { ...account, caller };
  }

  /** Reads the repository, as a replica's pass does when it is due. */
  async function read() {
    await db.update(githubMentionReads).set({ nextReadAt: new Date(0) });
    await wired()
      .readsWith(() => {})
      .runOnce();
  }
  const { pass, store } = wired();
  /** Works on what was taken in, waits left out, on this api or on `other`. */
  async function work(other = pass) {
    await db
      .update(githubMentions)
      .set({ nextTryAt: new Date(0) })
      .where(isNotNull(githubMentions.nextTryAt));
    await other.workOnce();
  }
  /** Asks of the writers of the turns in line, as once a while has passed. */
  async function confirm() {
    await db.update(githubMentions).set({ writerSeenAt: null });
    // One that waits before it asks again is not this api's.
    await wired().pass.confirmOnce();
  }
  const mentionsOf = () =>
    db
      .select()
      .from(githubMentions)
      .where(eq(githubMentions.workspaceId, workspaceId))
      .orderBy(asc(githubMentions.calledAt), asc(githubMentions.commentId));

  await read();

  return {
    workspaceId,
    agentId,
    github,
    sessions,
    working,
    asked,
    warnings,
    connectionId,
    store,
    has,
    writer,
    read,
    work,
    confirm,
    /** One more api on the same database. */
    replica: () => wired().pass,
    /** All that was written and asked for is older by `ms`. */
    async ages(ms: number) {
      github.ages(ms);
      const by = sql`${ms} * interval '1 millisecond'`;
      await db.update(githubMentions).set({
        calledAt: sql`${githubMentions.calledAt} - ${by}`,
        writerSeenAt: sql`${githubMentions.writerSeenAt} - ${by}`,
      });
    },
    /** Stops the session's work, as its person does in Slack or on the web. */
    stops: (caller: Caller, sessionId: string) =>
      createSessionStop({
        authorization,
        stops: createPostgresSessionStops(db),
        interrupts,
      }).stop(caller, sessionId, { idempotencyKey: randomUUID() }),
    mentionsOf,
    judges(next: typeof answers) {
      answers = next;
    },
    /** Read and worked on, as once the poll or a webhook had it seen. */
    async look() {
      await read();
      await work();
      return (await mentionsOf()).at(-1);
    },
    async agent(name: string) {
      const { agentId: id } = await anotherAgent(db, workspaceId);
      return agentNamed(id, name);
    },
    worksOnRepositories,
    /** The repositories an owner lets the workspace's agents work on. */
    allows: (repositories: string[]) =>
      allowRepositories(db, workspaceId, repositories),
    /** Leaves the agent to a team no writer here is in. */
    keepFromAll: (id: string) =>
      makeReceiverPrivate(db, { workspaceId, receiver: { agentId: id } }),
    unlink: (of: Person) =>
      db
        .update(linkedAccounts)
        .set({
          status: "revoked",
          revokedReason: "unlinked",
          revokedAt: new Date(),
        })
        .where(eq(linkedAccounts.externalUserId, String(of.id))),
    /** A session of `asker`'s whose first turn opened the pull request. */
    async opened(asker: Caller, number: number, by = agentId) {
      const { session_id } = await sessions.createSession(asker, {
        idempotencyKey: randomUUID(),
        body: {
          agent_id: by,
          message: "Fix the login timeout.",
          repository_id: REPOSITORY,
        },
      });
      const sessionId = session_id as SessionId;
      await savePullRequest(db, { workspaceId, sessionId, asker, number });
      return sessionId;
    },
    /** The session's agent answers with its tool, in the turn it is in. */
    async answers(sessionId: string, body: string) {
      const attemptId = await runLastTurn(db, sessionId as SessionId);
      const [session] = await db
        .select({ by: sessionRows.createdByUserId })
        .from(sessionRows)
        .where(eq(sessionRows.id, sessionId));
      const caller = callers.get(session?.by ?? "");
      const principal = caller?.subject.principal;
      if (!caller || !principal) throw new Error("nobody's session here");
      const { answer } = wireMentionAnswer({
        ...posting,
        receipts: createPostgresGitHubGateStore(db),
      })(authorization);
      return await answer(
        { caller, principal, ownerId: workspaceId },
        { sessionId, attemptId },
        body,
      );
    },
    /**
     * The session's agent pushes a commit to the pull requests' branch in its
     * last turn, or `sha`. Unless `known`, what GitHub made of it is not.
     */
    async pushes(sessionId: string, sha?: string, known = true) {
      const previous = github.head();
      const commit = github.pushes(sha);
      const [last] = await db
        .select({ sequence: turns.sequence })
        .from(turns)
        .where(eq(turns.sessionId, sessionId))
        .orderBy(desc(turns.sequence))
        .limit(1);
      const push = {
        ownerId: workspaceId,
        sessionId,
        turnId: String(last?.sequence),
        requestId: randomUUID(),
        actor: {} as never,
        repositoryId: REPOSITORY,
        policyApproval: null,
        policyFields: null,
        command: { ref: `refs/heads/${HEAD}`, previous, commit },
      };
      const records = createPostgresSessionPushes(db);
      const id = await records.begin(push);
      await records.end({
        ...push,
        id,
        outcome: {
          state: "pushed",
          remoteUrl: "https://github.com/acme/api",
          remoteRef: push.command.ref,
          previousCommit: previous,
        },
        unknown: !known,
        reason: null,
      });
      return commit;
    },
    /** Merging is on, for the agent and in the workspace. */
    async mayMerge() {
      const features = { ...GITHUB_FEATURES_NONE, merge: true };
      await db
        .update(agentGitHubSettings)
        .set({ features })
        .where(eq(agentGitHubSettings.agentId, agentId));
      await db
        .update(githubWorkspaceSettings)
        .set({ ceiling: { ...GITHUB_CEILING_NONE, merge: true } })
        .where(eq(githubWorkspaceSettings.workspaceId, workspaceId));
    },
    /**
     * The session's agent merges the pull request on that commit with its
     * tool; why not, where it is refused. `meanwhile` comes at the last moment.
     */
    async merges(
      { caller }: { caller: Caller },
      sessionId: string,
      number: number,
      sha: string,
      meanwhile = () => {},
    ): Promise<string> {
      const { principal } = caller.subject;
      if (!principal) throw new Error("nobody merges");
      atLast = meanwhile;
      const { pullRequestsFor } = wireGitHubWork(
        db,
        {
          attribution: createPostgresSessionAttributionStore(db),
          catalog,
          consoleOrigin: null,
        },
        {
          gate,
          store: createPostgresGitHubGateStore(db),
          checkText: async () => null,
          logger: { info() {}, warn() {}, error() {} } as never,
        },
      );
      return await pullRequestsFor(authorization)
        .merge({ caller, principal, ownerId: workspaceId }, sessionId, number, {
          readBody: async () => ({
            title: "Fix login timeout",
            opened_by: "octocat",
            commit_sha: sha,
          }),
        })
        .then(
          () => "merged",
          ({ details }: SessionServiceError) => {
            const why = details as { reason_code?: string; refusal?: string };
            return why.reason_code ?? why.refusal ?? "failed";
          },
        );
    },
    /** Whether a comment asked for the turn the session is in. */
    async isAsked(sessionId: string) {
      const attemptId = await runLastTurn(db, sessionId as SessionId);
      return await wireMentionAnswer({
        ...posting,
        receipts: createPostgresGitHubGateStore(db),
      })(authorization).asked({ sessionId, attemptId });
    },
    turnsOf: (sessionId: string) =>
      db
        .select()
        .from(turns)
        .where(eq(turns.sessionId, sessionId))
        .orderBy(asc(turns.sequence)),
    worksOn: (number: number) =>
      db
        .select()
        .from(githubWork)
        .where(
          and(
            eq(githubWork.workspaceId, workspaceId),
            eq(githubWork.pullRequestNumber, number),
          ),
        ),
  };
}

export const savePullRequest = (
  db: Database,
  {
    workspaceId,
    sessionId,
    asker,
    number,
  }: {
    workspaceId: string;
    sessionId: SessionId;
    asker: Caller;
    number: number;
  },
) =>
  createPostgresPullRequests(db).savePullRequest({
    ownerId: workspaceId,
    sessionId,
    actor: asker as never,
    repositoryId: REPOSITORY,
    number,
    url: `https://github.com/acme/api/pull/${number}`,
    title: "Fix login timeout",
    head: HEAD,
    base: "main",
    created: true,
    githubRepositoryId: GITHUB_REPOSITORY,
    follow: true,
  });
