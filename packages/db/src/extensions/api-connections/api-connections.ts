import {
  type AgentId,
  type EnvNameProblem,
  envNameProblem,
  secretValueSchema,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type KeysAtHand,
  type SecretBox,
  type SecretOwnerRef,
  type SecretSlot,
  secretOwnerRef,
  unusableEnvNames,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { lockAgent } from "../../agents/index.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import {
  agentApiConnections,
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
  type EGRESS_ENTRY_METHODS,
} from "../../schema.ts";
import {
  deleteSecretInTx,
  openSecretsOf,
  transactionWithKeys,
  writeSecretInTx,
} from "../../secrets/index.ts";
import type { ApiConnectionPlacement } from "./schema.ts";

// API connections and their keys at two levels (workspace, agent), as stored.
// Who may write and the receipt are the caller's; every function runs in its
// caller's transaction. No error or result carries a key value.

/** A transaction that may seal keys: `keys` is null where none can be stored. */
export const connectionTransaction = <T>(
  db: Database,
  box: SecretBox | null,
  work: (tx: Database, keys: KeysAtHand | null) => Promise<T>,
): Promise<T> => transactionWithKeys(db, box, work);

/** The levels a key can have: the MCP subjects without the person's. */
export type ApiConnectionSubject = Exclude<
  WorkspaceMcpSubject,
  { kind: "user" }
>;

export type ApiConnectionField = {
  fieldNo: number;
  envName: string;
  placement: ApiConnectionPlacement;
  paramName: string | null;
  fakePrefix: string;
  fakeLength: number | null;
};

export type CreateApiConnectionInput = {
  id: string;
  workspaceId: WorkspaceId;
  /** Null: the workspace's. */
  agentId: AgentId | null;
  /** False only for an agent's: its hosts must be allowed apart. */
  opensHosts: boolean;
  name: string;
  methods: readonly (typeof EGRESS_ENTRY_METHODS)[number][] | null;
  pathPatterns: readonly string[];
  followsAllowed: boolean;
  createdByUserId: UserId | null;
  hosts: readonly { host: string; port: number }[];
  fields: readonly ApiConnectionField[];
};

export type CreateApiConnectionResult =
  | { outcome: "created" }
  | { outcome: "name_taken" }
  | { outcome: "env_name_taken"; envName: string }
  | { outcome: "env_name_refused"; envName: string; problem: EnvNameProblem };

export type PutApiConnectionKeyResult =
  | { outcome: "stored"; version: number }
  | {
      outcome: "not_found" | "subject_not_found" | "fields_mismatch";
    }
  | { outcome: "invalid_value"; fieldNo: number };

const PURPOSE = "api_connection_key";

/** Blocked in a repository file, so blocked for a secret value too. */
export const envNameUnusable = (name: string) =>
  unusableEnvNames({ [name]: "" }).length > 0;

const slotOf = (
  workspaceId: string,
  connectionId: string,
  subject: string,
  fieldNo: number,
): SecretSlot => ({
  workspaceId,
  owner: {
    kind: "api_connection",
    id: `${connectionId.toLowerCase()}:${subject}:${fieldNo}`,
  },
  purpose: PURPOSE,
});

async function fieldNosOf(
  tx: Database,
  connectionId: string,
): Promise<number[]> {
  const rows = await tx
    .select({ fieldNo: apiConnectionFields.fieldNo })
    .from(apiConnectionFields)
    .where(eq(apiConnectionFields.connectionId, connectionId))
    .orderBy(asc(apiConnectionFields.fieldNo));
  return rows.map((row) => row.fieldNo);
}

async function deleteKeyValues(
  tx: Database,
  workspaceId: string,
  connectionId: string,
  subject: string,
  fieldNos: readonly number[],
): Promise<void> {
  for (const fieldNo of fieldNos) {
    await deleteSecretInTx(
      tx,
      slotOf(workspaceId, connectionId, subject, fieldNo),
    );
  }
}

/**
 * Stores a connection with its hosts and fields. A field's variable name is
 * checked against the names the platform sets itself, and against every other
 * connection's at the same level: two of one name would meet in a session.
 */
export async function createApiConnection(
  tx: Database,
  input: CreateApiConnectionInput,
): Promise<CreateApiConnectionResult> {
  const envNames = input.fields.map((field) => field.envName);
  for (const envName of envNames) {
    const problem =
      envNameProblem(envName) ?? (envNameUnusable(envName) ? "reserved" : null);
    if (problem !== null) {
      return { outcome: "env_name_refused", envName, problem };
    }
  }
  const twice = envNames.find((name, at) => envNames.indexOf(name) !== at);
  if (twice !== undefined) return { outcome: "env_name_taken", envName: twice };
  // One create at a time per workspace, so the checks below see every name.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`api_connections:${input.workspaceId.toLowerCase()}`}))`,
  );
  const [named] = await tx
    .select({ id: apiConnections.id })
    .from(apiConnections)
    .where(
      and(
        eq(apiConnections.workspaceId, input.workspaceId),
        input.agentId === null
          ? isNull(apiConnections.agentId)
          : eq(apiConnections.agentId, input.agentId),
        eq(apiConnections.name, input.name),
      ),
    );
  if (named) return { outcome: "name_taken" };
  if (envNames.length > 0) {
    const [taken] = await tx
      .select({ envName: apiConnectionFields.envName })
      .from(apiConnectionFields)
      .where(
        and(
          eq(apiConnectionFields.workspaceId, input.workspaceId),
          input.agentId === null
            ? isNull(apiConnectionFields.agentId)
            : eq(apiConnectionFields.agentId, input.agentId),
          inArray(apiConnectionFields.envName, envNames),
        ),
      )
      .orderBy(asc(apiConnectionFields.envName))
      .limit(1);
    if (taken) return { outcome: "env_name_taken", envName: taken.envName };
  }
  await tx.insert(apiConnections).values({
    id: input.id,
    workspaceId: input.workspaceId,
    name: input.name,
    agentId: input.agentId,
    opensHosts: input.opensHosts,
    methods: input.methods === null ? null : [...input.methods],
    pathPatterns: [...input.pathPatterns],
    followsAllowed: input.followsAllowed,
    createdByUserId: input.createdByUserId,
  });
  const scope = { connectionId: input.id, workspaceId: input.workspaceId };
  if (input.hosts.length > 0) {
    await tx
      .insert(apiConnectionHosts)
      .values(input.hosts.map((host) => ({ ...scope, ...host })));
  }
  if (input.fields.length > 0) {
    await tx.insert(apiConnectionFields).values(
      input.fields.map((field) => ({
        ...scope,
        agentId: input.agentId,
        ...field,
      })),
    );
  }
  return { outcome: "created" };
}

/**
 * Stores `subject`'s key, one value per field of the connection, under a new
 * version. An agent must be live in the workspace, held under lock until the
 * caller commits.
 */
export async function putApiConnectionKey(
  tx: Database,
  keys: KeysAtHand,
  input: {
    workspaceId: WorkspaceId;
    connectionId: string;
    subject: ApiConnectionSubject;
    values: ReadonlyMap<number, string>;
    setByUserId: UserId | null;
  },
): Promise<PutApiConnectionKeyResult> {
  for (const [fieldNo, value] of input.values) {
    if (!secretValueSchema.safeParse(value).success) {
      return { outcome: "invalid_value", fieldNo };
    }
  }
  const { workspaceId, connectionId, subject } = input;
  if (
    subject.kind === "agent" &&
    !(await lockAgent(tx, workspaceId, subject.agentId))
  ) {
    return { outcome: "subject_not_found" };
  }
  const [connection] = await tx
    .select({ id: apiConnections.id })
    .from(apiConnections)
    .where(
      and(
        eq(apiConnections.workspaceId, workspaceId),
        eq(apiConnections.id, connectionId),
      ),
    )
    .for("share");
  if (!connection) return { outcome: "not_found" };
  const fieldNos = await fieldNosOf(tx, connectionId);
  if (
    fieldNos.length === 0 ||
    fieldNos.length !== input.values.size ||
    fieldNos.some((fieldNo) => !input.values.has(fieldNo))
  ) {
    return { outcome: "fields_mismatch" };
  }
  const ref = workspaceMcpSubjectRef(subject);
  const [row] = await tx
    .insert(apiConnectionKeys)
    .values({
      connectionId,
      workspaceId,
      subject: ref,
      setByUserId: input.setByUserId,
    })
    .onConflictDoUpdate({
      target: [apiConnectionKeys.connectionId, apiConnectionKeys.subject],
      set: {
        version: sql`${apiConnectionKeys.version} + 1`,
        setByUserId: input.setByUserId,
        setAt: DB_NOW,
      },
    })
    .returning({ version: apiConnectionKeys.version });
  if (!row) throw new Error("the key row was not written");
  for (const fieldNo of fieldNos) {
    await writeSecretInTx(
      tx,
      keys,
      slotOf(workspaceId, connectionId, ref, fieldNo),
      input.values.get(fieldNo) ?? "",
      input.setByUserId,
    );
  }
  return { outcome: "stored", version: row.version };
}

/**
 * `subject`'s own key: another level's is never read for it. A value that
 * does not open is left out, as one sealed for another slot would be.
 */
export async function readApiConnectionKey(
  db: Database,
  box: SecretBox,
  workspaceId: WorkspaceId,
  connectionId: string,
  subject: ApiConnectionSubject,
): Promise<{ version: number; values: Map<number, string> } | null> {
  const ref = workspaceMcpSubjectRef(subject);
  const [row] = await db
    .select({ version: apiConnectionKeys.version })
    .from(apiConnectionKeys)
    .where(
      and(
        eq(apiConnectionKeys.workspaceId, workspaceId),
        eq(apiConnectionKeys.connectionId, connectionId),
        eq(apiConnectionKeys.subject, ref),
      ),
    );
  if (!row) return null;
  const owners = new Map<SecretOwnerRef, number>(
    (await fieldNosOf(db, connectionId)).map((fieldNo) => [
      secretOwnerRef(slotOf(workspaceId, connectionId, ref, fieldNo).owner),
      fieldNo,
    ]),
  );
  const opened = await box.withKeysAtHand((keys) =>
    openSecretsOf(db, keys, workspaceId, PURPOSE, [...owners.keys()]),
  );
  const values = new Map<number, string>();
  for (const [owner, fieldNo] of owners) {
    const value = opened.get(owner);
    if (value !== undefined) values.set(fieldNo, value);
  }
  return { version: row.version, values };
}

/** Deletes the connection, every row under it and every key value. */
export async function deleteApiConnection(
  tx: Database,
  workspaceId: WorkspaceId,
  connectionId: string,
): Promise<boolean> {
  const [held] = await tx
    .select({ id: apiConnections.id })
    .from(apiConnections)
    .where(
      and(
        eq(apiConnections.workspaceId, workspaceId),
        eq(apiConnections.id, connectionId),
      ),
    )
    .for("update");
  if (!held) return false;
  const fieldNos = await fieldNosOf(tx, held.id);
  const keys = await tx
    .select({ subject: apiConnectionKeys.subject })
    .from(apiConnectionKeys)
    .where(eq(apiConnectionKeys.connectionId, held.id));
  for (const { subject } of keys) {
    await deleteKeyValues(tx, workspaceId, held.id, subject, fieldNos);
  }
  await tx.delete(apiConnections).where(eq(apiConnections.id, held.id));
  return true;
}

/**
 * Drops the agent's keys, rows and values, in one workspace or (null) all of
 * them: the agent is deleted.
 */
export async function dropApiConnectionKeysOf(
  tx: Database,
  workspaceId: WorkspaceId | null,
  subject: Extract<ApiConnectionSubject, { kind: "agent" }>,
): Promise<number> {
  const ref = workspaceMcpSubjectRef(subject);
  const held = await tx
    .select({
      connectionId: apiConnectionKeys.connectionId,
      workspaceId: apiConnectionKeys.workspaceId,
    })
    .from(apiConnectionKeys)
    .where(
      and(
        eq(apiConnectionKeys.subject, ref),
        workspaceId === null
          ? undefined
          : eq(apiConnectionKeys.workspaceId, workspaceId),
      ),
    )
    .orderBy(asc(apiConnectionKeys.connectionId))
    .for("update");
  for (const row of held) {
    await deleteKeyValues(
      tx,
      row.workspaceId,
      row.connectionId,
      ref,
      await fieldNosOf(tx, row.connectionId),
    );
    await tx
      .delete(apiConnectionKeys)
      .where(
        and(
          eq(apiConnectionKeys.connectionId, row.connectionId),
          eq(apiConnectionKeys.subject, ref),
        ),
      );
  }
  return held.length;
}

/** The agent is deleted: its connections and keys go. */
export async function dropAgentApiConnections(
  tx: Database,
  workspaceId: WorkspaceId,
  agentId: AgentId,
): Promise<void> {
  const owned = await tx
    .select({ id: apiConnections.id })
    .from(apiConnections)
    .where(
      and(
        eq(apiConnections.workspaceId, workspaceId),
        eq(apiConnections.agentId, agentId),
      ),
    )
    .orderBy(asc(apiConnections.id));
  for (const { id } of owned) {
    await deleteApiConnection(tx, workspaceId, id);
  }
  await dropApiConnectionKeysOf(tx, workspaceId, { kind: "agent", agentId });
  await tx
    .delete(agentApiConnections)
    .where(
      and(
        eq(agentApiConnections.workspaceId, workspaceId),
        eq(agentApiConnections.agentId, agentId),
      ),
    );
}
