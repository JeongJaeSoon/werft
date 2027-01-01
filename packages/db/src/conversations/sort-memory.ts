import { MEMORY_INDEX_FILE } from "@werft-ai/contracts";
import {
  folderKeptFromGuests,
  type MemoryAudience,
  type MemoryFolderKey,
  memoryFolderKeyText,
  memoryFoldersFor,
  type SessionPlaceReaders,
  sourceSetOf,
} from "@werft-ai/platform";
import { and, eq, isNotNull, ne, type SQL, sql } from "drizzle-orm";
import { maybeOncePrivate } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import {
  folderOfDocument,
  type MemoryReaders,
  putInFolder,
} from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  conversationInputs,
  conversations,
  memoryDocuments,
  memoryRevisions,
  sessions,
} from "../schema.ts";
import {
  conversationAudiences,
  goesOnFromUpdate,
  outsiderBefore,
  sessionAudiences,
} from "../sessions/index.ts";

type Agent = { workspaceId: string; agentId: string };

/** Where something was learned: a folder, or null when no one folder says. */
type Place = MemoryFolderKey | null;

/**
 * The folder those readers' own memories go to. A channel with someone from
 * outside in it has none here: when they came is not known, so what was
 * learned there before may not be theirs.
 */
function placeOf(audiences: readonly MemoryAudience[]): Place {
  const { write } = memoryFoldersFor(audiences);
  return write?.kind === "shared_channel" ? null : write;
}

/**
 * Puts each file from before an agent's memory had folders in the one it was
 * learned in, when every revision and every message it came from say the same
 * one. Any other stays where it is: in no folder, read by no session, and
 * listed for those who manage the agent. Only which folder a file is in is
 * written, never its text, path or state, and a release from before the
 * folders reads it as it did. Run again, it looks at what is still in none.
 *
 * The index an agent wrote (`MEMORY.md`) names files of every place, so it is
 * never put in one.
 */
export async function sortMemory(
  db: Database,
  readers: MemoryReaders,
  slack?: SessionPlaceReaders,
): Promise<{ sorted: number; left: number }> {
  const files = await db
    .select({
      id: memoryDocuments.id,
      workspaceId: memoryDocuments.workspaceId,
      agentId: sql<string>`${memoryDocuments.agentId}`,
    })
    .from(memoryDocuments)
    .where(
      and(
        eq(memoryDocuments.scope, "agent"),
        eq(memoryDocuments.state, "active"),
        isNotNull(memoryDocuments.agentId),
        ne(memoryDocuments.path, MEMORY_INDEX_FILE),
        sql`${folderOfDocument()} IS NULL`,
      ),
    )
    .orderBy(memoryDocuments.agentId, memoryDocuments.id);
  // Many files are of one session or channel: each is judged once.
  const placed = new Map<string, Promise<Place>>();
  const once = (key: string, place: () => Promise<Place>) => {
    const found = placed.get(key) ?? place();
    placed.set(key, found);
    return found;
  };
  let sorted = 0;
  for (const { id, ...agent } of files) {
    const { place, last } = await learnedIn(id, agent);
    if (place !== null && (await putInFolder(db, agent, id, place, last))) {
      sorted += 1;
    }
  }
  return { sorted, left: files.length - sorted };

  /** The one place all of the file is from, and its last revision. */
  async function learnedIn(id: string, agent: Agent) {
    const revisions = await db
      .select({
        revision: memoryRevisions.revision,
        sessionId: memoryRevisions.authorSessionId,
        system: memoryRevisions.authorSystem,
        revertedTo: memoryRevisions.revertedTo,
        sources: memoryRevisions.sources,
      })
      .from(memoryRevisions)
      .where(eq(memoryRevisions.documentId, id));
    const last = Math.max(0, ...revisions.map(({ revision }) => revision));
    const found = new Map<string, MemoryFolderKey>();
    // Whether a direct message is among the sources. Its channel says not
    // whose it is; the session that read it does.
    let direct = false;
    for (const { sessionId, system, revertedTo, sources } of revisions) {
      const set = sourceSetOf(sources);
      const keys = [...set.direct, ...set.inherited];
      // Past what is listed, or of no shape this reads.
      if (set.overflow || (sources !== null && keys.length === 0)) {
        return { place: null, last };
      }
      const from: (() => Promise<Place>)[] = [];
      for (const { inputId, place } of keys) {
        if (place === null) from.push(() => ofInput(agent, inputId));
        else if (place.channelId.startsWith("D")) direct = true;
        else from.push(() => ofChannel(agent, place));
      }
      // A person who brought an earlier revision back, and Werft taking lines
      // out, added nothing: the other revisions say where the text is from.
      if (sessionId !== null) from.unshift(() => ofSession(agent, sessionId));
      else if (!system && revertedTo === null) return { place: null, last };
      for (const read of from) {
        const place = await read();
        if (place === null) return { place: null, last };
        found.set(memoryFolderKeyText(place), place);
        if (found.size > 1) return { place: null, last };
      }
    }
    const [place = null] = found.values();
    return { place: direct && place?.kind !== "person" ? null : place, last };
  }

  function ofSession(agent: Agent, sessionId: string): Promise<Place> {
    return once(`session:${agent.agentId}:${sessionId}`, async () => {
      const [session] = await db
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.id, sessionId),
            eq(sessions.workspaceId, agent.workspaceId),
            eq(agentIdOfRelease(sessions.agentReleaseId), agent.agentId),
          ),
        );
      // Gone, begun with another session's transcript, or one that took in
      // the words of someone from outside.
      if (
        session === undefined ||
        session.forkedFromSessionId !== null ||
        (await outsiderBefore(db, sessionId, null, "for_memory"))
      ) {
        return null;
      }
      await slack?.settle({ sessionId });
      const { audiences } = await sessionAudiences(db, session, agent, readers);
      return folderKeptFromGuests(
        placeOf(audiences),
        await goesOnFromUpdate(db, sessionId),
      );
    });
  }

  async function ofConversation(
    agent: Agent,
    where: SQL | undefined,
  ): Promise<Place> {
    const [conversation] = await db
      .select({
        id: conversations.id,
        // A channel with a session that may be from when it was private: what
        // was said in it then was its members' alone, and a source does not
        // say when.
        wasPrivate: sql<boolean>`EXISTS (SELECT 1 FROM sessions s
          WHERE s.parent_conversation_id = conversations.id
            AND ${maybeOncePrivate(sql`s`)})`,
      })
      .from(conversations)
      .where(and(eq(conversations.agentId, agent.agentId), where));
    if (conversation === undefined) return null;
    await slack?.settle({
      agentId: agent.agentId,
      parentConversationId: conversation.id,
    });
    const place = placeOf(
      await conversationAudiences(db, conversation.id, agent, readers),
    );
    return conversation.wasPrivate && place?.kind === "everyone" ? null : place;
  }

  function ofChannel(
    agent: Agent,
    { teamId, channelId }: { teamId: string; channelId: string },
  ): Promise<Place> {
    return once(`channel:${agent.agentId}:${teamId}:${channelId}`, () =>
      ofConversation(
        agent,
        and(
          eq(conversations.teamId, teamId),
          eq(conversations.channelId, channelId),
        ),
      ),
    );
  }

  function ofInput(agent: Agent, inputId: string | null): Promise<Place> {
    return once(`input:${agent.agentId}:${inputId}`, () =>
      ofConversation(
        agent,
        sql`${conversations.id} = (SELECT t.conversation_id
          FROM ${conversationInputs} i
          JOIN conversation_topics t ON t.id = i.topic_id
          WHERE i.id = ${inputId}::uuid)`,
      ),
    );
  }
}
