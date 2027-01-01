import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  type AnswerChannelsRead,
  MESSAGE_FILES_MAX,
  messageFileName,
  type SessionId,
} from "@werft-ai/contracts";
import { type ToldThread, withFoundBefore } from "../sessions/index.ts";
import type {
  HandedFile,
  MessageFileStore,
} from "../sessions/ports/message-files.ts";
import type { ToldChannels } from "../sessions/ports/session-unit-of-work.ts";
import type { ChannelReadStanding } from "./channel-read-gate.ts";
import type { SourceKey, StoredSourceSet } from "./source-sets.ts";
import { restingOn, type TalkAsk } from "./talk-told.ts";
import type { AuthorStanding, CarriedAuthors } from "./text-authors.ts";

/** What an earlier thread of a DM came to, for a thread opened after it. */
export type EarlierWork = {
  sessionId: SessionId;
  title: string | null;
  result: string;
  at: Date;
  /** All that its turns came from. */
  sources: SourceKey[];
  /** The messages that asked for it: with one deleted, its files go. */
  asked: SourceKey[];
  /** The folders of memory it is known to be made of. */
  folders: string[];
  /** Nothing it was given may be made of any other folder. */
  noOtherMemory: boolean;
  staysPrivate: boolean;
  closedToGuests: ToldChannels | null;
  foundBySearch: AnswerChannelsRead | null;
  /** What it handed over, each as it was last, the newest first. */
  files: (Pick<HandedFile, "path" | "bytes" | "object"> & {
    sha256: string;
    /** This thread, and those it has the very file from itself. */
    fromSessionIds: string[];
  })[];
};

/** Work that came to something, of which no more may be told. */
export type UntoldWork = { result: null; sources: SourceKey[] };

export interface EarlierWorkStore {
  /**
   * That of the DM's threads its person sees, the latest worked on first. One
   * hidden or deleted, or made of a deleted message, is not among them.
   */
  earlierWork(
    ask: Omit<TalkAsk, "sources">,
  ): Promise<(EarlierWork | UntoldWork)[]>;
  /** Whether a session the turn opens reads all these folders itself. */
  readsFolders(
    ask: Omit<TalkAsk, "sources">,
    sources: StoredSourceSet,
    standings: readonly AuthorStanding[],
    folders: readonly string[],
  ): Promise<boolean>;
  /** Keeps a file the new session will take its own copy of. */
  addFile: MessageFileStore["add"];
}

/** What a thread is given of the ones before it, and what it came from. */
type ToldWork = {
  /** What each came to, for `earlierWorkText`. */
  earlier: ToldThread[];
  /** Whether there was more, which it may not be told of. */
  leftOut: boolean;
  asked: SourceKey[];
  /** The folders of memory it is made of. */
  folders: string[];
  sources: StoredSourceSet | null;
  staysPrivate: boolean;
  closedToGuests?: ToldChannels;
  foundBySearch?: AnswerChannelsRead;
  fileIds: string[];
};

/**
 * The work of earlier threads that one opened now may be told of: all it came
 * from fits among `ask.sources`, and the thread reads for itself the memory
 * it was made of. Where what the turn held may not be told (`reads` closed),
 * only work known to be made of no memory but that, and of no other channel.
 */
export async function toldEarlierWork(
  deps: { earlier: EarlierWorkStore; carriedAuthors: CarriedAuthors },
  ask: TalkAsk & { reads: ChannelReadStanding; fileCount: number },
): Promise<ToldWork> {
  const { reads } = ask;
  const told: EarlierWork[] = [];
  let leftOut = false;
  let { sources } = ask;
  for (const work of await deps.earlier.earlierWork(ask)) {
    if (
      work.result === null ||
      (!reads.open &&
        (!work.noOtherMemory ||
          work.staysPrivate ||
          work.closedToGuests !== null))
    ) {
      leftOut = true;
      continue;
    }
    const with_ = restingOn(sources, work.sources);
    if (
      with_ === null ||
      !(await deps.earlier.readsFolders(
        ask,
        with_,
        await deps.carriedAuthors(ask, with_),
        work.folders,
      ))
    ) {
      leftOut = true;
      continue;
    }
    sources = with_;
    told.push(work);
  }

  const names = new Set<string>();
  const fileIds: string[] = [];
  const earlier: ToldWork["earlier"] = [];
  for (const work of told) {
    const files: NonNullable<ToldThread["files"]>[number][] = [];
    for (const file of work.files) {
      const { path, bytes, sha256, object, fromSessionIds } = file;
      const name = messageFileName(basename(path));
      if (
        name === null ||
        names.has(name) ||
        ask.fileCount + fileIds.length >= MESSAGE_FILES_MAX
      ) {
        continue;
      }
      const id = randomUUID().replaceAll("-", "");
      await deps.earlier.addFile({
        id,
        workspaceId: ask.workspaceId,
        userId: ask.requesterUserId,
        name,
        bytes,
        sha256,
        from: object,
        fromSessionIds,
      });
      names.add(name);
      files.push({ name, from_session_ids: fromSessionIds });
      fileIds.push(id);
    }
    const at = work.at.toISOString().slice(0, 16).replace("T", " ");
    earlier.push({
      session_id: work.sessionId,
      text: `${at} ${work.title ?? "(a thread with no name)"}\nResult: ${work.result}`,
      ...(files.length > 0 && { files }),
    });
  }

  const closed = told.flatMap(({ closedToGuests }) => closedToGuests ?? []);
  const channels = closed.map((each) => each.channels);
  const found = told.reduce<AnswerChannelsRead | null>(
    (all, work) => withFoundBefore(all, work.foundBySearch),
    reads.open ? reads.found : null,
  );
  return {
    earlier,
    leftOut,
    asked: told.flatMap(({ asked }) => asked),
    folders: [...new Set(told.flatMap(({ folders }) => folders))],
    sources,
    staysPrivate: told.some(({ staysPrivate }) => staysPrivate),
    ...(closed.length > 0 && {
      closedToGuests: {
        channels:
          channels.includes(null) || reads.channels === null
            ? null
            : [
                ...new Set([
                  ...(reads.elsewhere ? reads.channels : []),
                  ...channels.flatMap((each) => each ?? []),
                ]),
              ],
      },
    }),
    ...(found && { foundBySearch: found }),
    fileIds,
  };
}
