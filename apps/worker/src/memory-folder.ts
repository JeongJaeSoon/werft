import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import {
  type MemoryAccess,
  type MemoryFilesRequest,
  memoryPathSchema,
} from "@werft-ai/contracts";
import type { WorkerGatewayClient } from "@werft-ai/runtime-core";

export type MemoryFolderFile = { path: string; body: string };

/** Where an agent's memory folder sits under the engine's HOME. */
export function memoryFolderPath(home: string): string {
  return join(home, ".memory");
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
 * only when the server judged that turn may, and after any other turn it is
 * laid out again, so nothing such a turn left stays.
 *
 * Closing is the mode bits of every directory and file: the engine writes a
 * file by a temporary one beside it and, failing that, in place, so either
 * bit alone leaves a way in. The engine runs as this process's user, so the
 * bits only tell it no; what is kept is decided by the server.
 */
export class MemoryFolder {
  readonly path: string;
  private writable = false;

  constructor(
    private readonly home: string,
    private readonly files: readonly MemoryFolderFile[],
  ) {
    this.path = memoryFolderPath(home);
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
    for (const file of this.files) {
      const target = join(root, memoryPathSchema.parse(file.path));
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.body, { flag: "wx", mode: 0o600 });
    }
    this.close();
  }

  /** Opens the folder to a turn that may write it; closed for any other. */
  turnStarts(access: MemoryAccess | undefined): void {
    this.writable = access === "read_write";
    if (this.writable) openMemoryFolder(this.home);
    else this.close();
  }

  /** After a turn that might not write the folder, it is as it was laid out. */
  turnEnded(): void {
    if (!this.writable) this.layOut();
  }

  private close(): void {
    // Children first: `tree` opened each directory to list it.
    for (const entry of tree(this.path).reverse()) {
      chmodSync(entry.path, entry.directory ? 0o555 : 0o444);
    }
  }
}

/**
 * The folder of the one session this worker runs, for its host: fetched and
 * laid out once, before the engine starts.
 */
export function sessionMemoryFolder(
  home: string,
  gateway: Pick<WorkerGatewayClient, "memoryFiles">,
) {
  let folder: MemoryFolder | undefined;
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
    turnEnded: () => folder?.turnEnded(),
  };
}
