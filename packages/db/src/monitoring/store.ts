import { randomUUID } from "node:crypto";
import {
  MONITORING_SIGNAL_VALUES,
  type MonitoringFailureReason,
  type MonitoringSignal,
  type MonitoringSource,
  type MonitoringTarget,
  parseRequestId,
} from "@werft-ai/contracts";
import { type SecretBox, SessionServiceError } from "@werft-ai/platform";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { lockManager } from "../access-control/index.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  monitoringConnections,
  monitoringMetricTurns,
  monitoringSignalStates,
  providerConnections,
} from "../schema.ts";
import {
  deleteSecretInTx,
  openSecretStamped,
  transactionWithKeys,
  writeSecretInTx,
} from "../secrets/index.ts";
import {
  insertRequestReceipt,
  insertSystemReceipt,
  secretOwnerWorkspace,
} from "../sessions/index.ts";

/**
 * What the data is sent with: the one value a destination asks for, or the
 * whole headers of an address that names its own.
 */
export type MonitoringCredential =
  | { value: string }
  | { headers: Record<string, string> };

export type MonitoringSignalRecord = {
  signal: MonitoringSignal;
  lastSentAt: Date | null;
  failure: {
    reason: MonitoringFailureReason;
    status: number | null;
    at: Date;
  } | null;
};

export type MonitoringRecord = {
  target: MonitoringTarget;
  /** In the order the console lists them. */
  signals: MonitoringSignalRecord[];
  /** Whether the words of conversations and code go too: an engine's alone. */
  includeContent: boolean;
  /** The traces address as the environment spelled it, of one carried over. */
  environmentUrl: string | null;
  hasCredential: boolean;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};

/** With what it is sent with: for the sender alone, never for an answer. */
export type OpenMonitoringRecord = MonitoringRecord & {
  /** `unreadable`: sealed under another master key, or the server has none. */
  credential: MonitoringCredential | "unreadable" | null;
};

export type MonitoringAudit = {
  userId: string;
  workspaceId: string;
  receiptId: string;
  requestId: string;
};

export type MonitoringStore = {
  read(): Promise<MonitoringRecord | null>;
  open(): Promise<OpenMonitoringRecord | null>;
  /**
   * Stores what a test just sent through. `changed` when the connection is
   * no longer the one the test began from (`ifRevision`, null for none): a
   * kept credential may then be another one than was tested.
   */
  save(change: {
    target: MonitoringTarget;
    signals: readonly MonitoringSignal[];
    includeContent: boolean;
    credential: MonitoringCredential | "keep" | null;
    ifRevision: number | null;
    audit: MonitoringAudit;
  }): Promise<"saved" | "changed">;
  /** Stops the sending and drops the stored credential; false with none. */
  disconnect(audit: MonitoringAudit): Promise<boolean>;
  /**
   * Makes the environment's collector the connection, once: `had_one` when
   * there was ever a connection, `no_workspace` while there is none yet to
   * keep a credential under.
   */
  carry(environment: {
    target: MonitoringTarget;
    url: string;
    headers: Record<string, string> | null;
  }): Promise<"carried" | "had_one" | "no_workspace">;
  /** Dropped when the connection is no longer the one it was sent through. */
  recordOutcome(outcome: {
    revision: number;
    signal: MonitoringSignal;
    failure: { reason: MonitoringFailureReason; status: number | null } | null;
  }): Promise<void>;
  /**
   * This process's turn to send the metrics, or null while it is not time or
   * another took it. `told` is null when nothing was told through this
   * connection yet.
   */
  claimMetricTurn(
    revision: number,
    everyMs: number,
  ): Promise<{ turn: number; told: unknown } | null>;
  /** False once another process took a later turn: nothing may be sent. */
  keepTold(turn: number, told: unknown): Promise<boolean>;
};

/**
 * The environment's address a changed connection is still carried from: the
 * one it had, while it goes to the same place. Not once its credential was
 * taken off, or the environment's headers would be sent in its stead.
 */
export const carriedUrlAfter = (
  before:
    | (Pick<MonitoringRecord, "environmentUrl"> & {
        target: MonitoringTarget | null;
      })
    | null
    | undefined,
  after: { target: MonitoringTarget; credential: unknown },
): string | null =>
  after.credential !== null &&
  before?.target?.destination === "custom" &&
  after.target.destination === "custom" &&
  before.target.endpoint === after.target.endpoint
    ? before.environmentUrl
    : null;

const slotOf = (source: MonitoringSource) => (workspaceId: string) => ({
  workspaceId,
  owner: { kind: "monitoring" as const, id: source },
  purpose: "monitoring_credential" as const,
});

const parseCredential = (sealed: string): MonitoringCredential =>
  JSON.parse(sealed) as MonitoringCredential;

/** What a receipt says of a connection: never the key, nor any part of it. */
const briefOf = (
  row:
    | {
        target: MonitoringTarget | null;
        signals: string[];
        includeContent: boolean;
      }
    | undefined,
) =>
  row?.target
    ? {
        target: row.target,
        signals: row.signals,
        ...(row.includeContent ? { include_content: true } : {}),
      }
    : null;

const ordered = (signals: readonly MonitoringSignal[]) =>
  MONITORING_SIGNAL_VALUES.filter((signal) => signals.includes(signal));

/** Where any source's data goes, for who only asks that. */
export async function readMonitoringTargets(
  db: Database,
): Promise<MonitoringTarget[]> {
  const rows = await db
    .select({ target: monitoringConnections.target })
    .from(monitoringConnections);
  return rows.flatMap(({ target }) => target ?? []);
}

export function createPostgresMonitoringStore(
  db: Database,
  /** Asked at each sealing; throws where the server has none. */
  box: () => SecretBox,
  source: MonitoringSource = "werft",
): MonitoringStore {
  const slotIn = slotOf(source);
  const boxOrNull = () => {
    try {
      return box();
    } catch {
      return null;
    }
  };

  const locked = async (tx: Database) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('monitoring_connections'))`,
    );
    const [row] = await tx
      .select()
      .from(monitoringConnections)
      .where(eq(monitoringConnections.source, source));
    return row;
  };

  const holdManager = async (tx: Database, audit: MonitoringAudit) => {
    if (
      await lockManager(
        tx,
        audit.workspaceId,
        audit.userId,
        "installation.settings.manage",
      )
    )
      return;
    throw new SessionServiceError(
      "FORBIDDEN",
      "This person cannot change installation settings",
    );
  };

  const receipt = (
    tx: Database,
    audit: MonitoringAudit,
    operation: "connect_monitoring" | "disconnect_monitoring",
    result: Record<string, unknown>,
  ) =>
    insertRequestReceipt(tx, {
      id: audit.receiptId,
      ownerId: audit.workspaceId,
      requestId: parseRequestId(audit.requestId),
      operation,
      targetRef: {
        resource: { kind: "workspace", id: audit.workspaceId },
        workspace_id: audit.workspaceId,
      },
      status: "succeeded",
      result,
      actor: {
        principal: { kind: "user", id: audit.userId },
        actor_user_id: audit.userId,
        agent_id: null,
      },
    });

  const read = async (tx: Database): Promise<MonitoringRecord | null> => {
    const [row] = await tx
      .select()
      .from(monitoringConnections)
      .where(eq(monitoringConnections.source, source));
    if (!row?.target) return null;
    const states = await tx
      .select()
      .from(monitoringSignalStates)
      .where(
        and(
          eq(monitoringSignalStates.source, source),
          eq(monitoringSignalStates.revision, row.revision),
        ),
      );
    return {
      target: row.target,
      signals: ordered(row.signals).map((signal) => {
        const state = states.find((one) => one.signal === signal);
        return {
          signal,
          lastSentAt: state?.lastSentAt ?? null,
          failure:
            state?.failedAt && state.failureReason
              ? {
                  reason: state.failureReason,
                  status: state.failureStatus,
                  at: state.failedAt,
                }
              : null,
        };
      }),
      includeContent: row.includeContent,
      environmentUrl: row.environmentUrl,
      hasCredential: row.hasCredential,
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  };

  return {
    read: () => read(db),

    open: () =>
      transactionWithKeys(
        db,
        boxOrNull(),
        async (tx, keys) => {
          const record = await read(tx);
          if (record === null) return null;
          if (!record.hasCredential) return { ...record, credential: null };
          const workspaceId = await secretOwnerWorkspace(tx);
          const stored =
            workspaceId === null || keys === null
              ? null
              : await openSecretStamped(tx, keys, slotIn(workspaceId));
          return {
            ...record,
            credential:
              stored?.value == null
                ? ("unreadable" as const)
                : parseCredential(stored.value),
          };
        },
        // The row and its credential as of one moment: a save between the two
        // reads would send the new credential to the old address.
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),

    async save({
      target,
      signals,
      includeContent,
      credential,
      ifRevision,
      audit,
    }) {
      const seals = credential !== null && credential !== "keep";
      return transactionWithKeys(db, seals ? box() : null, async (tx, keys) => {
        await holdManager(tx, audit);
        const before = await locked(tx);
        if ((before?.target ? before.revision : null) !== ifRevision)
          return "changed";
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId === null) {
          throw new Error("no workspace yet to keep a stored value under");
        }
        const slot = slotIn(workspaceId);
        let hasCredential = before?.hasCredential ?? false;
        let credentialChanged = false;
        if (credential === null) {
          credentialChanged = (await deleteSecretInTx(tx, slot)) !== null;
          hasCredential = false;
        } else if (keys !== null) {
          credentialChanged = await writeSecretInTx(
            tx,
            keys,
            slot,
            JSON.stringify(credential),
            audit.userId,
          );
          hasCredential = true;
        }
        const values = {
          target,
          signals: ordered(signals),
          includeContent,
          environmentUrl: carriedUrlAfter(before, { target, credential }),
          hasCredential,
        };
        const [saved] = await tx
          .insert(monitoringConnections)
          .values({ source, ...values })
          .onConflictDoUpdate({
            target: monitoringConnections.source,
            set: {
              ...values,
              revision: sql`${monitoringConnections.revision} + 1`,
              updatedAt: DB_NOW,
              // A counter is told as counted from here on: one connected
              // again after a break begins again.
              ...(before?.target ? {} : { createdAt: DB_NOW }),
            },
          })
          .returning({ revision: monitoringConnections.revision });
        if (!saved) throw new Error("the monitoring connection was not saved");
        // Each signal's test went through a moment ago.
        await tx
          .delete(monitoringSignalStates)
          .where(eq(monitoringSignalStates.source, source));
        await tx.insert(monitoringSignalStates).values(
          values.signals.map((signal) => ({
            source,
            signal,
            revision: saved.revision,
            lastSentAt: DB_NOW,
          })),
        );
        await receipt(tx, audit, "connect_monitoring", {
          source,
          ...briefOf(values),
          credential_changed: credentialChanged,
          previous: briefOf(before),
        });
        return "saved";
      });
    },

    disconnect(audit) {
      return db.transaction(async (tx) => {
        await holdManager(tx, audit);
        const before = await locked(tx);
        if (!before?.target) return false;
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId !== null)
          await deleteSecretInTx(tx, slotIn(workspaceId));
        await tx
          .update(monitoringConnections)
          .set({
            target: null,
            includeContent: false,
            environmentUrl: null,
            hasCredential: false,
            revision: before.revision + 1,
            updatedAt: DB_NOW,
          })
          .where(eq(monitoringConnections.source, source));
        await receipt(tx, audit, "disconnect_monitoring", {
          source,
          previous: briefOf(before),
        });
        return true;
      });
    },

    carry({ target, url, headers }) {
      const kept = headers === null ? null : box();
      return transactionWithKeys(db, kept, async (tx, keys) => {
        if ((await locked(tx)) !== undefined) return "had_one";
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId === null) return "no_workspace";
        const signals: MonitoringSignal[] = ["traces"];
        if (headers !== null && keys !== null) {
          await writeSecretInTx(
            tx,
            keys,
            slotIn(workspaceId),
            JSON.stringify({ headers } satisfies MonitoringCredential),
          );
        }
        await tx.insert(monitoringConnections).values({
          source,
          target,
          signals,
          environmentUrl: url,
          hasCredential: headers !== null,
        });
        await insertSystemReceipt(tx, {
          id: randomUUID(),
          requestId: null,
          ownerId: workspaceId,
          operation: "connect_monitoring",
          targetRef: {
            resource: { kind: "workspace", id: workspaceId },
            workspace_id: workspaceId,
          },
          status: "succeeded",
          result: {
            source,
            target,
            signals,
            credential_changed: headers !== null,
            previous: null,
            from_environment: true,
          },
        });
        return "carried";
      });
    },

    async recordOutcome({ revision, signal, failure }) {
      const sentAt = failure === null ? sql`clock_timestamp()` : sql`NULL`;
      const failedAt = failure === null ? sql`NULL` : sql`clock_timestamp()`;
      // Read from the connection as it is now, so what an earlier one's try
      // came to writes nothing.
      await db.execute(sql`
        INSERT INTO monitoring_signal_states
               (source, signal, revision, last_sent_at, failed_at, failure_reason, failure_status)
        SELECT source, ${signal}, revision, ${sentAt}::timestamptz, ${failedAt}::timestamptz,
               ${failure?.reason ?? null}::text, ${failure?.status ?? null}::integer
          FROM monitoring_connections
         WHERE source = ${source} AND revision = ${revision}
           AND target IS NOT NULL AND ${signal} = ANY (signals)
        ON CONFLICT (source, signal) DO UPDATE
           SET last_sent_at = coalesce(
                 excluded.last_sent_at,
                 CASE WHEN monitoring_signal_states.revision = excluded.revision
                      THEN monitoring_signal_states.last_sent_at END),
               revision = excluded.revision,
               failed_at = excluded.failed_at,
               failure_reason = excluded.failure_reason,
               failure_status = excluded.failure_status`);
    },

    async claimMetricTurn(revision, everyMs) {
      const [taken] = await db
        .insert(monitoringMetricTurns)
        .select(
          db
            .select({
              source: monitoringConnections.source,
              revision: monitoringConnections.revision,
              turn: sql<number>`1::bigint`.as("turn"),
              nextAt: fromDbNow(everyMs).as("next_at"),
              told: sql<unknown>`NULL::jsonb`.as("told"),
            })
            .from(monitoringConnections)
            .where(
              and(
                eq(monitoringConnections.source, source),
                eq(monitoringConnections.revision, revision),
                isNotNull(monitoringConnections.target),
              ),
            ),
        )
        .onConflictDoUpdate({
          target: monitoringMetricTurns.source,
          set: {
            revision: sql`excluded.revision`,
            turn: sql`${monitoringMetricTurns.turn} + 1`,
            nextAt: sql`excluded.next_at`,
            told: sql`CASE WHEN ${monitoringMetricTurns.revision} = excluded.revision THEN ${monitoringMetricTurns.told} END`,
          },
          setWhere: sql`${monitoringMetricTurns.nextAt} <= clock_timestamp() OR ${monitoringMetricTurns.revision} <> excluded.revision`,
        })
        .returning({
          turn: monitoringMetricTurns.turn,
          told: monitoringMetricTurns.told,
        });
      return taken ?? null;
    },

    async keepTold(turn, told) {
      const kept = await db
        .update(monitoringMetricTurns)
        .set({ told })
        .where(
          and(
            eq(monitoringMetricTurns.source, source),
            eq(monitoringMetricTurns.turn, turn),
          ),
        )
        .returning({ turn: monitoringMetricTurns.turn });
      return kept.length > 0;
    },
  };
}

/**
 * Every model a connection was ever given, switched off or not: the names a
 * record of a model call may be known by.
 */
export async function registeredModels(
  db: Database,
): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({ models: providerConnections.models })
    .from(providerConnections);
  return new Set(rows.flatMap(({ models }) => models));
}
