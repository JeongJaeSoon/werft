import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import {
  type MessageFile,
  messageFileName,
  TURN_FILE_MAX_BYTES,
} from "@werft-ai/contracts";
import type { CheckpointObjectStore } from "@werft-ai/runtime-core";
import {
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  MESSAGE_FILES_OBJECT_DIRECTORY,
  sessionObjectPrefix,
  UPLOADS_OBJECT_PREFIX,
  type WithheldFilesReader,
} from "../checkpoints/index.ts";
import { createSpoolDirectories, spoolBody } from "../disk-spool.ts";
import type { CompanyFileCheck } from "../secrets/index.ts";
import { checkedBody } from "./checked-body.ts";
import type {
  HandedFileReader,
  MessageFileOwner,
  MessageFileStore,
  StoredMessageFile,
} from "./ports/message-files.ts";
import type { SessionService } from "./session-service.ts";

const uploadKey = (file: { workspaceId: string; id: string }) =>
  `${UPLOADS_OBJECT_PREFIX}${file.workspaceId}/${file.id}`;

type Objects = Pick<CheckpointObjectStore, "putImmutable" | "stream">;

/**
 * Has the session's own prefix, the only one its worker reads, hold the file,
 * and says where. The upload is let go of by the next collection.
 */
export async function keepMessageFile(
  deps: { store: Pick<MessageFileStore, "markStored">; objects: Objects },
  sessionId: string,
  file: StoredMessageFile,
): Promise<string> {
  const key = sessionCopyKey(sessionId, file);
  if (file.stored) return key;
  await copyObject(deps.objects, file, uploadKey(file), key);
  await deps.store.markStored(file.id);
  return key;
}

const sessionCopyKey = (sessionId: string, { id }: { id: string }) =>
  `${sessionObjectPrefix(sessionId)}${MESSAGE_FILES_OBJECT_DIRECTORY}/${id}.bin`;

async function copyObject(
  objects: Objects,
  file: { bytes: number; sha256: string },
  from: string,
  to: string,
): Promise<void> {
  const put = await objects.putImmutable(to, {
    bytes: file.bytes,
    sha256: file.sha256,
    async *open() {
      const upload = await objects.stream(from);
      if (upload === undefined) throw new Error("an upload is not in store");
      yield* upload;
    },
  });
  if (put.outcome === "conflict") {
    throw new Error("another file is stored under an upload's name");
  }
}

/**
 * Files of a person's message as another session can take them. A file is one
 * session's at most: one a session has goes as a new upload of its own.
 */
export async function messageFilesAgain(
  deps: { store: Pick<MessageFileStore, "add" | "ofOwner">; objects: Objects },
  owner: MessageFileOwner,
  ids: readonly string[],
): Promise<string[]> {
  const again: string[] = [];
  for (const file of await deps.store.ofOwner(owner, ids)) {
    const { sessionId, stored, ...sent } = file;
    if (sessionId === null) {
      again.push(file.id);
      continue;
    }
    const copy = { ...sent, ...owner, id: randomUUID().replaceAll("-", "") };
    await deps.store.add(copy);
    await copyObject(
      deps.objects,
      file,
      stored ? sessionCopyKey(sessionId, file) : uploadKey(file),
      uploadKey(copy),
    );
    again.push(copy.id);
  }
  return again;
}

/** The store's chunks hold only until the next; an answer queues them. */
async function* copied(body: AsyncIterable<Uint8Array>) {
  for await (const chunk of body) yield chunk.slice();
}

const tooLarge = () =>
  new SessionServiceError(
    "PAYLOAD_TOO_LARGE",
    `A file is ${TURN_FILE_MAX_BYTES / (1024 * 1024)} MB at most`,
  );

/**
 * Files people send with their messages in the console, and those a session
 * gives back: its messages' own and what its agent handed over. Whoever may
 * read the session may read them, and is refused as `getSession` refuses.
 */
export function createMessageFileService(deps: {
  sessions: Pick<SessionService, "getSession">;
  store: MessageFileStore;
  handed: HandedFileReader;
  withheld: WithheldFilesReader;
  objects: Objects;
  /** A directory on a disk with room for a few files. */
  tempRoot: string;
  /** Of what an agent handed over. Absent, it is given whatever it holds. */
  checkFile?: CompanyFileCheck;
  maxBytes?: number;
}) {
  const { store, objects } = deps;
  const maxBytes = deps.maxBytes ?? TURN_FILE_MAX_BYTES;
  const withDirectory = createSpoolDirectories(deps.tempRoot, "message-file");

  return {
    /** Refuses before a byte is read, with what is known by then. */
    uploader(
      actor: Caller,
      file: { name: string; bytes: number | null },
    ): (body: AsyncIterable<Uint8Array>) => Promise<MessageFile> {
      const user = consoleUserOf(actor);
      if (user === null) {
        throw consoleSessionRequired(
          "Only a person signed in to the console uploads a file",
        );
      }
      const name = messageFileName(file.name);
      if (name === null) {
        throw new SessionServiceError("BAD_REQUEST", "The file needs a name");
      }
      if (file.bytes !== null && file.bytes > maxBytes) throw tooLarge();
      return (body) =>
        withDirectory(async (directory) => {
          const path = join(directory, "file");
          const hash = createHash("sha256");
          let bytes = 0;
          // One past the limit is read on to its end, and no more of it kept.
          const counted = async function* () {
            for await (const chunk of body) {
              bytes += chunk.byteLength;
              if (bytes > maxBytes) continue;
              hash.update(chunk);
              yield chunk;
            }
          };
          const fits = await spoolBody(counted(), { directory, path });
          if (bytes > maxBytes) throw tooLarge();
          if (!fits) {
            throw new SessionServiceError(
              "BACKEND_UNAVAILABLE",
              "The server has no room for the file now; try again",
              { afterSeconds: 10 },
            );
          }
          const added = {
            id: randomUUID().replaceAll("-", ""),
            workspaceId: actor.ownerId,
            userId: user.id,
            name,
            bytes,
            sha256: hash.digest("hex"),
          };
          await store.add(added);
          const put = await objects.putImmutable(uploadKey(added), {
            bytes,
            sha256: added.sha256,
            open: () => createReadStream(path),
          });
          if (put.outcome !== "created") {
            throw new Error("an upload's name was taken already");
          }
          return { id: added.id, name, bytes };
        });
    },

    async open(
      actor: Caller,
      sessionId: string,
      fileId: string,
    ): Promise<{
      path: string;
      bytes: number;
      body: AsyncIterable<Uint8Array>;
    }> {
      await deps.sessions.getSession(actor, sessionId);
      const sent = await store.ofSession(sessionId, fileId);
      const handed =
        sent === null ? await deps.handed.handed(sessionId, fileId) : null;
      const turn = (sent ?? handed)?.turn;
      if (turn === undefined) throw NOT_FOUND();
      const withheld = await deps.withheld.withheldFiles(sessionId);
      if (
        (handed === null
          ? withheld.message(turn)
          : (withheld.turn(turn) ?? withheld.output(handed.path, { turn }))) !==
        null
      ) {
        throw NOT_FOUND();
      }
      const file =
        sent === null
          ? handed
          : {
              path: sent.name,
              bytes: sent.bytes,
              object: {
                key: await keepMessageFile(deps, sessionId, sent),
                version: null,
              },
            };
      const body =
        file &&
        (await objects.stream(
          file.object.key,
          file.object.version ?? undefined,
        ));
      if (!file || !body) throw NOT_FOUND();
      const { path, bytes } = file;
      return {
        path,
        bytes,
        body: copied(
          await checkedBody(sent === null ? deps.checkFile : undefined, {
            sessionId,
            path,
            bytes,
            body,
          }),
        ),
      };
    },
  };
}

export type MessageFileService = ReturnType<typeof createMessageFileService>;
