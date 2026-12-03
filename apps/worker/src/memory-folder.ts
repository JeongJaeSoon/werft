import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import {
  MEMORY_FOLDER_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_HARVEST_PATH_MAX_LENGTH,
  MEMORY_HARVEST_UNREAD_MAX_FILES,
  type MemoryAccess,
  type MemoryFilesRequest,
  type MemoryHarvestRequest,
  type MemoryHarvestResponse,
  memoryPathSchema,
  REQUEST_BODY_MAX_BYTES,
  TURN_INPUT_WAIT_PARKED_REASON,
} from "@werft-ai/contracts";
import type { WorkerGatewayClient } from "@werft-ai/runtime-core";

/** A file of the folder; `revision` is the server's, when it has one. */
export type MemoryFolderFile = {
  path: string;
  body: string;
  revision?: number;
};

/**
 * A file a turn left other than the folder was laid out: its bytes now (null
 * when it is gone), and the revision the folder's copy came from (null for a
 * file the folder did not have).
 */
export type MemoryChange = {
  path: string;
  baseRevision: number | null;
  body: Buffer | null;
};

type HarvestScope = Omit<MemoryHarvestRequest, "files" | "unread">;
type HarvestResults = Extract<
  MemoryHarvestResponse,
  { files: unknown }
>["files"];

/** Where an agent's memory folder sits under the engine's HOME. */
export function memoryFolderPath(home: string): string {
  return join(home, ".memory");
}

/**
 * Whether a turn that ended so hands its changes in: one that reached its
 * own end, or was parked waiting for a person. Any other end leaves what it
 * wrote behind, as a turn that might not write does.
 */
export function harvestsTurn(turn: {
  status: string;
  reason: string | null;
}): boolean {
  return (
    turn.status === "completed" ||
    (turn.status === "interrupted" &&
      turn.reason === TURN_INPUT_WAIT_PARKED_REASON)
  );
}

/**
 * The requests that hand a turn's changes in, each within what one request
 * may carry. A turn that wrote more than the folder holds hands no body in,
 * and a file too large for a request never does: such a file is named by its
 * path, size and hash, for the server's record of what it did not take. A
 * path longer than a request names is not handed in at all.
 */
export function harvestCalls(
  scope: HarvestScope,
  changes: readonly MemoryChange[],
): MemoryHarvestRequest[] {
  const named = changes.filter(
    (change) => change.path.length <= MEMORY_HARVEST_PATH_MAX_LENGTH,
  );
  const written = named.filter((change) => change.body !== null);
  const bytes = written.reduce(
    (sum, change) => sum + (change.body?.length ?? 0),
    0,
  );
  const tooMuch =
    written.length > MEMORY_FOLDER_MAX_FILES
      ? "file_count"
      : bytes > MEMORY_FOLDER_MAX_BYTES
        ? "folder_size"
        : null;
  const sized = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const empty = sized({ ...scope, files: [], unread: [] });
  const calls: MemoryHarvestRequest[] = [];
  let call: MemoryHarvestRequest = { ...scope, files: [], unread: [] };
  let used = empty;
  // Nothing of a turn that wrote too much is taken, its deletions neither.
  for (const change of tooMuch === null
    ? named
    : written.slice(0, MEMORY_HARVEST_UNREAD_MAX_FILES)) {
    const file = {
      path: change.path,
      base_revision: change.baseRevision,
      body: change.body?.toString("utf8") ?? null,
    };
    // One byte more for the comma before it.
    const reason: MemoryHarvestRequest["unread"][number]["reason"] | null =
      tooMuch ??
      (empty + sized(file) + 1 > REQUEST_BODY_MAX_BYTES ? "size" : null);
    const unread = reason !== null && {
      path: change.path,
      bytes: change.body?.length ?? 0,
      body_sha256: createHash("sha256")
        .update(change.body ?? "")
        .digest("hex"),
      reason,
    };
    const adds = sized(unread || file) + 1;
    if (
      used + adds > REQUEST_BODY_MAX_BYTES ||
      call.files.length === MEMORY_FOLDER_MAX_FILES
    ) {
      calls.push(call);
      call = { ...scope, files: [], unread: [] };
      used = empty;
    }
    if (unread) call.unread.push(unread);
    else call.files.push(file);
    used += adds;
  }
  if (call.files.length + call.unread.length > 0) calls.push(call);
  return calls;
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Nothing there, or a file where a directory above it would be.
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Every directory and file under `root`, itself first; links are not followed. */
function tree(root: string): { path: string; directory: boolean }[] {
  const info = lstatOrNull(root);
  if (info === null || info.isSymbolicLink()) return [];
  if (!info.isDirectory()) return [{ path: root, directory: false }];
  // A closed directory cannot be listed by a path under it being opened.
  chmodSync(root, 0o700);
  return [
    { path: root, directory: true },
    ...readdirSync(root).flatMap((name) => tree(join(root, name))),
  ];
}

/** Opens the folder under `home` to writes, so that it can be written or removed. */
export function openMemoryFolder(home: string): void {
  for (const entry of tree(memoryFolderPath(home))) {
    chmodSync(entry.path, entry.directory ? 0o700 : 0o600);
  }
}

/**
 * The agent's memory folder as the engine sees it, under the engine's HOME
 * and so outside the workspace and the transcripts a checkpoint carries. It
 * is laid out from what the server handed over and closed: a turn writes it
 * only when the server judged that turn may, and after every turn it is laid
 * out again from what the server has taken, so nothing else a turn left
 * stays.
 *
 * Closing is the mode bits of every directory and file: the engine writes a
 * file by a temporary one beside it and, failing that, in place, so either
 * bit alone leaves a way in. The engine runs as this process's user, so the
 * bits only tell it no; what is kept is decided by the server.
 */
export class MemoryFolder {
  readonly path: string;
  private readonly files = new Map<
    string,
    { body: string; revision: number | null }
  >();

  constructor(
    private readonly home: string,
    files: readonly MemoryFolderFile[],
  ) {
    this.path = memoryFolderPath(home);
    for (const file of files) {
      this.files.set(file.path, {
        body: file.body,
        revision: file.revision ?? null,
      });
    }
  }

  /** Lays the files out afresh and closes the folder. */
  layOut(): void {
    // Whatever stands there goes, a link included: it is removed, never
    // followed, so the files land in a directory of this worker's own.
    openMemoryFolder(this.home);
    rmSync(this.path, { recursive: true, force: true });
    mkdirSync(this.path, { mode: 0o700 });
    const root = realpathSync(this.path);
    if (!root.startsWith(`${realpathSync(this.home)}${sep}`)) {
      throw new Error(`${this.path} resolves outside ${this.home}`);
    }
    for (const [path, file] of this.files) {
      const target = join(root, memoryPathSchema.parse(path));
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.body, { flag: "wx", mode: 0o600 });
    }
    this.close();
  }

  /** Opens the folder to a turn that may write it; closed for any other. */
  turnStarts(access: MemoryAccess | undefined): void {
    if (access === "read_write") openMemoryFolder(this.home);
    else this.close();
  }

  /**
   * What stands in the folder other than it was laid out. Only a regular
   * file named `.md` is a memory file: a link is never followed, so no
   * other file's content is handed in under a memory file's name.
   */
  changes(): MemoryChange[] {
    const found = new Map<string, Buffer>();
    const walk = (directory: string, prefix: string): void => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        const info = lstatSync(path);
        if (info.isDirectory()) walk(path, `${prefix}${name}/`);
        else if (info.isFile() && name.endsWith(".md")) {
          found.set(`${prefix}${name}`, readFileSync(path));
        }
      }
    };
    const root = lstatOrNull(this.path);
    if (root?.isDirectory() === true) walk(this.path, "");
    const changes: MemoryChange[] = [];
    for (const [path, body] of found) {
      const had = this.files.get(path);
      if (had === undefined || !body.equals(Buffer.from(had.body))) {
        changes.push({ path, baseRevision: had?.revision ?? null, body });
      }
    }
    for (const [path, had] of this.files) {
      if (!found.has(path)) {
        changes.push({ path, baseRevision: had.revision, body: null });
      }
    }
    return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /**
   * Keeps of `changes` what the server's answer took, and lays the folder
   * out so: a file it held back or refused, or did not answer for, is as
   * the folder last had it, and gone when the folder had none.
   */
  taken(changes: readonly MemoryChange[], results: HarvestResults): void {
    const answers = new Map(results.map((result) => [result.path, result]));
    for (const change of changes) {
      const answer = answers.get(change.path);
      if (answer?.outcome === "deleted") this.files.delete(change.path);
      else if (answer?.outcome === "accepted" && change.body !== null) {
        this.files.set(change.path, {
          // The index file comes back merged with another session's lines.
          body: answer.body ?? change.body.toString("utf8"),
          revision: answer.revision,
        });
      } else if (answer?.outcome === "unchanged") {
        // The server's copy is already what the turn left.
        if (change.body === null) this.files.delete(change.path);
        else {
          this.files.set(change.path, {
            body: change.body.toString("utf8"),
            revision: change.baseRevision,
          });
        }
      }
    }
    this.layOut();
  }

  /** Back to what the server last handed over or took, whatever a turn left. */
  turnEnded(): void {
    this.layOut();
  }

  private close(): void {
    // Children first: `tree` opened each directory to list it.
    for (const entry of tree(this.path).reverse()) {
      chmodSync(entry.path, entry.directory ? 0o555 : 0o444);
    }
  }
}

/**
 * What a harvest came to. The counts are for the worker's log, which never
 * names a path or a body; `notice` is what the next turn's input starts
 * with, when another session changed lines this one changed too.
 */
export type MemoryHarvested = {
  changed: number;
  taken: number;
  unread: number;
  notice?: string;
};

const NOTICE_MAX_LINES = 20;
const NOTICE_LINE_MAX_LENGTH = 200;

/**
 * The line a turn's input starts with after a harvest merged this session's
 * file with another session's and both had changed the same lines: both
 * versions are in the file, and nothing else tells the engine so.
 */
export function unmergedInputLine(
  files: readonly { path: string; lines: readonly string[] }[],
): string | undefined {
  const named = files.flatMap((file) =>
    file.lines.map(
      (line) =>
        `${file.path}: ${line.length > NOTICE_LINE_MAX_LENGTH ? `${line.slice(0, NOTICE_LINE_MAX_LENGTH)}...` : line}`,
    ),
  );
  if (named.length === 0) return undefined;
  const more = named.length - NOTICE_MAX_LINES;
  return [
    "Another session changed lines of your memory files that you changed too. Both versions were kept: the other session's stay where they were, and yours were added at the end of the file. Read these files again and settle the lines when a turn lets you write memory:",
    ...named.slice(0, NOTICE_MAX_LINES).map((line) => `- ${line}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/**
 * The folder of the one session this worker runs, for its host: fetched and
 * laid out once, before the engine starts; after each turn, either what the
 * turn changed is handed in and the folder left as the server took it, or
 * the folder is put back.
 */
export function sessionMemoryFolder(
  home: string,
  gateway: Pick<WorkerGatewayClient, "memoryFiles" | "memoryHarvest">,
) {
  let folder: MemoryFolder | undefined;
  // The harvest the folder waits on, and how far it came: asked again, it
  // goes on from the first request not answered, and an answer that comes
  // after the host stopped waiting changes nothing.
  let open:
    | {
        changes: MemoryChange[];
        calls: MemoryHarvestRequest[];
        unread: number;
        answered: HarvestResults;
      }
    | undefined;
  return {
    /** Lays out what the server hands over; answers where the engine keeps its memory. */
    async mount(scope: MemoryFilesRequest): Promise<string> {
      if (gateway.memoryFiles === undefined) {
        throw new Error("This worker's gateway hands out no memory folder");
      }
      const { files } = await gateway.memoryFiles(scope);
      folder = new MemoryFolder(home, files);
      folder.layOut();
      return folder.path;
    },
    turnStarts: (access: MemoryAccess | undefined) =>
      folder?.turnStarts(access),
    /**
     * Hands in what the turn changed and leaves the folder as the server
     * took it. Throws when a request fails or the server refuses the turn;
     * the host then asks again or ends the turn's memory with `turnEnded`.
     */
    async harvest(scope: HarvestScope): Promise<MemoryHarvested> {
      const held = folder;
      if (held === undefined) return { changed: 0, taken: 0, unread: 0 };
      if (open === undefined) {
        const changes = held.changes();
        if (changes.length === 0) {
          held.turnEnded();
          return { changed: 0, taken: 0, unread: 0 };
        }
        const calls = harvestCalls(scope, changes);
        open = {
          changes,
          calls,
          unread: calls.reduce((sum, call) => sum + call.unread.length, 0),
          answered: [],
        };
      }
      const mine = open;
      if (gateway.memoryHarvest === undefined) {
        throw new Error("This worker's gateway takes no memory harvest");
      }
      for (let call = mine.calls[0]; call !== undefined; call = mine.calls[0]) {
        const answer = await gateway.memoryHarvest(call);
        if (open !== mine) throw new Error("The harvest was answered too late");
        if ("refused" in answer) {
          throw new Error(`The harvest was refused: ${answer.refused}`);
        }
        mine.answered.push(...answer.files);
        mine.calls.shift();
      }
      open = undefined;
      held.taken(mine.changes, mine.answered);
      const notice = unmergedInputLine(
        mine.answered.flatMap((file) =>
          file.outcome === "accepted" && file.unmerged !== undefined
            ? [{ path: file.path, lines: file.unmerged }]
            : [],
        ),
      );
      return {
        ...(notice === undefined ? {} : { notice }),
        changed: mine.changes.length,
        taken: mine.answered.filter(
          (file) => file.outcome === "accepted" || file.outcome === "deleted",
        ).length,
        unread: mine.unread,
      };
    },
    /** The folder as the server last took it: what was not handed in is gone. */
    turnEnded: () => {
      const left = open;
      open = undefined;
      folder?.taken(left?.changes ?? [], left?.answered ?? []);
    },
  };
}
