import { randomUUID } from "node:crypto";
import { createPostgresSessionStops, type Database } from "@werft-ai/db";
import {
  askerOfSession,
  budgetRootOfSession,
  createPostgresMentionStore,
  dropWokenTurns,
} from "@werft-ai/db/github-work";
import { sanitizeText } from "@werft-ai/observability";
import {
  type AgentStore,
  type AuthorizationPolicy,
  agentLine,
  askerCaller,
  createMentionAnswer,
  createMentionPass,
  createMentionReads,
  createSessionStop,
  handoffErrorOf,
  judgeMention,
  type M1Release,
  type MentionAnswerDeps,
  type MentionPassDeps,
  type MentionStart,
  type SessionCatalog,
  type SessionService,
  SessionServiceError,
  sessionUrlOf,
  type WrittenTextCheck,
  wouldAllow,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
import { m1ReleaseOf } from "./m1-judgments.ts";

type Deps = {
  db: Database;
  gate: MentionPassDeps["gate"];
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections"> & RepositoriesRead;
  sessions: Pick<SessionService, "createSession" | "carrySession">;
  authorization: AuthorizationPolicy;
  interrupts: Parameters<typeof createSessionStop>[0]["interrupts"];
  checkText: WrittenTextCheck;
  consoleOrigin: string | null;
  /** Null where the control host reaches no provider: then no call is judged. */
  egressUrl: string | null;
  logger: MentionPassDeps["logger"] &
    Parameters<typeof wireConversationCallExecutor>[0]["logger"];
};

type RepositoriesRead = Pick<
  SessionCatalog,
  "settings_generation" | "unavailable_repositories"
>;

/** The catalog is empty until its first read, and may miss some after it. */
export const repositoriesKnownIn =
  (catalog: RepositoriesRead): MentionPassDeps["repositoriesKnown"] =>
  (id) => {
    const { settings_generation: read, unavailable_repositories: missing } =
      catalog;
    if (read === undefined) return false;
    return id === undefined ? !missing?.size : !missing?.has(id);
  };

/** The agent's active release, on the model it works and answers with. */
const mentionRelease =
  ({ agents, catalog }: Pick<Deps, "agents" | "catalog">) =>
  async (at: { workspaceId: string; agentId: string }): Promise<M1Release> => {
    const agent = await agents.get(at.workspaceId, at.agentId);
    if (!agent?.active_settings) return { outcome: "no_active_release" };
    const { active_settings: release } = agent;
    const { judgment_model: _judges, ...snapshot } =
      release.runtime_config_snapshot;
    return m1ReleaseOf(
      catalog,
      { ...release, runtime_config_snapshot: snapshot },
      agent.versions,
      installedRuntimeKinds,
    );
  };

/** What an error of starting a session says to the one who asked for it. */
function startRefusedBy(error: unknown): MentionStart {
  const reason = handoffErrorOf(error);
  switch (reason) {
    case "again":
      return { outcome: "later" };
    case "asker_gone":
    case "agent_unavailable":
      return { outcome: "not_permitted" };
    case "agent_paused":
    case "no_budget":
      return { outcome: "cannot_work" };
    default:
      return error instanceof SessionServiceError &&
        error.code === "BUDGET_EXCEEDED"
        ? { outcome: "cannot_work" }
        : { outcome: "failed" };
  }
}

/** Whether the writer may not read the session they would go on from. */
const outOfTheirSight = (error: unknown) =>
  error instanceof SessionServiceError &&
  (error.code === "NOT_FOUND" || error.code === "FORBIDDEN");

const startOf =
  ({ sessions }: Pick<Deps, "sessions">): MentionPassDeps["start"] =>
  async ({ mention, agentId, writer, message, title, asksChange, after }) => {
    const { workspaceId, repositoryId, id } = mention;
    const { userId, linkedAccountId, linkedAccountRevision } = writer;
    const caller = askerCaller(
      workspaceId,
      { userId, auth: null },
      randomUUID(),
    );
    const start = {
      idempotencyKey: `github-mention:${id}`,
      titleFrom: title,
      wokenBy: {
        method: "github_mention" as const,
        mention_id: id,
        ...(asksChange ? { asks_change: true as const } : {}),
        asked_on: {
          method: "github_link" as const,
          linked_account_id: linkedAccountId,
          linked_account_revision: linkedAccountRevision,
        },
      },
    };
    const startNew = () =>
      sessions.createSession(caller, {
        ...start,
        body: { agent_id: agentId, message, repository_id: repositoryId },
      });
    try {
      const { session_id } =
        after === null
          ? await startNew()
          : await sessions
              .carrySession(caller, after, {
                ...start,
                body: { message },
                repositoryId,
              })
              .catch((error: unknown) => {
                if (outOfTheirSight(error)) return startNew();
                throw error;
              });
      return { outcome: "started", sessionId: session_id };
    } catch (error) {
      return startRefusedBy(error);
    }
  };

/**
 * Stops as the person whose work the session is: whoever may write to the
 * repository may stop what is done there.
 */
function stopOf({
  db,
  authorization,
  interrupts,
}: Pick<Deps, "db" | "authorization" | "interrupts">): MentionPassDeps["stop"] {
  const service = createSessionStop({
    authorization,
    stops: createPostgresSessionStops(db),
    interrupts,
  });
  return async ({ mention: { id, workspaceId }, sessionId, writer, turn }) => {
    const userId =
      (await askerOfSession(db, sessionId)) ?? writer?.userId ?? null;
    if (userId === null) return "not_permitted";
    const caller = askerCaller(
      workspaceId,
      { userId, auth: null },
      randomUUID(),
    );
    const idempotencyKey = `github-mention:${id}:${sessionId}`;
    if (turn !== undefined) {
      const { sequence, waitId } = turn;
      try {
        await interrupts.interrupt(caller, sessionId, {
          idempotencyKey: `${idempotencyKey}:${sequence}`,
          body: { target_turn_id: String(sequence) },
          alone: true,
        });
        return "stopped";
      } catch (error) {
        if (!(error instanceof SessionServiceError)) throw error;
        switch (error.code) {
          case "TURN_NOT_STARTED":
            return waitId !== null &&
              (await dropWokenTurns(db, { sessionId, waitId }))
              ? "stopped"
              : "nothing_running";
          case "FORBIDDEN":
          case "NOT_FOUND":
          case "UNSUPPORTED_CAPABILITY":
            return "not_permitted";
          default:
            throw error;
        }
      }
    }
    const { outcome } = await service.stop(caller, sessionId, {
      idempotencyKey,
    });
    switch (outcome) {
      case "stopped":
        return "stopped";
      case "nothing_running":
      case "closed":
        return "nothing_running";
      default:
        return "not_permitted";
    }
  };
}

type PostDeps = Pick<
  Deps,
  "db" | "gate" | "agents" | "checkText" | "consoleOrigin"
>;

/** What both the pass and the agent's own answer post with. */
function postingWith(
  { db, gate, agents, checkText, consoleOrigin }: PostDeps,
  authorization: AuthorizationPolicy,
) {
  const store = createPostgresMentionStore(db);
  return {
    store,
    gate,
    opens: async (
      { workspaceId, authorId }: Parameters<MentionPassDeps["opens"]>[0],
      sessionId: string,
    ) => {
      const writer = await store.linkedWriter(workspaceId, authorId);
      if (writer === null) return false;
      const { userId } = writer;
      const caller = askerCaller(
        workspaceId,
        { userId, auth: null },
        randomUUID(),
      );
      const session = { kind: "session" as const, id: sessionId };
      return wouldAllow(authorization, caller, "session.read", session);
    },
    lineOf: async ({
      workspaceId,
      agentId,
      sessionId,
    }: Parameters<MentionPassDeps["lineOf"]>[0]) => {
      const agent = (await agents.get(workspaceId, agentId))?.agent;
      return agent?.character === undefined
        ? ""
        : agentLine({
            agent: { name: agent.name, character: agent.character },
            sessionUrl:
              sessionId === null
                ? null
                : sessionUrlOf(consoleOrigin, sessionId),
            // Mentions are read on github.com alone, which fetches it.
            face: true,
          });
    },
    redact: sanitizeText,
    checkText,
  };
}

/** The agent's own answer to the comment its turn is for. */
export const wireMentionAnswer =
  (deps: PostDeps & { receipts: MentionAnswerDeps["receipts"] }) =>
  (authorization: AuthorizationPolicy) =>
    createMentionAnswer({
      ...postingWith(deps, authorization),
      authorization,
      receipts: deps.receipts,
    });

/** The two passes over calls on GitHub, on this database's store. */
export function wireMentions(
  deps: Omit<Deps, "catalog" | "egressUrl"> & {
    judge: MentionPassDeps["judge"];
    repositoriesKnown: MentionPassDeps["repositoriesKnown"];
  },
) {
  const { db, gate, logger, repositoriesKnown } = deps;
  const posting = postingWith(deps, deps.authorization);
  const { store } = posting;
  const pass = createMentionPass({
    ...posting,
    repositoriesKnown,
    judge: deps.judge,
    rootOf: (sessionId) => budgetRootOfSession(db, sessionId),
    start: startOf(deps),
    stop: stopOf(deps),
    logger,
  });
  const readsWith = (found: () => void) =>
    createMentionReads({ store, gate, repositoriesKnown, found, logger });
  return { store, pass, readsWith };
}

/**
 * Has this replica look for comments on GitHub that call an agent, and work
 * on them. `wordsWritten` has a repository a webhook told of read now.
 */
export function startMentions(deps: Deps) {
  const { egressUrl, catalog } = deps;
  const executor =
    egressUrl === null
      ? null
      : wireConversationCallExecutor({ ...deps, egressUrl });
  const release = mentionRelease(deps);
  const wired = wireMentions({
    ...deps,
    repositoriesKnown: repositoriesKnownIn(catalog),
    judge: async (input) =>
      executor === null
        ? { outcome: "undecided" }
        : judgeMention({ executor, release }, input),
  });
  const { store } = wired;
  store.begins().then(
    (begins) => {
      if (begins) return;
      deps.logger.info(
        "Calls on GitHub wait until cut-turn-retry-since is run, once every control-host runs this release",
      );
    },
    // The passes report a database that does not answer.
    () => {},
  );
  const pass = wired.pass.start();
  const reads = wired.readsWith(() => pass.wake()).start();
  return {
    wordsWritten: async (
      workspaceIds: string[],
      githubRepositoryId: number,
    ) => {
      if (await store.signalled(workspaceIds, githubRepositoryId)) reads.wake();
    },
    closing: [
      { name: "github-mention-reads", close: () => reads.stop() },
      { name: "github-mentions", close: () => pass.stop() },
    ],
  };
}
