// Test fixtures only: a thread and a DM with a word in every row and file they
// leave, deleted as an owner and the jobs delete them.
import { createHash, randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import * as schema from "@werft-ai/db";
import {
  archiveModelCalls,
  createPostgresConversationDeletion,
  createPostgresConversationHiding,
  createPostgresMessageFiles,
  type Database,
} from "@werft-ai/db";
import { putWords, rowsHolding } from "@werft-ai/db/testing/conversation-words";
import {
  actIn,
  type HidingTopic,
  type HidingWorld,
  hidingDm,
  hidingThread,
} from "@werft-ai/db/testing/hiding";
import { idOf } from "@werft-ai/db/testing/people";
import type { CheckpointObjectCollector } from "@werft-ai/platform";
import type { CheckpointObjectStore } from "@werft-ai/runtime-core";
import { eq, sql } from "drizzle-orm";

type Objects = CheckpointObjectStore &
  Pick<CheckpointObjectCollector, "listVersions">;

export type MarkedConversations = {
  /** In every row and file of the two that are to be deleted. */
  word: string;
  /** In those of a thread beside them, and of a file nobody sent. */
  kept: string;
  /** The session of the thread, and the topic of the DM. */
  delete: readonly string[];
};

/** Every version of every object that holds the text, unzipped if it is. */
export async function objectsHolding(
  objects: Objects,
  text: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const { key, version, deleteMarker } of await objects.listVersions("")) {
    if (deleteMarker) continue;
    const body = await objects.get(key, version);
    if (body === undefined) throw new Error(`${key} was listed but is gone`);
    const zipped = body[0] === 0x1f && body[1] === 0x8b;
    const plain = Buffer.from(zipped ? gunzipSync(body) : body);
    if (plain.includes(text)) found.push(key);
  }
  return found.sort();
}

/** What holds the text, in the database and the object store. */
export const holding = async (
  db: Database,
  objects: Objects,
  text: string,
) => ({
  rows: await rowsHolding(db, text),
  objects: await objectsHolding(objects, text),
});

export async function markedConversations(
  db: Database,
  world: HidingWorld,
  objects: Objects,
): Promise<MarkedConversations> {
  const [word, kept] = [randomUUID(), randomUUID()];
  const [ts, besideTs] = ["1710000001.000100", "1710000002.000100"];
  const thread = await hidingThread(db, world, ts);
  const dm = await hidingDm(db, world);
  const beside = await hidingThread(db, world, besideTs);
  await putWords(db, world, thread, word, { threadTs: ts, besideTs });
  await putWords(db, world, dm, word);
  await putWords(db, world, beside, kept, {
    threadTs: besideTs,
    besideTs: "1710000003.000100",
  });

  const { hold } = objects;
  if (hold === undefined) throw new Error("the store places no holds");
  const put = async (key: string, body: Uint8Array) => {
    const written = await objects.putImmutable(key, body);
    if (written.outcome === "conflict" || written.version === undefined) {
      throw new Error(`${key} has no version`);
    }
    await hold(key, written.version);
  };
  const files = createPostgresMessageFiles(db);
  /** A file its person uploaded; what took it is the caller's to say. */
  const upload = async (text: string) => {
    const id = randomUUID().replaceAll("-", "");
    const body = Buffer.from(text);
    await files.add({
      id,
      workspaceId: world.workspaceId,
      userId: idOf(world.member),
      name: `${text}.csv`,
      bytes: body.byteLength,
      sha256: createHash("sha256").update(body).digest("hex"),
    });
    await put(`uploads/${world.workspaceId}/${id}`, body);
    return id;
  };
  const filesOf = async ({ sessionId }: HidingTopic, text: string) => {
    const body = Buffer.from(text);
    const own = `sessions/${sessionId}`;
    await put(`${own}/checkpoints/0000000001/a/files/0`, body);
    await put(`${own}/attachments/0.bin`, body);
    await put(`${own}/handed-files/0.bin`, body);
    await put(`session-archive/${sessionId}/1.jsonl.gz`, gzipSync(body));
    const id = await upload(text);
    await db
      .update(schema.messageFiles)
      .set({ sessionId, turnSequence: 1, position: 1, storedAt: new Date() })
      .where(eq(schema.messageFiles.id, id));
    await put(`${own}/message-files/${id}.bin`, body);
  };
  await filesOf(thread, word);
  await filesOf(dm, word);
  await filesOf(beside, kept);
  // Sent in the DM, and taken by no session.
  const [sent, inputId] = [await upload(word), randomUUID()];
  await db.execute(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
      requester_kind, requester_id, client_message_id, body, slack_mirror)
    VALUES (${inputId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${dm.topicId}::uuid,
      (SELECT coalesce(max(seq), 0) + 1 FROM conversation_inputs
        WHERE topic_id = ${dm.topicId}::uuid), 'user', ${idOf(world.member)},
      ${inputId}, ${word}, 'not_target')`);
  await db
    .update(schema.messageFiles)
    .set({ inputId, position: 1 })
    .where(eq(schema.messageFiles.id, sent));
  // Uploaded and never sent, which the checkpoint collection lets go of.
  await db
    .update(schema.messageFiles)
    .set({ createdAt: new Date(0) })
    .where(eq(schema.messageFiles.id, await upload(kept)));

  await movedModelCall(db, world, { ...objects, hold }, thread.sessionId);
  return { word, kept, delete: [thread.sessionId, dm.topicId] };
}

/** An old call of the session, in the object store as the archive job puts it. */
async function movedModelCall(
  db: Database,
  world: HidingWorld,
  objects: Parameters<typeof archiveModelCalls>[1],
  sessionId: string,
) {
  const endedAt = new Date(Date.now() - 40 * 24 * 60 * 60_000);
  await db.insert(schema.modelCallAddedDays).values({
    day: endedAt.toISOString().slice(0, 10),
    calls: 1,
    checked: true,
  });
  await db.insert(schema.modelCalls).values({
    exchangeId: randomUUID(),
    kind: "m1",
    workspaceId: world.workspaceId,
    sessionId,
    model: "model-a",
    endedAs: "succeeded",
    endedAt,
  });
  const { parts } = await archiveModelCalls(db, objects, {
    afterDays: 30,
    dryRun: false,
    unread: async () => undefined,
  });
  if (parts !== 1) throw new Error("the model call was not moved");
}

type Records = Parameters<typeof createPostgresConversationHiding>[1];

/** An owner hides each and books its deletion; seven days go by. */
export async function bookedByAnOwner(
  db: Database,
  world: HidingWorld,
  records: Records,
  ids: readonly string[],
): Promise<string[]> {
  const hiding = createPostgresConversationHiding(db, records);
  const act = () => actIn(world, world.admin);
  const [owner] = await db
    .select({ hash: schema.users.passwordHash })
    .from(schema.users)
    .where(eq(schema.users.id, idOf(world.admin)));
  const booked: string[] = [];
  for (const id of ids) {
    const hidden = await hiding.hide({
      ...act(),
      ref: { by: "id", id },
      reason: "sensitive",
      keep: [],
    });
    if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
    const { hiddenId } = hidden;
    const shown = await hiding.find({ ...act(), hiddenId });
    const { outcome } = await hiding.scheduleDeletion({
      ...act(),
      hiddenId,
      reason: "personal_data",
      sessionCount: shown?.conversation?.sessions.length ?? 0,
      proof: { kind: "password", passwordHash: owner?.hash ?? "" },
    });
    if (outcome !== "done") throw new Error(outcome);
    booked.push(hiddenId);
  }
  await db.execute(sql`
    UPDATE hidden_conversations
    SET delete_after = delete_after - interval '7 days'
    WHERE state = 'delete_scheduled'`);
  return booked;
}

/** The reconciler, the daily job, and the reconciler again. */
export async function carriedOut(
  db: Database,
  records: Records,
  purge: () => Promise<number>,
): Promise<void> {
  const step = () =>
    createPostgresConversationDeletion(db, records).run((error) => {
      throw error;
    });
  await step();
  const code = await purge();
  if (code !== 0) throw new Error(`the purge job exited ${code}`);
  await step();
}
