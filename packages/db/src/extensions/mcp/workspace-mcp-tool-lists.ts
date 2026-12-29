import { isDeepStrictEqual } from "node:util";
import type { AgentId } from "@werft-ai/contracts";
import {
  anyMcpToolChange,
  type McpToolListChanges,
  type McpToolsOff,
  mcpToolListChanges,
  mcpToolsOffAfter,
  type Principal,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  type WorkspaceMcpListedTools,
  type WorkspaceMcpStore,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, asc, eq, like, ne, sql } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { workspaceMcpConnections, workspaceMcpServers } from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import {
  heldToolListOf,
  listToolMarks,
  ownToolAllowed,
  serverToolMarks,
  unreadToolsOf,
  wholeListOf,
} from "./tool-rules.ts";
import { connectionOf, readRecord } from "./workspace-mcp-records.ts";
import {
  heldServer,
  listedColumns,
  lockedConnection,
  subjectOfReceipt,
  writeReceipt,
} from "./workspace-mcp-rows.ts";
import { stillWriter } from "./workspace-mcp-writer.ts";

// What a workspace MCP server listed to a connection: the workspace's is kept
// on the server, an agent's and a person's on their connection row.

type ServerRow = typeof workspaceMcpServers.$inferSelect;
type ConnectionRow = typeof workspaceMcpConnections.$inferSelect;

/** The marks of each tool in the workspace's and the agents' other lists. */
async function otherLists(
  tx: Database,
  server: ServerRow,
  subject: string,
): Promise<Map<string, Set<boolean | null>>> {
  const agents = await tx
    .select()
    .from(workspaceMcpConnections)
    .where(
      and(
        eq(workspaceMcpConnections.serverId, server.id),
        like(workspaceMcpConnections.subject, "agent:%"),
        ne(workspaceMcpConnections.subject, subject),
      ),
    );
  const marks = new Map<string, Set<boolean | null>>();
  for (const list of [
    ...(subject === SUBJECT ? [] : [serverToolMarks(server)]),
    ...agents.flatMap((agent) => {
      const held = heldToolListOf(agent);
      return held === null ? [] : [listToolMarks(held)];
    }),
  ]) {
    for (const [name, mark] of list) {
      marks.set(name, (marks.get(name) ?? new Set()).add(mark));
    }
  }
  return marks;
}

/** What a read's receipt says; of a person's own list, only how many. */
function changesInReceipt(
  subject: WorkspaceMcpSubject,
  changes: McpToolListChanges,
  turnedOff: string[],
) {
  const told = (names: string[]) =>
    subject.kind === "user" ? names.length : names;
  return {
    added: told(changes.added),
    now_writes: told(changes.nowWrites),
    now_reads: told(changes.nowReads),
    removed: told(changes.removed),
    turned_off: told(turnedOff),
  };
}

/** `writeSystemReceipt` of the sessions' folder, for a read no one asked for. */
type SystemReceipt = (
  tx: Database,
  input: {
    ownerId: string;
    operation: "read_workspace_mcp_tools";
    targetRef: {
      resource: { kind: "agent" | "workspace"; id: string };
      workspace_id: string;
    };
    result: unknown;
  },
) => Promise<unknown>;

async function writeChanges(
  tx: Database,
  systemReceipt: SystemReceipt,
  principal: Principal | null,
  server: ServerRow,
  subject: WorkspaceMcpSubject,
  changes: ReturnType<typeof changesInReceipt>,
) {
  const result = {
    server_id: server.id,
    ...subjectOfReceipt(workspaceMcpSubjectRef(subject)),
    name: server.name,
    ...changes,
  };
  if (principal !== null) {
    return writeReceipt(
      tx,
      principal,
      server.workspaceId,
      "read_workspace_mcp_tools",
      result,
      subject,
    );
  }
  await systemReceipt(tx, {
    ownerId: server.workspaceId,
    operation: "read_workspace_mcp_tools",
    targetRef: {
      resource:
        subject.kind === "agent"
          ? { kind: "agent", id: subject.agentId.toLowerCase() }
          : { kind: "workspace", id: server.workspaceId },
      workspace_id: server.workspaceId,
    },
    result,
  });
}

/** Stores the list and what is off after it; what it changed, for the caller. */
async function storeList(
  tx: Database,
  server: ServerRow,
  connection: ConnectionRow,
  subject: WorkspaceMcpSubject,
  listed: WorkspaceMcpListedTools,
): Promise<{ changes: McpToolListChanges | null; turnedOff: string[] }> {
  const { subject: ref, generation } = connection;
  // One read with an earlier credential counts: a new sign-in opens no tool.
  const before = wholeListOf(server, connection);
  const now = listToolMarks(listed);
  const personal = subject.kind === "user";
  const wasOff: McpToolsOff = personal
    ? (connection.toolList?.off ?? {})
    : server.toolsOff;
  const after = mcpToolsOffAfter({
    before,
    now,
    others: await otherLists(tx, server, ref),
    toolDefault: server.toolDefault,
    choices: server.toolChoices,
    off: wasOff,
  });
  const off = personal
    ? Object.fromEntries(
        Object.entries(after).filter(([name]) => now.has(name)),
      )
    : after;
  if (!personal) {
    await tx
      .update(workspaceMcpServers)
      .set({
        ...(ref === SUBJECT ? listedColumns(listed) : {}),
        toolsOff: off,
        // An allow given for the tool as it was goes with it.
        toolChoices: Object.fromEntries(
          Object.entries(server.toolChoices).filter(
            ([name]) => !Object.hasOwn(off, name),
          ),
        ),
      })
      .where(eq(workspaceMcpServers.id, server.id));
  }
  const { tools, skipped, unlistable, incomplete, readAt } = listed;
  await tx
    .update(workspaceMcpConnections)
    .set({
      seenTools: null,
      ...(ref === SUBJECT
        ? {}
        : {
            toolList: {
              tools: tools.map(({ name, description, readOnly }) => ({
                name,
                description,
                readOnly,
              })),
              ...(personal && Object.keys(off).length > 0 ? { off } : {}),
              skipped,
              unlistable,
              incomplete,
              generation,
              readAt: readAt.toISOString(),
            },
          }),
    })
    .where(connectionOf(server.id, ref));
  return {
    changes: before === null ? null : mcpToolListChanges(before, now),
    turnedOff: Object.keys(off).filter((name) => wasOff[name] !== off[name]),
  };
}

export const toolListWrites = (
  db: Database,
  systemReceipt: SystemReceipt,
): Pick<
  WorkspaceMcpStore,
  "saveTools" | "turnOnOwnTools" | "agentListsUnread"
> => ({
  saveTools(input) {
    const ws = input.workspaceId.toLowerCase();
    const { check, subject, generation } = input;
    const ref = workspaceMcpSubjectRef(subject);
    return db.transaction(async (tx) => {
      if (
        check === null
          ? subject.kind !== "agent"
          : !(await stillWriter(tx, ws, check, subject))
      ) {
        return { outcome: "actor_inactive" as const };
      }
      const server = await heldServer(tx, ws, input.serverId);
      if (server === null) return { outcome: "not_found" as const };
      const connection = await lockedConnection(tx, server.id, ref);
      // Read with a credential since disconnected or replaced: the list
      // is not that connection's to set.
      if (
        connection?.generation !== generation ||
        connection.state !== "active"
      ) {
        return { outcome: "stale" as const };
      }
      let changes: McpToolListChanges | "unfinished" | null = "unfinished";
      if (
        input.incomplete === null ||
        wholeListOf(server, connection) === null
      ) {
        const stored = await storeList(tx, server, connection, subject, input);
        changes = stored.changes;
        if (changes !== null && anyMcpToolChange(changes)) {
          const said = changesInReceipt(subject, changes, stored.turnedOff);
          await writeChanges(
            tx,
            systemReceipt,
            check?.principal ?? null,
            server,
            subject,
            said,
          );
        }
      } else if (connection.toolList !== null) {
        // The list before stands, for the credential there is now too.
        await tx
          .update(workspaceMcpConnections)
          .set({ toolList: { ...connection.toolList, generation } })
          .where(connectionOf(server.id, ref));
      }
      const record = await readRecord(tx, ws, server.id, ref);
      if (record === null) throw new Error("the server is not readable");
      return { outcome: "saved" as const, record, changes };
    });
  },

  turnOnOwnTools(input) {
    const ws = input.workspaceId.toLowerCase();
    const { subject } = input;
    const ref = workspaceMcpSubjectRef(subject);
    return db.transaction(async (tx) => {
      if (!(await stillWriter(tx, ws, input, subject))) {
        return { outcome: "actor_inactive" as const };
      }
      const server = await heldServer(tx, ws, input.serverId);
      const connection = server && (await lockedConnection(tx, server.id, ref));
      const list = connection && heldToolListOf(connection);
      if (!server || !list) return { outcome: "not_found" as const };
      const off = { ...list.off };
      for (const name of new Set(input.tools)) {
        const tool = list.tools.find((one) => one.name === name);
        if (tool === undefined || !Object.hasOwn(off, name)) {
          return { outcome: "tool_unknown" as const, tool: name };
        }
        if (!ownToolAllowed(server, tool)) {
          return { outcome: "tool_blocked" as const, tool: name };
        }
        delete off[name];
      }
      const { off: _before, ...kept } = list;
      await tx
        .update(workspaceMcpConnections)
        .set({
          toolList: {
            ...kept,
            ...(Object.keys(off).length > 0 ? { off } : {}),
          },
        })
        .where(connectionOf(server.id, ref));
      await writeReceipt(
        tx,
        input.principal,
        ws,
        "set_workspace_mcp_tools",
        {
          server_id: server.id,
          ...subjectOfReceipt(ref),
          name: server.name,
          turned_on: new Set(input.tools).size,
        },
        subject,
      );
      const record = await readRecord(tx, ws, server.id, ref);
      if (record === null) throw new Error("the server is not readable");
      return { outcome: "saved" as const, record };
    });
  },

  async agentListsUnread() {
    const rows = await db
      .select({
        workspaceId: workspaceMcpServers.workspaceId,
        serverId: workspaceMcpServers.id,
        subject: workspaceMcpConnections.subject,
      })
      .from(workspaceMcpConnections)
      .innerJoin(
        workspaceMcpServers,
        eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
      )
      .where(
        and(
          like(workspaceMcpConnections.subject, "agent:%"),
          eq(workspaceMcpConnections.state, "active"),
          sql`(${workspaceMcpConnections.toolList}->>'generation')::int IS DISTINCT FROM ${workspaceMcpConnections.generation}`,
          notDeleted(workspaceMcpServers),
        ),
      )
      .orderBy(
        asc(workspaceMcpServers.id),
        asc(workspaceMcpConnections.subject),
      );
    return rows.map(({ subject, ...row }) => ({
      ...row,
      agentId: subject.slice("agent:".length) as AgentId,
    }));
  },
});

/**
 * Keeps the list a session was just given of one `part` of the server (`""`
 * its own address) while that differs from the one read here, and drops it
 * once it does not. For the connection the list came by, and only while it is
 * the one there is.
 */
export async function noteSeenTools(
  db: Database,
  of: { serverId: string; subject: string; generation: number },
  part: string,
  tools: readonly (readonly [string, boolean])[],
): Promise<void> {
  const [row] = await db
    .select({
      server: workspaceMcpServers,
      connection: workspaceMcpConnections,
    })
    .from(workspaceMcpConnections)
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
    )
    .where(connectionOf(of.serverId, of.subject))
    .limit(1);
  if (row === undefined) return;
  const { server, connection } = row;
  const { generation } = of;
  if (connection.state !== "active" || connection.generation !== generation) {
    return;
  }
  const before = connection.seenTools;
  const seen = {
    generation,
    parts: {
      ...(before?.generation === generation ? before.parts : {}),
      [part]: [...tools],
    },
  };
  const differs =
    unreadToolsOf(server, { ...connection, seenTools: seen }) !== null;
  const next = differs ? seen : null;
  if (isDeepStrictEqual(next, before)) return;
  await db
    .update(workspaceMcpConnections)
    .set({ seenTools: next })
    .where(
      and(
        connectionOf(of.serverId, of.subject),
        eq(workspaceMcpConnections.generation, generation),
      ),
    );
}
