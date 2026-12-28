import type {
  AllowPackageRequest,
  ListPackageAlertsResponse,
  ListPackageBlocksQuery,
  ListPackageBlocksResponse,
  ListPackageInstallsQuery,
  ListPackageInstallsResponse,
  ListRepositoryUpdatesQuery,
  ListRepositoryUpdatesResponse,
  PackageAllowanceView,
  PackageBlockQuery,
  PackageBlockResponse,
  PackageBlockView,
  PackageInstallQuery,
  PackageInstallResponse,
  PackageInstallView,
  RepositoryUpdateResponse,
  StartRepositoryUpdateRequest,
  StartRepositoryUpdateResponse,
} from "@werft-ai/contracts/package-security";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
} from "../access-control/index.ts";
import type { CatalogRepositoryStore } from "../catalog/ports/catalog-repository-store.ts";
import { type SessionService, viewerFor } from "../sessions/index.ts";
import type {
  PackageAllowanceRow,
  PackageBlockRow,
  PackageInstallRow,
  PackageSecurityStore,
  PackageSessions,
} from "./ports/package-security-store.ts";
import {
  comparePlaces,
  decodeUpdatePlace,
  encodeUpdatePlace,
  placeOf,
  updateMessage,
  updateViewOf,
} from "./repository-updates.ts";

const DAY_MS = 86_400_000;
/** How long a malicious version an admin let in stays so. */
const MALWARE_ALLOWED_DAYS = 7;

const allowanceView = (row: PackageAllowanceRow): PackageAllowanceView => ({
  id: row.id,
  allowed_by_user_id: row.allowedByUserId,
  allowed_at: row.allowedAt.toISOString(),
  until: row.until.toISOString(),
});

const versionView = (row: {
  registry: string;
  name: string;
  version: string;
}) => ({
  registry: row.registry,
  name: row.name,
  version: row.version,
});

const blockView = (row: PackageBlockRow): PackageBlockView => ({
  ...versionView(row),
  reason: row.reason,
  advisory_id: row.advisoryId,
  available_at: row.availableAt?.toISOString() ?? null,
  blocked_at: row.blockedAt.toISOString(),
  allowance: row.allowance && allowanceView(row.allowance),
});

const installView = (row: PackageInstallRow): PackageInstallView => ({
  ...versionView(row),
  installed_at: row.installedAt.toISOString(),
  session_count: row.sessionCount,
});

const sessionsView = (row: PackageSessions) => ({
  sessions: row.sessions.map(({ sessionId, title, agentId, at }) => ({
    session_id: sessionId,
    title,
    agent_id: agentId,
    at: at.toISOString(),
  })),
  session_count: row.sessionCount,
  hidden_session_count: row.hiddenSessionCount,
});

/**
 * What an admin sees of the packages sessions took and were refused, and what
 * they let in. Every read that names a session goes by who is asking.
 */
export function createPackageSecurityService(deps: {
  authorization: AuthorizationPolicy;
  store: PackageSecurityStore;
  agentsUsing: CatalogRepositoryStore["agentsUsing"];
  startSession: SessionService["createSession"];
  newId?: () => string;
  now?: () => number;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const now = deps.now ?? Date.now;

  /** The admin asking, by what they may see. */
  async function reading(caller: Caller) {
    await requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    return {
      workspaceId: caller.ownerId,
      ...(await viewerFor(authorization, caller)),
    };
  }

  /** The signed-in admin changing something, and the receipt it leaves. */
  async function changing(caller: Caller) {
    const reader = await reading(caller);
    const userId = caller.actor?.userId;
    // No API key has these routes.
    if (!userId) throw NOT_FOUND();
    return { ...reader, userId, principal: caller, receiptId: newId() };
  }

  /** The repository as the caller sees it, and who can be asked to update it. */
  async function repositoryOf(
    reader: Awaited<ReturnType<typeof reading>>,
    repositoryId: string,
  ) {
    const [row] = await store.updates({ ...reader, repositoryId });
    if (row === undefined) throw NOT_FOUND();
    const { userId, agentIds } = reader.viewer;
    const using =
      userId === null
        ? undefined
        : (await deps.agentsUsing(reader.workspaceId, userId)).get(
            repositoryId,
          );
    return {
      row,
      agents: (using?.author ?? [])
        .filter(({ id }) => agentIds.includes(id))
        .map(({ id, name }) => ({ id, name })),
    };
  }

  return {
    async updates(
      caller: Caller,
      { cursor, limit, filter }: ListRepositoryUpdatesQuery,
    ): Promise<ListRepositoryUpdatesResponse> {
      const after =
        cursor === undefined ? null : decodeUpdatePlace(cursor, filter);
      const views = (await store.updates(await reading(caller))).map(
        updateViewOf,
      );
      const rest = views
        .filter(
          ({ state }) =>
            filter === undefined || (state === "none") === (filter === "none"),
        )
        .map((view) => ({ view, place: placeOf(view) }))
        .filter(
          ({ place }) => after === null || comparePlaces(place, after) > 0,
        )
        .sort((a, b) => comparePlaces(a.place, b.place));
      const page = rest.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map(({ view }) => view),
        next_cursor:
          last !== undefined && rest.length > limit
            ? encodeUpdatePlace(last.place, filter)
            : null,
        repositories_with_updates: views.filter(({ state }) => state !== "none")
          .length,
      };
    },

    async update(
      caller: Caller,
      repositoryId: string,
    ): Promise<RepositoryUpdateResponse> {
      const { row, agents } = await repositoryOf(
        await reading(caller),
        repositoryId,
      );
      return {
        ...updateViewOf(row),
        agents: agents.sort(
          (a, b) =>
            Number(b.id === row.lastAgentId) - Number(a.id === row.lastAgentId),
        ),
      };
    },

    /**
     * Starts a session of the caller's that updates the repository's packages,
     * unless one the caller sees is at it already: then that one is answered.
     */
    async startUpdate(
      caller: Caller,
      idempotencyKey: string,
      { repository_id, agent_id, locale }: StartRepositoryUpdateRequest,
    ): Promise<StartRepositoryUpdateResponse> {
      const { viewer, workspaceId } = await changing(caller);
      const { row, agents } = await repositoryOf(
        { viewer, workspaceId },
        repository_id,
      );
      const { session, pull_request, state } = updateViewOf(row);
      if (session !== null && state !== "failed") {
        return { started: false, session_id: session.session_id, pull_request };
      }
      if (state === "none" || !agents.some(({ id }) => id === agent_id)) {
        throw NOT_FOUND();
      }
      const { session_id } = await deps.startSession(caller, {
        idempotencyKey,
        body: {
          agent_id,
          repository_id,
          message: updateMessage(row.name, row.packages, locale),
        },
      });
      await store.startedUpdate(session_id, repository_id);
      return { started: true, session_id, pull_request: null };
    },

    async alerts(caller: Caller): Promise<ListPackageAlertsResponse> {
      const rows = await store.alerts(await reading(caller));
      return {
        items: rows.map((row) => ({
          id: row.id,
          ...versionView(row),
          advisory_id: row.advisoryId,
          installed_at: row.installedAt.toISOString(),
          found_at: row.foundAt.toISOString(),
          ...sessionsView(row),
        })),
      };
    },

    async resolveAlert(caller: Caller, alertId: string): Promise<void> {
      const { viewer: _, ...change } = await changing(caller);
      if (!(await store.resolveAlert({ ...change, alertId }))) {
        throw NOT_FOUND();
      }
    },

    async blocks(
      caller: Caller,
      query: ListPackageBlocksQuery,
    ): Promise<ListPackageBlocksResponse> {
      const page = await store.blocks({ ...(await reading(caller)), ...query });
      return {
        items: page.items.map(blockView),
        next_cursor: page.nextCursor,
      };
    },

    async block(
      caller: Caller,
      query: PackageBlockQuery,
    ): Promise<PackageBlockResponse> {
      const row = await store.block({ ...(await reading(caller)), ...query });
      if (row === null) throw NOT_FOUND();
      return { ...blockView(row), ...sessionsView(row) };
    },

    async installs(
      caller: Caller,
      { q, ...page }: ListPackageInstallsQuery,
    ): Promise<ListPackageInstallsResponse> {
      const found = await store.installs({
        ...(await reading(caller)),
        ...page,
        name: q,
      });
      return {
        items: found.items.map(installView),
        next_cursor: found.nextCursor,
      };
    },

    async install(
      caller: Caller,
      query: PackageInstallQuery,
    ): Promise<PackageInstallResponse> {
      const row = await store.install({ ...(await reading(caller)), ...query });
      if (row === null) throw NOT_FOUND();
      return { ...installView(row), ...sessionsView(row) };
    },

    /**
     * Lets in a version the caller sees refused: a malicious one for a week,
     * one that is too new until it would be taken anyway.
     */
    async allow(
      caller: Caller,
      { reason, ...version }: AllowPackageRequest,
    ): Promise<PackageAllowanceView> {
      const { viewer, ...change } = await changing(caller);
      const block = await store.block({
        workspaceId: change.workspaceId,
        viewer,
        ...version,
        reason,
      });
      if (block === null) throw NOT_FOUND();
      const until =
        block.availableAt ?? new Date(now() + MALWARE_ALLOWED_DAYS * DAY_MS);
      return allowanceView(
        await store.allow({ ...change, version, reason, until }),
      );
    },

    async endAllowance(caller: Caller, allowanceId: string): Promise<void> {
      const { viewer: _, ...change } = await changing(caller);
      if (!(await store.endAllowance({ ...change, allowanceId }))) {
        throw NOT_FOUND();
      }
    },
  };
}

export type PackageSecurityService = ReturnType<
  typeof createPackageSecurityService
>;
