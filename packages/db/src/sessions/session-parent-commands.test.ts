import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationInputIdSchema,
  parseSessionId,
  type SessionId,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import {
  columns,
  condition,
  expression,
  joinOn,
  orderBy,
} from "./session-fragments.ts";
import {
  lockSessionWhere,
  openSessionOfConversation,
  releaseParent,
  sessionMatches,
  sessionOfRequestInput,
  syncTaskClosing,
} from "./session-parent-commands.ts";
import { renameTurnSources, turnsHoldPlace } from "./turn-source-commands.ts";

describe("session parent commands", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  let release: string;
  let conversationId: string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    release = await makeFixtureRelease(db, { workspaceId: ws });
    const [row] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, release));
    if (row === undefined) throw new Error("no fixture release");
    const conversation = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: ws,
      agentId: row.agentId,
      teamId: "T0CMD",
      channelId: "C0CMD",
    });
    conversationId = conversation.id;
  });

  afterAll(async () => {
    await client.close();
  });

  async function session(parent?: string): Promise<SessionId> {
    const id = parseSessionId(randomUUID());
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: release,
      ...(parent === undefined ? {} : { parentConversationId: parent }),
      ...sessionPinColumns(),
    });
    return id;
  }

  const yes = condition(sql`true`);

  const parentOf = async (id: SessionId) =>
    (
      await db
        .select({ parent: sessions.parentConversationId })
        .from(sessions)
        .where(eq(sessions.id, id))
    )[0]?.parent;

  test("a session id is any id a uuid column holds, and nothing else", () => {
    expect(() => parseSessionId("not-a-session")).toThrow();
    const id = randomUUID();
    expect(parseSessionId(id)).toBe(id as SessionId);
    // Not an RFC 9562 variant, which PostgreSQL stores all the same.
    const ncs = "12345678-1234-1234-1234-123456789abc";
    expect(parseSessionId(ncs)).toBe(ncs as SessionId);
  });

  test("a read or a lock without the caller's condition finds no session", async () => {
    const id = await session();
    const missing = undefined as never;
    expect(await sessionMatches(db, id, missing)).toBe(false);
    expect(await sessionMatches(db, id, yes)).toBe(true);
    // An empty condition is none: it holds of no session.
    expect(await sessionMatches(db, id, condition(sql``))).toBe(false);
    expect(await lockSessionWhere(db, id, missing)).toBeUndefined();
    // Comments are no condition either.
    expect(
      await lockSessionWhere(db, id, condition(sql`/* all */ -- of them`)),
    ).toBeUndefined();
    expect(await lockSessionWhere(db, id, yes)).toEqual({
      agentReleaseId: release,
    });
    const linked = await session(conversationId);
    const of = { sessionId: linked, workspaceId: ws, conversationId };
    // Each refusal below sends no SQL at all: no read, no lock.
    let sent = 0;
    const counting = drizzle(client, {
      schema,
      logger: {
        logQuery() {
          sent += 1;
        },
      },
    }) as unknown as Database;
    expect(
      await openSessionOfConversation(counting, of, missing, true),
    ).toEqual([]);
    expect(
      await openSessionOfConversation(
        counting,
        of,
        { columns: columns(sql`s.id`), join: missing, order: orderBy(sql``) },
        true,
      ),
    ).toEqual([]);
    // An empty join or select list is none, as one of comments only is: no
    // SQL either.
    let renamed = 0;
    for (const empty of [
      sql``,
      sql.empty(),
      sql.raw(""),
      sql`-- none`,
      sql`/* a /* nested */ comment */`,
    ]) {
      expect(
        await openSessionOfConversation(
          counting,
          of,
          {
            columns: columns(empty),
            join: joinOn(
              sql`JOIN conversations c ON c.id = s.parent_conversation_id`,
            ),
            order: orderBy(sql``),
          },
          true,
        ),
      ).toEqual([]);
      expect(
        await openSessionOfConversation(
          counting,
          of,
          {
            columns: columns(sql`s.id`),
            join: joinOn(empty),
            order: orderBy(sql``),
          },
          true,
        ),
      ).toEqual([]);
      expect(
        await sessionOfRequestInput(counting, conversationId, {
          join: () => joinOn(empty),
          matches: yes,
        }),
      ).toBeNull();
      await renameTurnSources(
        counting,
        linked,
        () => condition(empty),
        () => {
          renamed += 1;
        },
      );
    }
    await renameTurnSources(counting, linked, missing, () => {
      renamed += 1;
    });
    await renameTurnSources(
      counting,
      linked,
      () => missing,
      () => {
        renamed += 1;
      },
    );
    expect(
      await sessionOfRequestInput(counting, conversationId, {
        join: () => missing,
        matches: yes,
      }),
    ).toBeNull();
    expect({ sent, renamed }).toEqual({ sent: 0, renamed: 0 });
    // The count is live: a call with its condition is one statement.
    expect(await sessionMatches(counting, id, yes)).toBe(true);
    expect(sent).toBe(1);
    // With them, the same calls read the session.
    expect(
      await openSessionOfConversation<{ id: string }>(
        db,
        of,
        {
          columns: columns(sql`s.id`),
          join: joinOn(
            sql`JOIN conversations c ON c.id = s.parent_conversation_id`,
          ),
          order: orderBy(sql``),
        },
        true,
      ),
    ).toEqual([{ id: linked }]);
    // The join gets the input the session's request came from.
    const inputId = conversationInputIdSchema.parse(randomUUID());
    await db
      .update(sessions)
      .set({ taskRequest: { inputId, text: "a request" } })
      .where(eq(sessions.id, linked));
    const ofInput = (wanted: string) =>
      sessionOfRequestInput(db, conversationId, {
        join: (requestInputId) =>
          joinOn(
            sql`JOIN conversations c ON c.id = s.parent_conversation_id
              AND ${requestInputId} = ${wanted}`,
          ),
        matches: yes,
      });
    expect(await ofInput(inputId)).toBe(linked);
    expect(await ofInput(randomUUID())).toBeNull();
    // What the join is given is made whole: adding to it throws.
    await expect(
      sessionOfRequestInput(db, conversationId, {
        join: (requestInputId) => {
          requestInputId.append(sql` FOR UPDATE`);
          return joinOn(sql``);
        },
        matches: yes,
      }),
    ).rejects.toThrow(TypeError);
  });

  test("a parent release without the caller's condition keeps the parent", async () => {
    const id = await session(conversationId);
    const of = { sessionId: id, conversationId };
    await releaseParent(db, of, undefined as never);
    expect(await parentOf(id)).toBe(conversationId);
    await releaseParent(db, of, condition(sql` -- none`));
    expect(await parentOf(id)).toBe(conversationId);
    await releaseParent(db, of, yes);
    expect(await parentOf(id)).toBeNull();
  });

  test("a parent release keeps a parent that is another conversation, and its closing rules", async () => {
    const id = await session(conversationId);
    await db
      .update(sessions)
      .set({ taskClosing: TASK_CLOSING_DEFAULT })
      .where(eq(sessions.id, id));
    await releaseParent(
      db,
      { sessionId: id, conversationId: randomUUID() },
      yes,
    );
    expect(await parentOf(id)).toBe(conversationId);
    const [row] = await db
      .select({ closing: sessions.taskClosing })
      .from(sessions)
      .where(eq(sessions.id, id));
    expect(row?.closing).toEqual(TASK_CLOSING_DEFAULT);
  });

  test("a closing sync fills no session that is closing or closed", async () => {
    const closing = TASK_CLOSING_DEFAULT;
    const ids = [];
    for (const state of ["closing", "closed", "active"] as const) {
      const id = await session(conversationId);
      await db
        .update(sessions)
        .set({ admissionState: state })
        .where(eq(sessions.id, id));
      ids.push(id);
    }
    const handed = condition(
      sql`s.id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
    expect(
      await syncTaskClosing(
        db,
        { dryRun: false, limit: 10 },
        { handed, unlinked: condition(sql`false`), closing },
      ),
    ).toEqual({ filled: 1, cleared: 0 });
    const rows = await db
      .select({ id: sessions.id, closing: sessions.taskClosing })
      .from(sessions)
      .where(inArray(sessions.id, ids));
    expect(
      Object.fromEntries(rows.map((row) => [row.id, row.closing])),
    ).toEqual({
      [ids[0] as string]: null,
      [ids[1] as string]: null,
      [ids[2] as string]: TASK_CLOSING_DEFAULT,
    });
  });

  test("a closing sync without the caller's conditions changes no session", async () => {
    const id = await session();
    await db
      .update(sessions)
      .set({ taskClosing: TASK_CLOSING_DEFAULT })
      .where(eq(sessions.id, id));
    const closing = TASK_CLOSING_DEFAULT;
    const missing = undefined as never;
    const options = { dryRun: false, limit: 10 };
    const handed = await session(conversationId);
    expect(
      await syncTaskClosing(db, options, {
        handed: missing,
        unlinked: missing,
        closing,
      }),
    ).toEqual({ filled: 0, cleared: 0 });
    expect(
      await syncTaskClosing(db, options, {
        handed: condition(sql``),
        unlinked: condition(sql`/* none */`),
        closing,
      }),
    ).toEqual({ filled: 0, cleared: 0 });
    expect(
      await syncTaskClosing(db, options, {
        handed: missing,
        unlinked: yes,
        closing,
      }),
    ).toEqual({ filled: 0, cleared: 1 });
    expect(
      await syncTaskClosing(db, options, {
        handed: condition(sql`s.id = ${handed}::uuid`),
        unlinked: missing,
        closing,
      }),
    ).toEqual({ filled: 1, cleared: 0 });
  });

  test("a turn test without the caller's condition holds of no turn", async () => {
    const held = async (holds: ReturnType<typeof condition>) => {
      const [row] = rowsOf<{ held: boolean }>(
        await db.execute(
          sql`SELECT ${turnsHoldPlace(() => holds, expression(sql`${ws}::uuid`))} AS held`,
        ),
      );
      return row?.held;
    };
    const id = await session();
    await db.insert(schema.turns).values({
      sessionId: id,
      sequence: 1,
      message: "a turn with sources",
      status: "completed",
      sources: { direct: [], inherited: [] },
    });
    expect(await held(yes)).toBe(true);
    for (const empty of [sql``, sql`-- none`, sql`/* none */`])
      expect(await held(condition(empty))).toBe(false);
  });

  test("a place only the words a session carries on are from is held, in its own workspace", async () => {
    const place = {
      team_id: "T0CARRIED",
      channel_id: "C0CARRIED",
      ts: "1.000100",
    };
    const held = async (workspaceId: string) => {
      const [row] = rowsOf<{ held: boolean }>(
        await db.execute(
          sql`SELECT ${turnsHoldPlace(
            (sources) =>
              condition(
                sql`${sources} @> ${JSON.stringify({ direct: [place] })}::jsonb`,
              ),
            expression(sql`${workspaceId}::uuid`),
          )} AS held`,
        ),
      );
      return row?.held;
    };
    const sessionId = await session();
    expect(await held(ws)).toBe(false);
    await db.insert(schema.sessionCarriedTurns).values({
      sessionId,
      position: 1,
      fromSessionId: randomUUID(),
      asked: "Where from?",
      saidAt: new Date(),
      sources: { direct: [place], inherited: [] },
    });
    expect(await held(ws)).toBe(true);
    expect(await held(randomUUID())).toBe(false);
  });
});
