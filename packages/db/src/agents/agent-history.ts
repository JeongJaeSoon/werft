import {
  type AgentRelease,
  type AgentVersion,
  agentIdSchema,
  agentReleaseIdSchema,
  agentReleaseSchema,
  type ListAgentVersionsResponse,
  PAGE_LIMIT_DEFAULT,
  type PaginationQuery,
  storedAgentCardSchema,
  type UnreadableRelease,
} from "@werft-ai/contracts";
import type { AgentHistoryStore } from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { namedPeople } from "../access-control/index.ts";
import {
  decodeCreatedAtCursor,
  decodeEventCursor,
  encodeCreatedAtCursor,
  encodeEventCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  agentActivationEvents,
  agentReleases,
  agents,
  agentVersions,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { earlierInSecond, releaseLabel } from "./release-labels.ts";

type VersionRow = typeof agentVersions.$inferSelect;

export function versionOf(row: VersionRow): AgentVersion {
  return {
    id: row.id,
    agent_id: row.agentId,
    version_no: row.versionNo,
    card: storedAgentCardSchema.parse(row.card),
    content_sha256: row.contentSha256,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
  };
}

type ActivationSpan = Pick<AgentRelease, "activated_at" | "deactivated_at">;

// Each activation ends the one before it; a release's latest one counts.
async function activationSpans(
  db: Database,
  releases: readonly (typeof agentReleases.$inferSelect)[],
): Promise<Map<string, ActivationSpan>> {
  if (releases.length === 0) return new Map();
  const spans = db
    .select({
      releaseId: agentActivationEvents.releaseId,
      revision: agentActivationEvents.activationRevision,
      at: agentActivationEvents.createdAt,
      until:
        sql<Date | null>`lead(${agentActivationEvents.createdAt}) OVER (PARTITION BY ${agentActivationEvents.agentId} ORDER BY ${agentActivationEvents.activationRevision})`
          .mapWith(agentActivationEvents.createdAt)
          .as("until"),
    })
    .from(agentActivationEvents)
    .where(
      and(
        inArray(agentActivationEvents.agentId, [
          ...new Set(releases.map((release) => release.agentId)),
        ]),
        eq(agentActivationEvents.kind, "activated"),
      ),
    )
    .as("spans");
  const rows = await db
    .select({ releaseId: spans.releaseId, at: spans.at, until: spans.until })
    .from(spans)
    .where(
      inArray(
        spans.releaseId,
        releases.map((release) => release.id),
      ),
    )
    .orderBy(asc(spans.revision));
  return new Map(
    rows.map(({ releaseId, at, until }) => [
      releaseId,
      {
        activated_at: at.toISOString(),
        deactivated_at: until?.toISOString() ?? null,
      },
    ]),
  );
}

export type ReadRelease =
  | AgentRelease
  | { unreadable: UnreadableRelease; agent_id: string };

export const readable = (read: ReadRelease): read is AgentRelease =>
  !("unreadable" in read);

const idOf = (read: ReadRelease) =>
  readable(read) ? read.id : read.unreadable.id;

/** Oldest first; with `newest`, that many of the newest, newest first. */
export async function readReleases(
  db: Database,
  where: SQL | undefined,
  newest?: number,
): Promise<ReadRelease[]> {
  const query = db
    .select({
      release: agentReleases,
      earlier: earlierInSecond(agentReleases),
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(where);
  const rows = await (newest === undefined
    ? query.orderBy(asc(agentReleases.createdAt), asc(agentReleases.id))
    : query
        .orderBy(desc(agentReleases.createdAt), desc(agentReleases.id))
        .limit(newest));
  const spans = await activationSpans(
    db,
    rows.map(({ release }) => release),
  );
  return rows.map(({ release, earlier }) =>
    releaseOf(release, earlier, spans.get(release.id)),
  );
}

/**
 * A row as this build reads it. A row a newer build wrote (a pin key or switch
 * value this build does not know) is `unreadable`: named by id and the
 * column at fault, never with its values, so one such row cannot fail every
 * read of the agent. Rows are insert-only, so it cannot be fixed in place.
 */
function releaseOf(
  row: typeof agentReleases.$inferSelect,
  earlier: number,
  span: ActivationSpan | undefined,
): ReadRelease {
  const read = agentReleaseSchema.safeParse({
    id: row.id,
    agent_id: row.agentId,
    version_id: row.versionId,
    card_sha256: row.cardSha256,
    connection_id: row.connectionId,
    repository_id: row.repositoryId,
    runtime_config_snapshot: row.runtimeConfigSnapshot,
    effective_tools: row.effectiveTools,
    policy_pins: row.policyPins,
    instructions_snapshot: row.instructionsSnapshot,
    instructions_length: row.instructionsLength,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    approved_by: row.approvedBy,
    approved_at: row.approvedAt?.toISOString() ?? null,
    label: releaseLabel(row.createdAt, earlier),
    activated_at: span?.activated_at ?? null,
    deactivated_at: span?.deactivated_at ?? null,
  });
  if (read.success) return read.data;
  return {
    unreadable: {
      // The primary key every build writes; one that fails is not a row to name.
      id: agentReleaseIdSchema.parse(row.id),
      reason_code: read.error.issues.every(
        (issue) => issue.path[0] === "policy_pins",
      )
        ? "policy_pins_unreadable"
        : "row_unreadable",
    },
    // Kept off every response: a caller checks whose row it is first.
    agent_id: agentIdSchema.parse(row.agentId),
  };
}

const FIRST_PAGE: PaginationQuery = { limit: PAGE_LIMIT_DEFAULT };

/** The agent's card versions, newest first. */
async function versionPage(
  db: Database,
  agentId: string,
  { cursor, limit }: PaginationQuery,
): Promise<ListAgentVersionsResponse> {
  const rows = await db
    .select()
    .from(agentVersions)
    .where(
      and(
        eq(agentVersions.agentId, agentId),
        cursor === undefined
          ? undefined
          : lt(agentVersions.versionNo, decodeEventCursor(cursor)),
      ),
    )
    .orderBy(desc(agentVersions.versionNo))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(versionOf),
    next_cursor:
      rows.length > limit && last ? encodeEventCursor(last.versionNo) : null,
  };
}

/** The settings saved for the agent, newest first. */
async function releasePage(
  db: Database,
  agentId: string,
  { cursor, limit }: PaginationQuery,
): Promise<{ read: ReadRelease[]; next_cursor: string | null }> {
  const before =
    cursor === undefined
      ? null
      : decodeCreatedAtCursor(cursor, agentReleaseIdSchema);
  const rows = await readReleases(
    db,
    and(
      eq(agentReleases.agentId, agentId),
      before === null
        ? undefined
        : sql`(${agentReleases.createdAt}, ${agentReleases.id}) < (${before.created_at}::timestamptz, ${before.id})`,
    ),
    limit + 1,
  ).catch(rethrowCursorCastError);
  const read = rows.slice(0, limit);
  const last = read.at(-1);
  if (rows.length <= limit || last === undefined) {
    return { read, next_cursor: null };
  }
  const id = idOf(last);
  const [at] = await db
    .select({ created_at: sql<string>`${agentReleases.createdAt}::text` })
    .from(agentReleases)
    .where(eq(agentReleases.id, id));
  return {
    read,
    next_cursor: at ? encodeCreatedAtCursor({ ...at, id }) : null,
  };
}

const settingsOf = (read: readonly ReadRelease[]) => ({
  settings: read.filter(readable),
  unreadable: read.flatMap((release) =>
    "unreadable" in release ? [release.unreadable] : [],
  ),
});

/**
 * The newest page of an agent's versions and settings, oldest first, each
 * with the rows in use that are older: what the active settings and the draft
 * are on, and the version of the card a save just sent (`cardSha256`).
 */
export async function newestHistory(
  db: Database,
  agent: typeof agents.$inferSelect,
  cardSha256: string | undefined,
) {
  const [versions, releases] = [
    await versionPage(db, agent.id, FIRST_PAGE),
    await releasePage(db, agent.id, FIRST_PAGE),
  ];
  const activeId = agent.activeReleaseId;
  if (
    activeId !== null &&
    releases.next_cursor !== null &&
    !releases.read.some((release) => idOf(release) === activeId)
  ) {
    releases.read.push(
      ...(await readReleases(
        db,
        and(
          eq(agentReleases.agentId, agent.id),
          eq(agentReleases.id, activeId),
        ),
      )),
    );
  }
  const { settings, unreadable } = settingsOf(releases.read.reverse());
  const active = settings.find((release) => release.id === activeId) ?? null;
  const used = [active?.version_id, agent.draftVersionId].flatMap((id) =>
    id != null && !versions.items.some((version) => version.id === id)
      ? [id]
      : [],
  );
  const sent = versions.items.some(
    (version) => version.content_sha256 === cardSha256,
  )
    ? undefined
    : cardSha256;
  if (
    versions.next_cursor !== null &&
    (used.length > 0 || sent !== undefined)
  ) {
    const older = await db
      .select()
      .from(agentVersions)
      .where(
        and(
          eq(agentVersions.agentId, agent.id),
          or(
            inArray(agentVersions.id, used),
            sent === undefined
              ? undefined
              : eq(agentVersions.contentSha256, sent),
          ),
        ),
      )
      .orderBy(desc(agentVersions.versionNo));
    versions.items.push(...older.map(versionOf));
  }
  return {
    versions: versions.items.reverse(),
    versions_next_cursor: versions.next_cursor,
    settings_history: settings,
    settings_history_next_cursor: releases.next_cursor,
    active_settings: active,
    unreadable_settings: unreadable,
  };
}

export function createPostgresAgentHistory(db: Database): AgentHistoryStore {
  const ofAgent = async (workspaceId: string, agentId: string) => {
    const [row] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.id, agentId),
          eq(agents.workspaceId, workspaceId),
          notDeleted(agents),
        ),
      );
    return row?.id ?? null;
  };
  return {
    async versions(workspaceId, agentId, page) {
      const id = await ofAgent(workspaceId, agentId);
      return id === null ? null : versionPage(db, id, page);
    },

    async settingsHistory(workspaceId, agentId, page) {
      const id = await ofAgent(workspaceId, agentId);
      if (id === null) return null;
      const { read, next_cursor } = await releasePage(db, id, page);
      const { settings, unreadable } = settingsOf(read);
      const versions = await db
        .select()
        .from(agentVersions)
        .where(
          inArray(
            agentVersions.id,
            settings.map((release) => release.version_id),
          ),
        )
        .orderBy(desc(agentVersions.versionNo));
      return {
        items: settings,
        versions: versions.map(versionOf),
        unreadable_settings: unreadable,
        people: await namedPeople(
          db,
          workspaceId,
          settings.map((release) => release.created_by),
        ),
        next_cursor,
      };
    },
  };
}
