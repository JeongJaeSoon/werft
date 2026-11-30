import { type SQL, sql } from "drizzle-orm";
import {
  agentsTouchedByCodex,
  CODEX_CONNECTION_KIND,
  codexSpec,
  deleteCodexReleases,
  lockAgentForCodexPurge,
} from "../agents/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { deleteOwnersSecretsInTx } from "../secrets/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockSettingsGeneration } from "./installation-settings.ts";

/**
 * The transaction-local setting under which the release and activation
 * event triggers let a Codex row be deleted (migration 0413). Only this pass
 * sets it, and only inside its own transactions.
 */
export const CODEX_PURGE_SETTING = "werft.codex_purge";

const CODEX_ENGINE = "codex";

type Via = {
  readonly columns: readonly string[];
  readonly parent: string;
  readonly parentColumns: readonly string[];
};

export type CodexPurgeStep = {
  readonly table: string;
  /** The foreign keys, NO ACTION, through which a row of `table` hangs off a purged row. */
  readonly via: readonly Via[];
};

const by = (
  columns: string | readonly string[],
  parent: string,
  parentColumns: string | readonly string[] = "id",
): Via => ({
  columns: typeof columns === "string" ? [columns] : columns,
  parent,
  parentColumns:
    typeof parentColumns === "string" ? [parentColumns] : parentColumns,
});
const SESSION = by("session_id", "sessions");
const SESSION_OWNED = by(
  ["session_id", "owner_id", "workspace_id"],
  "sessions",
  ["id", "owner_id", "workspace_id"],
);
const TURN = (column = "turn_id") => by(column, "turns");
const ATTEMPT = (column = "attempt_id") => by(column, "attempts");
const RELEASE = by(["agent_id", "release_id"], "agent_releases", [
  "agent_id",
  "id",
]);
const CHECKPOINT = by(["session_id", "revision"], "checkpoints", [
  "session_id",
  "revision",
]);

/** The two kinds of row the pass starts from; every step hangs off them. */
export const CODEX_PURGE_ROOTS = ["sessions", "agent_releases"] as const;

/**
 * Every table whose rows go with a Codex session or release, children before
 * their parents. A new foreign key into any of them fails
 * codex-purge-steps.test.ts until it is placed here or in
 * CODEX_PURGE_CASCADED.
 */
export const CODEX_PURGE_STEPS: readonly CodexPurgeStep[] = [
  {
    table: "achievement_judgment_usage",
    via: [by("judgment_id", "achievement_judgments")],
  },
  {
    table: "session_achievements",
    via: [by("judgment_id", "achievement_judgments"), SESSION_OWNED],
  },
  { table: "achievement_judgments", via: [SESSION_OWNED] },
  {
    table: "slack_outbox",
    via: [
      SESSION,
      by("session_link_id", "session_links"),
      by("input_id", "conversation_inputs"),
      by("held_for_input_id", "conversation_inputs"),
    ],
  },
  {
    table: "conversation_engagements",
    via: [SESSION, by("conversation_turn_id", "conversation_turns")],
  },
  {
    table: "conversation_inputs",
    via: [TURN(), by("conversation_turn_id", "conversation_turns")],
  },
  { table: "conversation_judgments", via: [RELEASE] },
  { table: "conversation_calls", via: [RELEASE] },
  { table: "conversation_turns", via: [RELEASE] },
  { table: "judgment_batches", via: [RELEASE] },
  { table: "permission_grants", via: [ATTEMPT(), TURN()] },
  {
    table: "pending_requests",
    via: [
      by("checkpoint_ref", "approval_checkpoints", "manifest_ref"),
      SESSION,
      TURN(),
    ],
  },
  { table: "approval_checkpoint_voids", via: [ATTEMPT(), SESSION] },
  { table: "approval_checkpoints", via: [ATTEMPT(), SESSION, TURN()] },
  { table: "egress_denials", via: [ATTEMPT(), SESSION, TURN()] },
  { table: "events", via: [SESSION, TURN()] },
  { table: "queue_messages", via: [SESSION, TURN()] },
  { table: "control_intents", via: [SESSION, TURN("target_turn_id")] },
  {
    table: "pull_requests",
    via: [by("push_request_id", "push_requests"), SESSION],
  },
  {
    table: "push_intents",
    via: [by("push_request_id", "push_requests"), SESSION],
  },
  { table: "push_requests", via: [SESSION] },
  // Their delete triggers (0201) recount provider_usage_totals and
  // checkpoint_output_totals, which go down by these sessions' share.
  { table: "provider_usage", via: [ATTEMPT(), SESSION] },
  { table: "checkpoint_outputs", via: [CHECKPOINT] },
  { table: "checkpoint_restore_check", via: [CHECKPOINT] },
  { table: "checkpoints", via: [SESSION, TURN()] },
  { table: "session_title_requests", via: [ATTEMPT(), SESSION] },
  { table: "worker_credentials", via: [ATTEMPT()] },
  // With its launch row gone, the scheduler terminates a still-running
  // worker as an orphan (terminateOrphans).
  {
    table: "worker_launches",
    via: [ATTEMPT("claimed_attempt_id"), SESSION],
  },
  { table: "executions", via: [SESSION] },
  { table: "attempts", via: [SESSION] },
  { table: "turns", via: [SESSION] },
  { table: "session_links", via: [RELEASE, SESSION] },
  { table: "github_workflow_dispatches", via: [SESSION] },
  { table: "retired_catalog_mcp_notices", via: [SESSION] },
  { table: "session_event_archives", via: [SESSION] },
  { table: "session_outcomes", via: [SESSION] },
  { table: "session_repository_attachments", via: [SESSION] },
  { table: "session_repository_pins", via: [SESSION] },
  { table: "session_shares", via: [SESSION_OWNED] },
  { table: "unassigned_sessions", via: [SESSION] },
  { table: "sessions", via: [by("agent_release_id", "agent_releases")] },
  {
    table: "agent_activation_events",
    via: [
      by("release_id", "agent_releases"),
      by("previous_release_id", "agent_releases"),
    ],
  },
  { table: "agent_releases", via: [] },
];

/**
 * Tables whose rows the database removes with a step's (ON DELETE CASCADE,
 * directly or through one another), so no step names them.
 */
export const CODEX_PURGE_CASCADED: readonly string[] = [
  "checkpoint_bundle_verdicts",
  "conversation_turn_permits",
  "conversation_turn_queue",
  "memory_candidate_releases",
  "memory_candidates",
  "memory_derivations",
  "memory_documents",
  "memory_promotions",
  "memory_revisions",
  "memory_tombstones",
  "push_follow_ups",
  "session_commit_attributions",
  "session_share_targets",
  "session_stops",
  "slack_thread_status",
  "task_thread_mirrors",
  "turn_continuations",
];

export type CodexPurged = {
  agents: number;
  releases: number;
  sessions: number;
  activationEvents: number;
  connections: number;
  credentials: number;
  /** Every other row deleted with the sessions and releases. */
  childRows: number;
  /** Agents (or the releaseless group) whose transaction failed; the next run tries again. */
  failed: number;
};

const ident = (name: string) => sql.identifier(name);
const columnList = (columns: readonly string[]) =>
  sql.join(columns.map(ident), sql`, `);
const textList = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
const inList = (column: SQL, ids: readonly string[]) =>
  ids.length === 0 ? sql`false` : sql`${column} IN (${textList(ids)})`;
const idIn = (ids: readonly string[]) => inList(sql`"id"`, ids);

/** A session that ran, or would run, the Codex engine, its release aside. */
function codexSession(alias: string, connectionIds: readonly string[]): SQL {
  const column = (name: string) => sql`${sql.raw(alias)}.${ident(name)}`;
  return sql`(${codexSpec(column("runtime_spec"))}
    OR ${inList(sql`${column("runtime_spec")}->'connection'->>'id'`, connectionIds)}
    OR ${column("runtime_engine")} = ${CODEX_ENGINE})`;
}

const stepOf = new Map(CODEX_PURGE_STEPS.map((step) => [step.table, step]));

type Purged = { sessions: readonly string[]; releases: readonly string[] };

function rootIds(table: string, purged: Purged): readonly string[] | undefined {
  if (table === "sessions") return purged.sessions;
  if (table === "agent_releases") return purged.releases;
  return undefined;
}

/** Which rows of `table` hang off the purged ones. */
function hanging(table: string, purged: Purged): SQL {
  const root = rootIds(table, purged);
  if (root !== undefined) return idIn(root);
  const step = stepOf.get(table);
  if (step === undefined) throw new Error(`${table} is not a purge step`);
  return sql.join(
    step.via.map((via) => sql`(${through(via, purged)})`),
    sql` OR `,
  );
}

function through(via: Via, purged: Purged): SQL {
  const root = rootIds(via.parent, purged);
  if (root !== undefined) {
    // A purged root's id is its key: the column naming it settles the match.
    const column = via.columns[via.parentColumns.indexOf("id")];
    if (column === undefined) throw new Error(`${via.parent} via has no id`);
    return inList(sql`${ident(column)}`, root);
  }
  return sql`(${columnList(via.columns)}) IN (SELECT ${columnList(via.parentColumns)} FROM ${ident(via.parent)} WHERE ${hanging(via.parent, purged)})`;
}

async function deleted(tx: Database, statement: SQL): Promise<number> {
  return rowsOf(await tx.execute(sql`${statement} RETURNING 1`)).length;
}

async function idsOf(tx: Database, query: SQL): Promise<string[]> {
  return rowsOf<{ id: string }>(await tx.execute(query)).map(({ id }) => id);
}

type Totals = Omit<CodexPurged, "connections" | "credentials" | "failed">;
const noTotals = (): Totals => ({
  agents: 0,
  releases: 0,
  sessions: 0,
  activationEvents: 0,
  childRows: 0,
});
function add(totals: Totals, more: Totals): void {
  for (const key of Object.keys(totals) as (keyof Totals)[]) {
    totals[key] += more[key];
  }
}

/**
 * Deletes the purged sessions and releases with every row hanging off them,
 * one statement per foreign key so each can use its own index.
 * `deleteReleases` deletes the releases once nothing else names them.
 */
async function deleteSteps(
  tx: Database,
  purged: Purged,
  deleteReleases: () => Promise<number>,
): Promise<Totals> {
  const totals = noTotals();
  for (const step of CODEX_PURGE_STEPS) {
    if (step.table === "agent_releases") {
      totals.releases += await deleteReleases();
      continue;
    }
    let count = 0;
    if (step.table === "sessions") {
      count += await deleted(
        tx,
        sql`DELETE FROM "sessions" WHERE ${idIn(purged.sessions)}`,
      );
    }
    for (const via of step.via) {
      count += await deleted(
        tx,
        sql`DELETE FROM ${ident(step.table)} WHERE ${through(via, purged)}`,
      );
    }
    if (step.table === "sessions") totals.sessions += count;
    else if (step.table === "agent_activation_events") {
      totals.activationEvents += count;
    } else totals.childRows += count;
  }
  return totals;
}

// The launch before the session, as lockSessionForControl takes them.
async function lockSessions(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  await tx.execute(sql`SELECT "execution_id" FROM "worker_launches"
    WHERE ${inList(sql`"session_id"`, sessionIds)}
    ORDER BY "execution_id" FOR UPDATE`);
  await tx.execute(sql`SELECT "id" FROM "sessions"
    WHERE ${idIn(sessionIds)} ORDER BY "id" FOR UPDATE`);
}

function purgeAgent(
  db: Database,
  agentId: string,
  connectionIds: readonly string[],
): Promise<Totals> {
  return transactionWithBindingRetry(db, async (tx) => {
    const agent = await lockAgentForCodexPurge(tx, agentId);
    if (agent === null) return noTotals();
    await tx.execute(
      sql`SELECT set_config(${CODEX_PURGE_SETTING}, 'on', true)`,
    );
    const sessions = await idsOf(
      tx,
      sql`SELECT s."id" FROM "sessions" s
        WHERE ${inList(sql`s."agent_release_id"`, agent.releases)}
          AND (${inList(sql`s."agent_release_id"`, agent.codexReleases)}
            OR ${codexSession("s", connectionIds)})`,
    );
    await lockSessions(tx, sessions);
    const totals = await deleteSteps(
      tx,
      { sessions, releases: agent.codexReleases },
      () =>
        deleteCodexReleases(tx, agentId, {
          releaseIds: agent.codexReleases,
          connectionIds,
        }),
    );
    totals.agents = 1;
    return totals;
  });
}

// A session row with no release: no agent to lock, the session's alone.
function purgeReleaseless(
  db: Database,
  connectionIds: readonly string[],
): Promise<Totals> {
  return transactionWithBindingRetry(db, async (tx) => {
    const sessions = await idsOf(
      tx,
      sql`SELECT s."id" FROM "sessions" s
        WHERE s."agent_release_id" IS NULL AND ${codexSession("s", connectionIds)}`,
    );
    if (sessions.length === 0) return noTotals();
    await lockSessions(tx, sessions);
    return deleteSteps(tx, { sessions, releases: [] }, async () => 0);
  });
}

const codexConnections = (db: Database, lock: boolean) =>
  idsOf(
    db,
    sql`SELECT "id" FROM "provider_connections"
      WHERE "definition"->>'kind' = ${CODEX_CONNECTION_KIND}
      ORDER BY "id" ${lock ? sql`FOR UPDATE` : sql``}`,
  );

function purgeConnections(
  db: Database,
): Promise<{ connections: number; credentials: number }> {
  return db.transaction(async (tx) => {
    // Every settings write takes the generation row first.
    await lockSettingsGeneration(tx);
    const ids = await codexConnections(tx, true);
    if (ids.length === 0) return { connections: 0, credentials: 0 };
    const credentials = await deleteOwnersSecretsInTx(
      tx,
      ids.map((id) => ({ kind: "connection" as const, id })),
      "settings_credential",
    );
    const connections = await deleted(
      tx,
      sql`DELETE FROM "provider_connections" WHERE ${idIn(ids)}`,
    );
    return { connections, credentials };
  });
}

/**
 * Deletes every stored Codex release, session and connection, with what
 * hangs off them, and leaves every other row as it is: no history is kept.
 * Each agent goes in one transaction under its row lock; the connections
 * go last, once no draft names one. Safe to run again: an image from before
 * may still write a Codex row during a rolling upgrade, and the next run
 * finds it. Audit rows, receipts and counters stay.
 */
export async function purgeStoredCodex(db: Database): Promise<CodexPurged> {
  const totals = noTotals();
  let failed = 0;
  const connectionIds = await codexConnections(db, false);
  const sessionReleases = await idsOf(
    db,
    sql`SELECT DISTINCT s."agent_release_id" AS "id" FROM "sessions" s
      WHERE s."agent_release_id" IS NOT NULL AND ${codexSession("s", connectionIds)}`,
  );
  const agentIds = await agentsTouchedByCodex(db, {
    releaseIds: sessionReleases,
    connectionIds,
  });
  for (const agentId of agentIds) {
    try {
      add(totals, await purgeAgent(db, agentId, connectionIds));
    } catch {
      failed += 1;
    }
  }
  try {
    add(totals, await purgeReleaseless(db, connectionIds));
  } catch {
    failed += 1;
  }
  const { connections, credentials } = await purgeConnections(db);
  return { ...totals, connections, credentials, failed };
}
