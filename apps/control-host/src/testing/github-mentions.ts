// Test fixtures only: a workspace whose agents work on one GitHub repository,
// what people write there, and the two passes over it. GitHub is a list in
// memory and the judgment is given; everything between is the api's own.
import { randomUUID } from "node:crypto";
import { GITHUB_LINK_TENANT, type SessionId } from "@werft-ai/contracts";
import {
  agents,
  catalogRepositories,
  createPostgresAgentStore,
  createPostgresGitHubGateStore,
  createPostgresPullRequests,
  createPostgresTurnInterrupts,
  type Database,
  githubApps,
  githubMentionReads,
  githubMentions,
  githubWork,
  linkedAccounts,
  sessions as sessionRows,
  turns,
} from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  type Caller,
  createInterruptService,
  type GitHubMentionApi,
  type GitHubWords,
  type GitHubWordsSource,
  type MentionJudged,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { wireMentionAnswer, wireMentions } from "../wiring/github-mentions.ts";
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
    getPullRequest: async (number: number) => ({
      pullRequest: {
        number,
        state: "open",
        mergedAt: null,
        head: "fix/login",
        headSha: "a".repeat(40),
        base: "main",
      },
    }),
    permissionOfAccount: async (id: number) => permissions.get(id) ?? "none",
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
    seen,
    posts,
    permissions,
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

  const { agentId } = await anotherAgent(db, workspaceId);
  const agentNamed = async (id: string, name: string) => {
    await db.update(agents).set({ name }).where(eq(agents.id, id));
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

  const posting: Omit<Parameters<typeof wireMentionAnswer>[0], "receipts"> = {
    db,
    gate: {
      mentionWork: async (_, beforeWrite) => {
        await beforeWrite();
        return {
          api: github.api,
          repo: { owner: "acme", name: "api" },
          connectionId,
        };
      },
      conversationRepositories: async ({ agentId: id }) => ({
        repositories: working.has(id)
          ? [
              {
                id: REPOSITORY,
                repo: { owner: "acme", name: "api" },
                branch: "main",
              },
            ]
          : [],
        ci: true,
      }),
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
      interrupts: createInterruptService({
        authorization,
        store: createPostgresTurnInterrupts(db, {
          logger: { info() {}, warn() {}, error() {} } as never,
        }),
      }),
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
  /** Works on what was taken in, waits left out. */
  async function work() {
    await db
      .update(githubMentions)
      .set({ nextTryAt: new Date(0) })
      .where(isNotNull(githubMentions.nextTryAt));
    await wired().pass.runOnce();
  }
  const mentionsOf = () =>
    db
      .select()
      .from(githubMentions)
      .where(eq(githubMentions.workspaceId, workspaceId))
      .orderBy(asc(githubMentions.receivedAt));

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
    store: wired().store,
    writer,
    read,
    work,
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
    head: "fix/login",
    base: "main",
    created: true,
    githubRepositoryId: GITHUB_REPOSITORY,
    follow: true,
  });
