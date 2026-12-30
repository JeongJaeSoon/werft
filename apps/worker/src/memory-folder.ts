import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_DROPPED_MAX_PATHS,
  MEMORY_DROPPED_MORE_MAX,
  MEMORY_FOLDER_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_HARVEST_PATH_MAX_LENGTH,
  MEMORY_HARVEST_UNREAD_MAX_FILES,
  MEMORY_HARVEST_WHOLE_TURN_PATH,
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_LOADED_MAX_LENGTH,
  MEMORY_INDEX_LOADED_MAX_LINES,
  MEMORY_PATH_MAX_DEPTH,
  type MemoryAccess,
  type MemoryDropped,
  type MemoryFilesRequest,
  type MemoryHarvestRequest,
  type MemoryHarvestResponse,
  memoryFolderNameSchema,
  memoryIndexSize,
  memoryPathBeside,
  memoryPathSchema,
  memoryShownPath,
  REQUEST_BODY_MAX_BYTES,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import type { WorkerGatewayClient } from "@werft-ai/runtime-core";

/**
 * A file of the folder; `revision` is the server's, when it has one. `folder`
 * is the one of `MemoryFolders` it is in.
 */
export type MemoryFolderFile = {
  folder?: string | undefined;
  path: string;
  body: string;
  revision?: number;
};

/**
 * The folders the server divides an agent's memory into, each a directory of
 * the one folder the engine sees, and the index file it writes over them.
 */
export type MemoryFolders = { folders: readonly string[]; index: string };

/**
 * A file a turn left other than the folder was laid out: its bytes now (null
 * when it is gone), and the revision the folder's copy came from (null for a
 * file the folder did not have).
 */
export type MemoryChange = {
  path: string;
  baseRevision: number | null;
  body: Buffer | null;
  /**
   * Set for what stands in the folder and is never handed in, only named
   * for the server's record: what is no memory file a request could name
   * (`path`), the folder itself among them when it cannot be listed, and a
   * file larger than the folder holds (`size`), which is not read: `bytes`
   * is then its size, and the body none.
   */
  refused?: "path" | "size";
  bytes?: number;
  /** The bytes of the server's copy, for a file the folder had. */
  before?: number;
  /** Set for a deferred file handed in again as the folder laid it out. */
  again?: true;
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
 * own end, was parked waiting for a person, or was stopped between tools
 * for a turn of its own to carry on. Any other end leaves what it wrote
 * behind, as a turn that might not write does.
 */
export function harvestsTurn(turn: {
  status: string;
  reason: string | null;
}): boolean {
  return (
    turn.status === "completed" ||
    (turn.status === "interrupted" &&
      (turn.reason === TURN_INPUT_WAIT_PARKED_REASON ||
        turn.reason === TURN_SLOT_YIELDED_REASON ||
        turn.reason === TURN_RAN_LONG_REASON ||
        turn.reason === TURN_WORKER_DRAINED_REASON))
  );
}

/**
 * Which of a turn's changes go in first. The server judges the files of a
 * request by path, each against the folder as the ones before it left it,
 * and takes no file past what the folder holds: so what frees room goes
 * first, then the index, then what does not grow, then what grows, and new
 * files last, each in requests of their own.
 */
const harvestOrder = (change: MemoryChange): number =>
  change.body === null
    ? 0
    : change.path === MEMORY_INDEX_FILE
      ? 1
      : change.before === undefined
        ? 4
        : change.body.length <= change.before
          ? 2
          : 3;

/**
 * The requests that hand a turn's changes in, each within what one request
 * may carry, in the order `harvestOrder` gives. A file larger than a memory
 * file may be, or too large for a request, never hands its body in, and
 * costs the turn only itself. Such a file is named by its path, size and
 * hash, for the server's record of what it did not take, as is what the
 * folder holds under a name or at a depth no memory file has. A path longer
 * than a request names is not handed in at all.
 */
export function harvestCalls(
  scope: HarvestScope,
  changes: readonly MemoryChange[],
): MemoryHarvestRequest[] {
  const named = changes.filter(
    (change) => change.path.length <= MEMORY_HARVEST_PATH_MAX_LENGTH,
  );
  const large = (change: MemoryChange) =>
    (change.body?.length ?? 0) > MEMORY_BODY_MAX_BYTES;
  const sized = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const empty = sized({ ...scope, files: [], unread: [] });
  const calls: MemoryHarvestRequest[] = [];
  let call: MemoryHarvestRequest = { ...scope, files: [], unread: [] };
  let used = empty;
  let order = 0;
  const ordered = named
    .map((change) => ({ change, order: harvestOrder(change) }))
    .sort(
      (a, b) =>
        a.order - b.order ||
        (a.change.path < b.change.path
          ? -1
          : a.change.path > b.change.path
            ? 1
            : 0),
    );
  for (const { change, order: next } of ordered) {
    if (next !== order && call.files.length + call.unread.length > 0) {
      calls.push(call);
      call = { ...scope, files: [], unread: [] };
      used = empty;
    }
    order = next;
    const file = {
      path: change.path,
      base_revision: change.baseRevision,
      body: change.body?.toString("utf8") ?? null,
    };
    // One byte more for the comma before it.
    const reason: MemoryHarvestRequest["unread"][number]["reason"] | null =
      change.refused ??
      (large(change) ? "size" : null) ??
      (empty + sized(file) + 1 > REQUEST_BODY_MAX_BYTES ? "size" : null);
    const unread = reason !== null && {
      path: change.path,
      bytes: change.bytes ?? change.body?.length ?? 0,
      // A folder that could not be listed is the turn's one line, as the
      // server's own refusal of a whole turn is: keyed by session and turn.
      body_sha256: createHash("sha256")
        .update(
          change.refused === "path" &&
            change.path === MEMORY_HARVEST_WHOLE_TURN_PATH
            ? `${scope.session_id}:${scope.turn_id}`
            : (change.body ?? ""),
        )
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

const SLASH = Buffer.of(0x2f);
const MD = Buffer.from(".md");
const NOTHING = Buffer.alloc(0);

/**
 * A path under `directory`, by the name's own bytes: a name that is no
 * UTF-8 has no string that finds it again.
 */
const under = (directory: Buffer, name: Uint8Array) =>
  Buffer.concat([directory, SLASH, name]);

/** A name's text when its bytes are UTF-8; null when no request could carry it. */
function textOf(name: Buffer): string | null {
  const text = name.toString("utf8");
  return Buffer.from(text).equals(name) ? text : null;
}

/**
 * A name that is no UTF-8, for the record of what was not taken: each byte
 * that is none is written `%XX`, and a percent sign `%25`, so that two
 * such names stay two.
 */
function shownName(name: Buffer): string {
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let shown = "";
  for (let at = 0; at < name.length; ) {
    const lead = name[at] ?? 0;
    const length = lead < 0xc0 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    try {
      const text = strict.decode(name.subarray(at, at + length));
      shown += text === "%" ? "%25" : text;
      at += length;
    } catch {
      shown += `%${lead.toString(16).toUpperCase().padStart(2, "0")}`;
      at += 1;
    }
  }
  return shown;
}

/**
 * Every directory and file under `root`, itself first; links are not
 * followed. What cannot be named or listed, a path too long for one, is
 * left out with all that is under it.
 */
function tree(root: Buffer): { path: Buffer; directory: boolean }[] {
  try {
    const info = lstatSync(root);
    if (info.isSymbolicLink()) return [];
    if (!info.isDirectory()) return [{ path: root, directory: false }];
    // A closed directory cannot be listed by a path under it being opened.
    chmodSync(root, 0o700);
    return [
      { path: root, directory: true },
      ...readdirSync(root, { encoding: "buffer" }).flatMap((name) =>
        tree(under(root, name)),
      ),
    ];
  } catch {
    return [];
  }
}

/**
 * Opens the folder under `home` to writes, so that it can be written; with
 * `folder`, that directory of it alone.
 */
export function openMemoryFolder(home: string, folder = ""): void {
  for (const entry of tree(Buffer.from(join(memoryFolderPath(home), folder)))) {
    chmodSync(entry.path, entry.directory ? 0o700 : 0o600);
  }
}

/**
 * The agent's memory folder as the engine sees it, under the engine's HOME
 * and so outside the workspace and the transcripts a checkpoint carries. It
 * is laid out from what the server handed over and closed: a turn writes it
 * only when the server judged that turn may, and after every turn it is laid
 * out again from what the server has taken, so nothing else a turn left
 * stays. The one exception is a file the server did not take only because
 * the folder would hold more files or bytes than it may: it stays as the
 * session wrote it, and goes in again at every harvest from the server's
 * revision the folder had, until it is taken, refused for another reason,
 * or the attempt ends.
 *
 * With `several` it holds the server's folders, a directory each, beside the
 * index the server wrote. A turn then writes one directory at most: nothing
 * it left anywhere else is handed in, the index included. Without, it is from
 * a server that knows one folder, and a turn that may write writes all of it.
 *
 * Closing is the mode bits of every directory and file: the engine writes a
 * file by a temporary one beside it and, failing that, in place, so either
 * bit alone leaves a way in. The engine runs as this process's user, so the
 * bits only tell it no; what is kept is decided by the server.
 */
export class MemoryFolder {
  readonly path: string;
  // Out of the workspace since an off turn: nothing is laid out or read
  // there until a turn that may read it, though the server's files stay.
  private cleared = false;
  // Whole as `files` and `deferred` say. While it is not, what is missing
  // was never there for a turn to delete: nothing of it is handed in, until
  // it is laid out whole again.
  private laidOut = false;
  private readonly files = new Map<
    string,
    { body: string; revision: number | null }
  >();
  // The session's body of each file the folder had no room for; its base is
  // the server's copy in `files`, or none.
  private readonly deferred = new Map<string, string>();
  // The directory the turn writes; null for none, "" for the whole folder.
  private writes: string | null;

  constructor(
    private readonly home: string,
    files: readonly MemoryFolderFile[],
    private readonly several?: MemoryFolders,
  ) {
    this.path = memoryFolderPath(home);
    this.writes = several === undefined ? "" : null;
    for (const file of files) {
      const path =
        several === undefined ? file.path : `${file.folder}/${file.path}`;
      this.files.set(path, {
        body: file.body,
        revision: file.revision ?? null,
      });
    }
  }

  /** Lays the files out afresh and closes the folder. */
  layOut(): void {
    this.laidOut = false;
    this.discard();
    if (this.cleared) return;
    mkdirSync(this.path, { mode: 0o700 });
    const root = realpathSync(this.path);
    if (!root.startsWith(`${realpathSync(this.home)}${sep}`)) {
      throw new Error(`${this.path} resolves outside ${this.home}`);
    }
    if (this.several !== undefined) {
      for (const folder of this.several.folders) {
        mkdirSync(join(root, memoryFolderNameSchema.parse(folder)), {
          mode: 0o700,
        });
      }
      if (this.several.folders.length > 0) {
        writeFileSync(join(root, MEMORY_INDEX_FILE), this.several.index, {
          flag: "wx",
          mode: 0o600,
        });
      }
    }
    for (const [path, file] of this.files) {
      const target = join(root, this.checked(path));
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.body, { flag: "wx", mode: 0o600 });
    }
    for (const [path, body] of this.deferred) {
      const target = join(root, this.checked(path));
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, body, { mode: 0o600 });
    }
    this.close();
    this.laidOut = true;
  }

  /** A file's path under the folder, once it is one a memory file has. */
  private checked(path: string): string {
    if (this.several === undefined) return memoryPathSchema.parse(path);
    const at = path.indexOf("/");
    const folder = path.slice(0, at);
    if (!this.several.folders.includes(folder)) {
      throw new Error(`No memory folder ${memoryShownPath(folder)}`);
    }
    return join(folder, memoryPathSchema.parse(path.slice(at + 1)));
  }

  /**
   * Opens the folder to a turn that may write it and closes it for one that
   * may only read it: of several, the one `folder` names, and none when it
   * names none of them. An off turn has no folder: it is taken out, and laid
   * out again for a later turn that may read it, as is one that could not be
   * laid out whole before.
   */
  turnStarts(access: MemoryAccess | undefined, folder?: string): void {
    this.writes =
      this.several === undefined
        ? ""
        : (this.several.folders.find((one) => one === folder) ?? null);
    this.cleared = access === "off";
    if (this.cleared) {
      this.laidOut = false;
      this.discard();
      return;
    }
    if (!this.laidOut) this.layOut();
    // Closed first: a turn before may have been let to write another one.
    this.close();
    if (access === "read_write" && this.writes !== null) {
      openMemoryFolder(this.home, this.writes);
    }
  }

  /**
   * What stands other than it was laid out where the turn writes. Only a regular
   * file named `.md` is a memory file: a link is never followed, so no
   * other file's content is handed in under a memory file's name.
   *
   * One thing that is no memory file costs only itself. A name that is no
   * UTF-8, a directory deeper than a memory file's path goes, and what
   * cannot be read are each named as refused, and the walk goes on: it
   * never steps into such a directory, so no path it names grows past what
   * the system takes. A file larger than the folder holds is named by its
   * size and never read, whatever its size is. A folder that cannot be
   * listed at all is named as the turn, and none of its files as deleted.
   */
  changes(): MemoryChange[] {
    // Taken out or not whole, its files are not gone: none is named deleted.
    if (!this.laidOut || this.writes === null) return [];
    const top = this.writes === "" ? "" : `${this.writes}/`;
    const found = new Map<string, Buffer>();
    const refused = new Map<
      string,
      { body: Buffer; refused: "path" | "size"; bytes?: number }
    >();
    // What could not be read: a file the folder had there is not known gone.
    const unread: string[] = [];
    const refuse = (path: string, body = NOTHING, large?: number) => {
      if (refused.size < MEMORY_HARVEST_UNREAD_MAX_FILES) {
        refused.set(
          path.slice(0, MEMORY_HARVEST_PATH_MAX_LENGTH),
          large === undefined
            ? { body, refused: "path" }
            : { body, refused: "size", bytes: large },
        );
      }
    };
    // `depth` is how many segments the path of a file right in `directory` has.
    const walk = (directory: Buffer, prefix: string, depth: number): void => {
      let names: Buffer[];
      try {
        names = readdirSync(directory, { encoding: "buffer" });
      } catch {
        unread.push(prefix);
        refuse(prefix === top ? MEMORY_HARVEST_WHOLE_TURN_PATH : prefix);
        return;
      }
      for (const listed of names) {
        const bytes = Buffer.from(listed);
        const path = under(directory, bytes);
        const name = textOf(bytes);
        const shown = `${prefix}${name ?? shownName(bytes)}`;
        try {
          const info = lstatSync(path);
          if (info.isDirectory()) {
            if (name === null || depth === MEMORY_PATH_MAX_DEPTH) {
              refuse(`${shown}/`);
            } else walk(path, `${shown}/`, depth + 1);
          } else if (info.isFile() && bytes.subarray(-MD.length).equals(MD)) {
            if (info.size > MEMORY_FOLDER_MAX_BYTES) {
              unread.push(shown);
              refuse(shown, NOTHING, info.size);
            } else {
              const body = readFileSync(path);
              if (name === null) refuse(shown, body);
              else found.set(shown, body);
            }
          }
        } catch {
          unread.push(shown, `${shown}/`);
          refuse(shown);
        }
      }
    };
    const written = join(this.path, this.writes);
    if (
      lstatOrNull(this.path)?.isDirectory() === true &&
      lstatOrNull(written)?.isDirectory() === true
    ) {
      walk(Buffer.from(written), top, 1);
    }
    const changes: MemoryChange[] = [];
    for (const [path, body] of found) {
      const had = this.files.get(path);
      const deferred = this.deferred.get(path);
      // A deferred file goes in again even as it was laid out.
      if (
        had === undefined ||
        deferred !== undefined ||
        !body.equals(Buffer.from(had.body))
      ) {
        changes.push({
          path,
          baseRevision: had?.revision ?? null,
          body,
          ...(had === undefined ? {} : { before: Buffer.byteLength(had.body) }),
          ...(deferred !== undefined && body.equals(Buffer.from(deferred))
            ? { again: true as const }
            : {}),
        });
      }
    }
    const unknown = (path: string) =>
      unread.some(
        (at) =>
          at === "" || path === at || (at.endsWith("/") && path.startsWith(at)),
      );
    for (const [path, had] of this.files) {
      if (path.startsWith(top) && !found.has(path) && !unknown(path)) {
        changes.push({ path, baseRevision: had.revision, body: null });
      }
    }
    // A deferred new file the turn deleted: the server has none to take out.
    for (const path of this.deferred.keys()) {
      if (
        path.startsWith(top) &&
        !found.has(path) &&
        !unknown(path) &&
        !this.files.has(path)
      ) {
        changes.push({ path, baseRevision: null, body: null });
      }
    }
    for (const [path, named] of refused) {
      changes.push({ path, baseRevision: null, ...named });
    }
    return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /**
   * Keeps of `changes` what the server's answer took, and lays the folder
   * out so: a file it refused only for the folder's room stays as the turn
   * left it, deferred; one it held back or refused otherwise is as the
   * folder last had it, and gone when the folder had none; one it did not
   * answer for is as the folder last had it, deferred or not.
   *
   * The server does not know the names of the files deferred: one whose name
   * it gave another file goes on under a free one, as the new file it is, so
   * that it is never handed in as a change of that file. Answers those.
   */
  taken(
    changes: readonly MemoryChange[],
    results: HarvestResults,
  ): { path: string; now: string }[] {
    const answers = new Map(results.map((result) => [result.path, result]));
    for (const change of changes) {
      const answer = answers.get(change.path);
      if (answer === undefined) continue;
      if (
        answer.outcome === "refused" &&
        (answer.reason === "file_count" || answer.reason === "folder_size") &&
        change.body !== null &&
        change.refused === undefined
      ) {
        this.deferred.set(change.path, change.body.toString("utf8"));
        continue;
      }
      this.deferred.delete(change.path);
      if (answer.outcome === "deleted") this.files.delete(change.path);
      else if (answer.outcome === "accepted") {
        // A file comes back merged with another session's lines. One this
        // turn deleted comes back as another session wrote it since: the
        // server kept it, and the folder has that session's from here on.
        const body = answer.body ?? change.body?.toString("utf8");
        if (body !== undefined) {
          this.files.set(change.path, { body, revision: answer.revision });
        }
      } else if (answer.outcome === "refused" && answer.current) {
        // Held apart from the other session's file, which the folder has
        // from here on: the turn's next change to it starts from that.
        this.files.set(change.path, answer.current);
      } else if (answer.outcome === "unchanged") {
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
    // Once every answer is in: any of them may have deferred a file.
    const renamed: { path: string; now: string }[] = [];
    for (const change of changes) {
      const answer = answers.get(change.path);
      if (answer?.outcome !== "accepted" || answer.beside === undefined) {
        continue;
      }
      const { path, revision } = answer.beside;
      const body = change.body?.toString("utf8") ?? "";
      const waiting = this.deferred.get(path);
      if (waiting !== undefined && waiting !== body) {
        const now = this.freeBeside(path);
        this.deferred.set(now, waiting);
        renamed.push({ path, now });
      }
      this.deferred.delete(path);
      this.files.set(path, { body, revision });
    }
    this.layOut();
    return renamed;
  }

  /** A path beside `path`, in its directory, that no file of the folder has. */
  private freeBeside(path: string): string {
    const at = this.several === undefined ? 0 : path.indexOf("/") + 1;
    for (let number = 2; ; number += 1) {
      const beside = memoryPathBeside(path.slice(at), number);
      if (beside === null) throw new Error("No name is left beside a file");
      const free = path.slice(0, at) + beside;
      if (!this.files.has(free) && !this.deferred.has(free)) return free;
    }
  }

  /** A file's body as the folder lays it out. */
  body(path: string): string | undefined {
    return this.deferred.get(path) ?? this.files.get(path)?.body;
  }

  /** The files the folder had no room for, by path. */
  deferredPaths(): string[] {
    return [...this.deferred.keys()].sort();
  }

  /** Back to what the server last handed over or took, whatever a turn left. */
  turnEnded(): void {
    this.layOut();
  }

  /**
   * Takes whatever stands in the folder's place out of it, a link included:
   * it is moved aside whole, never followed, so the files land in a
   * directory of this worker's own whatever a turn left there. Only the
   * folder's own place is read as memory, so what cannot then be removed
   * from beside it, a tree too deep to name, is none.
   */
  private discard(): void {
    if (lstatOrNull(this.path) === null) return;
    const aside = `${this.path}-discarded-${randomUUID()}`;
    renameSync(this.path, aside);
    try {
      for (const entry of tree(Buffer.from(aside))) {
        chmodSync(entry.path, entry.directory ? 0o700 : 0o600);
      }
      rmSync(aside, { recursive: true, force: true });
    } catch {
      // It stays beside the folder, where nothing reads it.
    }
  }

  private close(): void {
    // Children first: `tree` opened each directory to list it.
    for (const entry of tree(Buffer.from(this.path)).reverse()) {
      chmodSync(entry.path, entry.directory ? 0o555 : 0o444);
    }
  }
}

/**
 * What a harvest came to. The counts are for the worker's log, which never
 * names a path or a body; `notice` is what the next turn's input starts
 * with, when another session changed lines this one changed too, a file was
 * refused as merged with another session's changes or held apart from them,
 * a new file was kept beside another of its name, a file waiting for room
 * was given another name, or a file the turn deleted was kept as another
 * session wrote it.
 */
export type MemoryHarvested = {
  changed: number;
  taken: number;
  unread: number;
  notice?: string;
};

const NOTICE_MAX_LINES = 20;
const NOTICE_LINE_MAX_LENGTH = 200;
// By code point: a cut inside a surrogate pair would leave half a character.
const cut = (line: string): string => {
  const points = [...line];
  return points.length > NOTICE_LINE_MAX_LENGTH
    ? `${points.slice(0, NOTICE_LINE_MAX_LENGTH).join("")}...`
    : line;
};
// A path or a line of a file is the engine's own text, read back into the
// user's turn: one with a line break would stand as a line of its own.
const shown = (text: string): string => cut(memoryShownPath(text));

/**
 * The line a turn's input starts with after a harvest merged this session's
 * file with another session's and both had changed the same lines: both
 * versions are in the file, and nothing else tells the engine so.
 */
export function unmergedInputLine(
  files: readonly { path: string; lines: readonly string[] }[],
): string | undefined {
  const named = files.flatMap((file) =>
    file.lines.map((line) => `${shown(file.path)}: ${shown(line)}`),
  );
  if (named.length === 0) return undefined;
  const more = named.length - NOTICE_MAX_LINES;
  return [
    "Another session changed lines of your memory files that you changed too. Both versions were kept: the other session's line stays where it was, and yours comes right after it. Read these files again and settle the lines when a turn lets you write memory:",
    ...named.slice(0, NOTICE_MAX_LINES).map((line) => `- ${line}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/**
 * The line a turn's input starts with after a harvest whose file was
 * refused only as merged with another session's changes: the session's own
 * change to it is gone from its folder, and nothing else tells the engine
 * so.
 */
export function unkeptInputLine(
  files: readonly { path: string; reason: string }[],
): string | undefined {
  if (files.length === 0) return undefined;
  const more = files.length - NOTICE_MAX_LINES;
  return [
    "Your last changes to these memory files were not kept: merged with another session's changes, each file was refused for the reason beside it. Your folder has them as they were before your last turn. Read them again before you change them:",
    ...files
      .slice(0, NOTICE_MAX_LINES)
      .map((file) => `- ${shown(file.path)} (${file.reason})`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

const named = (paths: readonly string[], unnamed = 0): string[] => {
  const more = Math.max(0, paths.length - NOTICE_MAX_LINES) + unnamed;
  return [
    ...paths.slice(0, NOTICE_MAX_LINES).map((path) => `- ${shown(path)}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ];
};

/**
 * The line a turn's input starts with after a harvest that did not take a
 * file out because another session wrote it since this session's copy: the
 * file is in the folder again, as that session left it, and nothing else
 * tells the engine why.
 */
export function keptInputLine(paths: readonly string[]): string | undefined {
  if (paths.length === 0) return undefined;
  return [
    "These memory files you deleted were not deleted: another session changed them after your copy of them was laid out. Your folder now has each as that session left it. Read them, and delete them again only if they should still go:",
    ...named(paths),
  ].join("\n");
}

/**
 * The line a turn's input starts with after a harvest that held this
 * session's file apart: it and another session's were changed too much to
 * be merged line by line. The folder has the other session's file, and
 * nothing else tells the engine where its own went.
 */
export function apartInputLine(paths: readonly string[]): string | undefined {
  if (paths.length === 0) return undefined;
  return [
    "Your last changes to these memory files were not merged: you and another session each changed too much of the file to line the two up. Your version of each was kept apart on the server, outside the folder, and your folder now has the other session's version. Read them again and make your changes to that version:",
    ...named(paths),
  ].join("\n");
}

/**
 * The line a turn's input starts with after a harvest whose new file had the
 * name of one put in the folder meanwhile, by whom is not known here: both
 * are in the folder, the session's own under another name than it wrote, and
 * nothing else tells the engine so.
 */
export function besideInputLine(
  files: readonly { path: string; beside: string }[],
): string | undefined {
  if (files.length === 0) return undefined;
  const more = files.length - NOTICE_MAX_LINES;
  return [
    "A new memory file you made has the name of one that was put in the folder after your copy of it was laid out, and both were kept: the name has that other file, and yours is the one beside it. Read both. Where they disagree, do not pick one yourself: ask the person which is right, and settle the two files when a turn lets you write memory:",
    ...files
      .slice(0, NOTICE_MAX_LINES)
      .map((file) => `- ${shown(file.path)}, and yours ${shown(file.beside)}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/**
 * The line a turn's input starts with after a harvest that kept a file under
 * the name of one still waiting for room: the engine wrote that one under a
 * name another file has now.
 */
export function renamedInputLine(
  files: readonly { path: string; now: string }[],
): string | undefined {
  if (files.length === 0) return undefined;
  const more = files.length - NOTICE_MAX_LINES;
  return [
    "These memory files of yours that are not saved yet have another name in your folder now, since a file that was saved has the name you gave them:",
    ...files
      .slice(0, NOTICE_MAX_LINES)
      .map((file) => `- ${shown(file.path)}, now ${shown(file.now)}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/**
 * The line a turn's input starts with when the files the folder had no room
 * for are others than it was last told: they are in this attempt's folder
 * only, and nothing else tells the engine they are not saved.
 */
export function deferredInputLine(
  paths: readonly string[],
): string | undefined {
  if (paths.length === 0) return undefined;
  return [
    `These memory files are not saved yet: the memory folder holds ${MEMORY_FOLDER_MAX_FILES} files and ${MEMORY_FOLDER_MAX_BYTES / 1024 / 1024} MiB at most, and they would have taken it past that. They are only in your folder for this run of the session, and are gone when it ends: a pause, a time limit or a restart ends it. Shorten or merge other memory files when a turn lets you write memory, and these are saved again when that turn ends:`,
    ...named(paths),
  ].join("\n");
}

/**
 * The line a turn's input starts with after a turn whose changes to the
 * folder were not handed in: it failed or was stopped, or its harvest was
 * not answered. The folder is back as it was before that turn, and nothing
 * else tells the engine that what it saved is gone.
 */
export function droppedInputLine(
  paths: readonly string[],
  unnamed = 0,
): string | undefined {
  if (paths.length === 0 && unnamed === 0) return undefined;
  return [
    "Your changes to these memory files in your last turn were not saved: the turn did not finish, or its changes could not be handed in, so your folder is back as it was before that turn, with any file you deleted in it again. Make them again if they still matter:",
    ...named(paths, unnamed),
  ].join("\n");
}

// What the startup's earlier turn and this attempt's turns left unsaid, as one.
export function unsaidOf(
  earlier: MemoryDropped | undefined,
  dropped: readonly string[],
): MemoryDropped {
  return {
    paths: [...new Set([...(earlier?.paths ?? []), ...dropped])],
    more: earlier?.more ?? 0,
  };
}

// Half a request: the release's other fields fit beside it.
const RELEASE_DROPPED_MAX_BYTES = REQUEST_BODY_MAX_BYTES / 2;

/**
 * What a release names of the paths its attempt could not tell: as many as
 * a release takes, and the count of the rest, with `unnamed` the attempt
 * already counted past the paths it holds.
 */
export function releasedDropped(
  paths: readonly string[],
  unnamed = 0,
): MemoryDropped | undefined {
  if (paths.length === 0 && unnamed === 0) return undefined;
  const named: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    const size = new TextEncoder().encode(JSON.stringify(path)).length;
    if (
      path.length === 0 ||
      path.length > MEMORY_HARVEST_PATH_MAX_LENGTH ||
      named.length >= MEMORY_DROPPED_MAX_PATHS ||
      bytes + size > RELEASE_DROPPED_MAX_BYTES
    ) {
      continue;
    }
    named.push(path);
    bytes += size;
  }
  return {
    paths: named,
    more: Math.min(
      unnamed + paths.length - named.length,
      MEMORY_DROPPED_MORE_MAX,
    ),
  };
}

/**
 * The line a turn's input starts with when the index file is longer than
 * the engine reads of it: what is past that is not seen, and the engine is
 * not otherwise told so before it relies on the file.
 */
export function indexInputLine(body: string): string | undefined {
  const { lines, length, over } = memoryIndexSize(body);
  if (!over) return undefined;
  return `Your memory index file ${MEMORY_INDEX_FILE} is ${lines} ${lines === 1 ? "line" : "lines"} and ${length} characters, more than a session loads of it (${MEMORY_INDEX_LOADED_MAX_LINES} lines or ${MEMORY_INDEX_LOADED_MAX_LENGTH} characters, whichever comes first): only its beginning is loaded, and what comes after is not seen when a session starts. Keep one short line per memory in it and the details in other memory files, and shorten it when a turn lets you write memory.`;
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
  // The index body the engine was last told it loads only the start of.
  let toldIndex: string | undefined;
  // The deferred files the engine was last told of.
  let toldDeferred = "";
  // What the last `folderNotice` would tell, kept once its input is sent.
  let telling: { index: string | undefined; deferred: string } | undefined;
  let earlier: MemoryDropped | undefined;
  let offTurn = false;
  return {
    /** Lays out what the server hands over; answers where the engine keeps its memory. */
    async mount(scope: MemoryFilesRequest): Promise<string> {
      if (gateway.memoryFiles === undefined) {
        throw new Error("This worker's gateway hands out no memory folder");
      }
      const { files, dropped, folders, index } =
        await gateway.memoryFiles(scope);
      folder = new MemoryFolder(
        home,
        files,
        folders === undefined ? undefined : { folders, index: index ?? "" },
      );
      folder.layOut();
      earlier = dropped;
      return folder.path;
    },
    /** What the mount answered of files the session's earlier attempts could not tell. */
    earlierDropped: (): MemoryDropped | undefined => earlier,
    turnStarts: (access: MemoryAccess | undefined, writes?: string) => {
      offTurn = access === "off";
      folder?.turnStarts(access, writes);
    },
    /**
     * The lines for a turn's input of the folder itself: the index file
     * longer than the engine loads, once, and again only after it changed
     * and still is; and the files deferred for the folder's room, whenever
     * they are others than the engine was last told of, however a harvest
     * came to defer them. They count as told once `noticeSent` is called: a
     * turn whose input never reached the engine leaves them for the next one.
     */
    folderNotice(): string | undefined {
      telling = undefined;
      // An off turn has no folder to read it in; a later turn is told.
      if (offTurn) return undefined;
      const body = folder?.body(MEMORY_INDEX_FILE);
      const indexLine = body === undefined ? undefined : indexInputLine(body);
      const line = body === toldIndex ? undefined : indexLine;
      const deferred = folder?.deferredPaths() ?? [];
      const listed = deferred.join("\n");
      const deferredLine =
        listed === toldDeferred ? undefined : deferredInputLine(deferred);
      telling = {
        index: indexLine === undefined ? undefined : body,
        deferred: listed,
      };
      const lines = [line, deferredLine].filter((one) => one !== undefined);
      return lines.length === 0 ? undefined : lines.join("\n\n");
    },
    /** The input with the last `folderNotice` went to the engine. */
    noticeSent() {
      if (telling === undefined) return;
      toldIndex = telling.index;
      toldDeferred = telling.deferred;
      telling = undefined;
    },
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
      const renamed = held.taken(mine.changes, mine.answered);
      const deleted = new Set(
        mine.changes.flatMap((change) =>
          change.body === null ? [change.path] : [],
        ),
      );
      // A deletion answered as taken is a file the server kept.
      const kept = mine.answered.filter(
        (file) => file.outcome === "accepted" && deleted.has(file.path),
      );
      const told = [
        unmergedInputLine(
          mine.answered.flatMap((file) =>
            file.outcome === "accepted" && file.unmerged !== undefined
              ? [{ path: file.path, lines: file.unmerged }]
              : [],
          ),
        ),
        unkeptInputLine(
          mine.answered.flatMap((file) =>
            file.outcome === "refused" &&
            file.merged === true &&
            file.current === undefined
              ? [{ path: file.path, reason: file.reason }]
              : [],
          ),
        ),
        apartInputLine(
          mine.answered.flatMap((file) =>
            file.outcome === "refused" && file.current !== undefined
              ? [file.path]
              : [],
          ),
        ),
        besideInputLine(
          mine.answered.flatMap((file) =>
            file.outcome === "accepted" && file.beside !== undefined
              ? [{ path: file.path, beside: file.beside.path }]
              : [],
          ),
        ),
        renamedInputLine(renamed),
        keptInputLine(kept.map((file) => file.path)),
      ].filter((line) => line !== undefined);
      const notice = told.length === 0 ? undefined : told.join("\n\n");
      return {
        ...(notice === undefined ? {} : { notice }),
        changed: mine.changes.length,
        taken:
          mine.answered.filter(
            (file) => file.outcome === "accepted" || file.outcome === "deleted",
          ).length - kept.length,
        unread: mine.unread,
      };
    },
    /**
     * The folder as the server last took it: what was not handed in is
     * gone, but for the deferred files. Answers the paths the turn changed
     * that were not handed in; a deferred file the turn left as it was is
     * no change of the turn, and `folderNotice` tells of it.
     */
    turnEnded: (): string[] => {
      const left = open;
      open = undefined;
      if (folder === undefined) return [];
      let changes = left?.changes ?? [];
      if (left === undefined) {
        try {
          changes = folder.changes();
        } catch {
          // Unnamed, they are put back all the same.
        }
      }
      const answered = new Set(left?.answered.map((file) => file.path));
      folder.taken(left?.changes ?? [], left?.answered ?? []);
      // A folder that could not be listed names no file.
      return changes.flatMap((change) =>
        answered.has(change.path) ||
        change.again === true ||
        change.path === MEMORY_HARVEST_WHOLE_TURN_PATH
          ? []
          : [change.path],
      );
    },
  };
}
