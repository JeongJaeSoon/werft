import type {
  ListRepositoryEnvironmentsResponse,
  RepositoryEnvironment,
  RepositoryEnvironmentState,
  StartEnvironmentSessionRequest,
  StartEnvironmentSessionResponse,
} from "@werft-ai/contracts/environments";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type { CatalogRepositoryStore } from "../catalog/ports/catalog-repository-store.ts";
import { type SessionService, viewerFor } from "../sessions/index.ts";
import { environmentRequest } from "./environment-request.ts";
import {
  type EnvironmentRepository,
  readEnvironmentPlan,
  secretsNamedIn,
} from "./plan.ts";
import type {
  EnvironmentScreenRow,
  EnvironmentScreenStore,
  ShownBuild,
} from "./ports/environment-screen-store.ts";
import type { EnvironmentKey } from "./ports/environment-stores.ts";
import { environmentAgainAt } from "./rules.ts";

const LOG_END_LINES = 4;

/** What the next session would start from, were it to start now. */
function startsFrom(row: EnvironmentScreenRow): ShownBuild | null {
  const { plan, ready } = row;
  return plan !== null &&
    plan.commands.length > 0 &&
    row.packages &&
    ready?.baseHash === row.baseHash &&
    secretsNamedIn(plan, row.secretNames).length === 0
    ? ready
    : null;
}

export function environmentStateOf(
  row: EnvironmentScreenRow,
): RepositoryEnvironmentState {
  const { plan, latest, askedAt, session } = row;
  if (session !== null) {
    return session.pullRequest === null ? "finding" : "proposal";
  }
  if (plan === null || plan.commands.length === 0) return "none";
  if (secretsNamedIn(plan, row.secretNames).length > 0) return "secret";
  if (
    latest?.state === "running" ||
    // Asked for, and begun once a slot is free.
    (row.packages &&
      askedAt !== null &&
      (latest === null || askedAt > latest.startedAt))
  ) {
    return "running";
  }
  if (latest?.state === "failed" || latest?.state === "outside") {
    return latest.state;
  }
  return startsFrom(row) === null ? "none" : "ready";
}

/** One never seen past its host's name goes by that. */
const unverifiedOf = ({ unverifiedFiles, hosts }: ShownBuild) => [
  ...unverifiedFiles,
  ...hosts.filter(
    (host) =>
      !unverifiedFiles.some((file) => file.split(/[:/]/, 1)[0] === host),
  ),
];

const againAt = ({ plan, baseHash, packages, ...row }: EnvironmentScreenRow) =>
  plan === null || baseHash === null || !packages
    ? null
    : environmentAgainAt({ ...row, plan, baseHash, stoppedInARow: 0 });

/**
 * The repository's page and the lists' marks. A caller comes from one agent's
 * list, whose settings they may read, or from the workspace's, which is its
 * owners'; a repository that is not in that list is not found.
 */
export function createEnvironmentScreen(deps: {
  authorization: AuthorizationPolicy;
  store: EnvironmentScreenStore;
  repositories: Pick<CatalogRepositoryStore, "agentsUsing" | "listActive">;
  /** Null where no App reads the repository. */
  open(of: EnvironmentKey): Promise<EnvironmentRepository | null>;
  startSession: SessionService["createSession"];
  minReleaseAgeDays(): Promise<number>;
}) {
  const { authorization, store, repositories } = deps;

  const placeOf = (caller: Caller, agentId: string | undefined) =>
    agentId === undefined
      ? ({ kind: "workspace", id: caller.ownerId } as const)
      : ({ kind: "agent", id: agentId } as const);

  async function reading(caller: Caller, agentId: string | undefined) {
    await requirePermitted(
      authorization,
      caller,
      agentId === undefined ? "workspace.manage" : "agent.settings_read",
      placeOf(caller, agentId),
    );
    return {
      workspaceId: caller.ownerId,
      agentId,
      minReleaseAgeDays: await deps.minReleaseAgeDays(),
      ...(await viewerFor(authorization, caller)),
    };
  }

  const managing = (caller: Caller, agentId: string | undefined) =>
    [
      authorization,
      caller,
      agentId === undefined ? "workspace.manage" : "agent.manage",
      placeOf(caller, agentId),
    ] as const;

  /** The repository in the caller's list, and whom they may ask about it. */
  async function found(
    caller: Caller,
    repositoryId: string,
    agentId: string | undefined,
  ) {
    const reader = await reading(caller, agentId);
    const [rows, catalog] = await Promise.all([
      store.list({ ...reader, repositoryId }),
      repositories.listActive(),
    ]);
    const held = catalog.find(({ id }) => id === repositoryId);
    // The workspace's list has those no agent uses too.
    if (held === undefined || (agentId !== undefined && rows.length === 0)) {
      throw NOT_FOUND();
    }
    const { userId, agentIds } = reader.viewer;
    const using =
      userId === null
        ? undefined
        : (await repositories.agentsUsing(reader.workspaceId, userId)).get(
            repositoryId,
          );
    const agents = (using?.author ?? []).filter(
      ({ id }) =>
        agentIds.includes(id) && (agentId === undefined || id === agentId),
    );
    const blocked = await store.shellBlocked(agents.map(({ id }) => id));
    return {
      key: { workspaceId: reader.workspaceId, repositoryId },
      name: `${held.owner}/${held.name}`,
      branch: held.branch,
      row: rows[0] ?? null,
      agents: agents.map(({ id, name }) => ({
        id,
        name,
        ...(blocked.includes(id) ? { shell_blocked: true as const } : {}),
      })),
    };
  }

  /** The commands a pull request proposes; null where GitHub does not say. */
  async function proposed(
    key: EnvironmentKey,
    branch: string,
  ): Promise<string[] | null> {
    try {
      const repository = await deps.open(key);
      const read =
        repository && (await readEnvironmentPlan(repository, branch, null));
      return read && [...read.plan.commands];
    } catch {
      return null;
    }
  }

  return {
    async list(
      caller: Caller,
      agentId: string | undefined,
    ): Promise<ListRepositoryEnvironmentsResponse> {
      const rows = await store.list(await reading(caller, agentId));
      return {
        items: rows.map((row) => ({
          repository_id: row.repositoryId,
          state: environmentStateOf(row),
        })),
      };
    },

    async get(
      caller: Caller,
      repositoryId: string,
      agentId: string | undefined,
    ): Promise<RepositoryEnvironment> {
      const { key, name, branch, row, agents } = await found(
        caller,
        repositoryId,
        agentId,
      );
      const canManage = await wouldAllow(...managing(caller, agentId));
      const state = row === null ? "none" : environmentStateOf(row);
      const made = row && startsFrom(row);
      // One that made room for a session says nothing of the repository.
      const latest = row?.latest?.state === "stopped" ? row.ready : row?.latest;
      // Of a session the caller does not see, only that one is at it.
      const session = row?.session?.seen === true ? row.session : null;
      const pullRequest = session?.pullRequest ?? null;
      return {
        repository_id: repositoryId,
        name,
        branch,
        state,
        commands: [...(row?.plan?.commands ?? [])],
        tools: [...(row?.plan?.tools ?? [])],
        starts_from: made && {
          made_at: (made.finishedAt ?? made.startedAt).toISOString(),
        },
        latest: latest
          ? {
              commit_sha: latest.commitSha,
              started_at: latest.startedAt.toISOString(),
              finished_at: latest.finishedAt?.toISOString() ?? null,
              stopped_at: latest.stoppedAt,
              hosts: [...latest.hosts],
              unverified_files: unverifiedOf(latest),
              blocked: latest.blocked.map(({ name, version, reason }) => ({
                name,
                version,
                reason,
              })),
              blocked_files: latest.blockedFiles.map(({ file, reason }) => ({
                name: file,
                reason,
              })),
              again_at: (row && againAt(row))?.toISOString() ?? null,
              log_end:
                canManage && latest.state === "failed"
                  ? (await store.log(latest.id))
                      .trimEnd()
                      .split("\n")
                      .slice(-LOG_END_LINES)
                      .join("\n")
                  : null,
            }
          : null,
        session: session && {
          session_id: session.sessionId,
          agent: session.agent,
          started_at: session.startedAt.toISOString(),
        },
        pull_request: pullRequest && {
          number: pullRequest.number,
          url: pullRequest.url,
          commands: await proposed(key, pullRequest.branch),
        },
        agents,
        can_prepare: row?.packages ?? false,
        can_manage: canManage,
      };
    },

    async log(
      caller: Caller,
      repositoryId: string,
      agentId: string | undefined,
    ): Promise<{ log: string }> {
      await requirePermitted(...managing(caller, agentId));
      const { row } = await found(caller, repositoryId, agentId);
      const build =
        row?.latest?.state === "stopped" ? row.ready : (row?.latest ?? null);
      if (build === null) throw NOT_FOUND();
      return { log: await store.log(build.id) };
    },

    async again(
      caller: Caller,
      repositoryId: string,
      agentId: string | undefined,
    ): Promise<void> {
      await requirePermitted(...managing(caller, agentId));
      const { key, row } = await found(caller, repositoryId, agentId);
      if (row === null) throw NOT_FOUND();
      await store.again(key);
    },

    /**
     * Starts a session of the caller's that proposes the commands, or a fix
     * of those that failed, unless one is at it or its pull request is open.
     */
    async ask(
      caller: Caller,
      idempotencyKey: string,
      repositoryId: string,
      { agent_id, locale }: StartEnvironmentSessionRequest,
      from: string | undefined,
    ): Promise<StartEnvironmentSessionResponse> {
      const read = () => found(caller, repositoryId, from);
      const already = ({ session }: EnvironmentScreenRow) => ({
        started: false,
        session_id: session?.seen === true ? session.sessionId : null,
      });
      const { key, name, row: before, agents } = await read();
      const agent = agents.find(({ id }) => id === agent_id);
      if (before === null || agent === undefined) throw NOT_FOUND();
      if (before.session !== null) return already(before);
      if (agent.shell_blocked) {
        throw new SessionServiceError(
          "AGENT_NOT_RUNNABLE",
          "This agent's settings block the shell, so it cannot run the setup commands",
          undefined,
          { reason_code: "shell_blocked", agent_id },
        );
      }
      if (!(await store.hold(key))) return already(before);
      let sessionId: string | null = null;
      try {
        // Another's start may have let go between the read and the hold.
        const row = (await read()).row ?? before;
        if (row.session !== null) return already(row);
        const { latest } = row;
        const stopped =
          environmentStateOf(row) === "failed"
            ? {
                command:
                  latest?.plan.commands[(latest.stoppedAt ?? 0) - 1] ?? null,
              }
            : null;
        const started = await deps.startSession(caller, {
          idempotencyKey,
          body: {
            agent_id,
            repository_id: repositoryId,
            ...environmentRequest(name, locale, stopped),
          },
        });
        sessionId = started.session_id;
        return { started: true, session_id: sessionId };
      } finally {
        await store.release(key, sessionId);
      }
    },
  };
}

export type EnvironmentScreen = ReturnType<typeof createEnvironmentScreen>;
