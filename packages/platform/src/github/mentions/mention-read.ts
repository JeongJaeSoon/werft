import { type Polling, startPolling } from "../../polling.ts";
import {
  GitHubCallError,
  type GitHubConversationReadGate,
  GitHubGateError,
  type GitHubMentionGate,
  GitHubUnavailableError,
} from "../ports/github-gate.ts";
import {
  GITHUB_WORDS_SOURCES,
  type GitHubMentionApi,
  type GitHubWords,
  type GitHubWordsSource,
} from "../ports/github-mention-api.ts";
import type {
  GitHubMentionStore,
  MentionItem,
  MentionReading,
  NamedAgent,
} from "../ports/github-mention-store.ts";
import { isCall, writtenBy } from "./mention-calls.ts";

/** How often a repository is looked at with no webhook to tell of it. */
export const MENTION_READ_EVERY_MS = 60_000;
/** The same where GitHub's webhook tells of what is written. */
export const MENTION_CHECK_EVERY_MS = 10 * 60_000;
const PASS_EVERY_MS = 5_000;
const PLACES_EVERY_MS = 60_000;
const READS_AT_ONCE = 5;
/** A change GitHub lists late is still among the ones read next time. */
const READ_AGAIN_FROM_MS = 30_000;

type Gate = GitHubMentionGate &
  Pick<GitHubConversationReadGate, "conversationRepositories">;
type Logger = {
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

/** The agents that may work on each repository of a workspace now. */
export async function agentsByRepository(
  gate: Pick<GitHubConversationReadGate, "conversationRepositories">,
  workspaceId: string,
  agents: readonly NamedAgent[],
): Promise<Map<string, NamedAgent[]>> {
  const by = new Map<string, NamedAgent[]>();
  for (const agent of agents) {
    const { repositories } = await gate
      .conversationRepositories({ workspaceId, agentId: agent.id })
      .catch((error: unknown) => {
        if (
          error instanceof GitHubGateError ||
          error instanceof GitHubUnavailableError
        ) {
          return { repositories: [] };
        }
        throw error;
      });
    for (const { id } of repositories) {
      by.set(id, [...(by.get(id) ?? []), agent]);
    }
  }
  return by;
}

/**
 * Finds the texts that call the App in the repositories agents work on. A
 * webhook only has one read sooner: what is taken in is what GitHub answers
 * here, so both see the same text and neither takes what the other did.
 */
export function createMentionReads(deps: {
  store: GitHubMentionStore;
  gate: Gate;
  /** Something was taken in, to be worked on now. */
  found(): void;
  logger: Logger;
  now?: () => Date;
}) {
  const { store, gate, logger } = deps;
  const now = deps.now ?? (() => new Date());
  let placesAt = 0;
  /** Old texts found not to be calls, by when each was changed last. */
  const passedOver = new Map<string, number>();

  async function follow(): Promise<void> {
    const places: { workspaceId: string; repositoryId: string }[] = [];
    for (const { workspaceId, agents } of await store.callable()) {
      const by = await agentsByRepository(gate, workspaceId, agents);
      for (const repositoryId of by.keys()) {
        places.push({ workspaceId, repositoryId });
      }
    }
    await store.follow(places);
  }

  /** Whether an old text its writer edited since calls the App only now. */
  async function calledSince(
    api: GitHubMentionApi,
    words: GitHubWords,
    startedAt: Date,
  ): Promise<boolean> {
    if (words.createdAt >= startedAt) return true;
    if (passedOver.get(words.nodeId) === +words.updatedAt) return false;
    const written = await writtenBy(api, words);
    if (written.by === "writer" && written.at >= startedAt) return true;
    if (passedOver.size >= 10_000) passedOver.clear();
    passedOver.set(words.nodeId, +words.updatedAt);
    return false;
  }

  async function readList(
    source: GitHubWordsSource,
    reading: MentionReading,
    api: GitHubMentionApi,
    slug: string,
  ): Promise<{ since: Date; taken: number }> {
    const { workspaceId, repositoryId, startedAt } = reading;
    const since = reading.since[source];
    let githubRepositoryId: number | undefined;
    let last = since;
    let taken = 0;
    for (let page = 1; ; page += 1) {
      const { words: listed, more } = await api.listChangedWords(
        source,
        since,
        page,
      );
      for (const words of listed) {
        const { author, updatedAt, number } = words;
        if (updatedAt > last) last = updatedAt;
        if (author === null || words.byThisApp || author.isBot) continue;
        githubRepositoryId ??= (await api.getRepository()).id;
        const item: MentionItem = {
          workspaceId,
          repositoryId,
          githubRepositoryId,
          number,
        };
        if (!(await isCall({ api, store }, item, words, slug))) continue;
        if (!(await calledSince(api, words, startedAt))) continue;
        const place = { ...item, source, commentId: words.id };
        if (await store.take(place, author)) taken += 1;
      }
      if (!more) break;
    }
    return {
      since: new Date(Math.max(+since, +last - READ_AGAIN_FROM_MS)),
      taken,
    };
  }

  async function readOne(reading: MentionReading): Promise<void> {
    const at = now().getTime();
    const later = (ms: number) => new Date(at + ms);
    try {
      const work = await gate.mentionWork(reading, async () => {});
      const app = work && (await store.appOf(work.connectionId));
      // One App in two workspaces would have two agents answer one comment.
      if (work === null || app?.workspaceId !== reading.workspaceId) {
        await store.readDone(reading, later(MENTION_CHECK_EVERY_MS));
        return;
      }
      const since = { ...reading.since };
      let taken = 0;
      for (const source of GITHUB_WORDS_SOURCES) {
        const read = await readList(source, reading, work.api, app.slug);
        since[source] = read.since;
        taken += read.taken;
      }
      await store.readDone(
        reading,
        later(
          reading.signalled ? MENTION_CHECK_EVERY_MS : MENTION_READ_EVERY_MS,
        ),
        { since, slug: app.slug },
      );
      if (taken > 0) deps.found();
    } catch (error) {
      const retryAt = error instanceof GitHubCallError ? error.retryAt : null;
      await store.readDone(
        reading,
        new Date(Math.max(+later(MENTION_READ_EVERY_MS), +(retryAt ?? 0))),
      );
      logger.warn("Comments that call an agent were not read", {
        workspace_id: reading.workspaceId,
        repository_id: reading.repositoryId,
        error: error instanceof Error ? error.name : "error",
      });
    }
  }

  async function runOnce(stopped: () => boolean = () => false): Promise<void> {
    if (now().getTime() - placesAt >= PLACES_EVERY_MS) {
      await follow();
      placesAt = now().getTime();
    }
    while (!stopped()) {
      const due = await store.readsDue(READS_AT_ONCE);
      if (due.length === 0) return;
      await Promise.all(due.map(readOne));
    }
  }

  return {
    runOnce,
    start: (): Polling & { wake(): void } =>
      startPolling(PASS_EVERY_MS, runOnce, (error) =>
        logger.warn("The pass over comments that call an agent failed", {
          error: String(error),
        }),
      ),
  };
}
