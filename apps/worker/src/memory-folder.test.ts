import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MemoryFolder,
  memoryFolderPath,
  sessionMemoryFolder,
} from "./memory-folder.ts";

const FILES = [
  { path: "MEMORY.md", body: "- [Deploys](project_deploys.md) - when\n" },
  { path: "project_deploys.md", body: "Tuesdays.\n" },
  { path: "notes/deep/a.md", body: "deep\n" },
];

let root: string | undefined;

afterEach(() => {
  if (root === undefined) return;
  // A closed folder cannot be removed as it stands.
  new MemoryFolder(join(root, "home"), []).layOut();
  rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function home(): string {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-folder-")));
  mkdirSync(join(root, "home"));
  return join(root, "home");
}

const mode = (path: string) => lstatSync(path).mode & 0o777;

/** What the engine does to write a file: a temporary one beside it, else in place. */
function engineWrite(path: string, body: string): boolean {
  try {
    writeFileSync(`${path}.tmp.1`, body);
    rmSync(`${path}.tmp.1`);
    writeFileSync(path, body);
    return true;
  } catch {
    try {
      writeFileSync(path, body, { flag: "r+" });
      return true;
    } catch {
      return false;
    }
  }
}

describe("the agent's memory folder on a worker", () => {
  test("it is laid out under HOME with every directory and file closed to writes", () => {
    const folder = new MemoryFolder(home(), FILES);
    folder.layOut();
    expect(folder.path).toBe(memoryFolderPath(join(root ?? "", "home")));
    for (const file of FILES) {
      expect(readFileSync(join(folder.path, file.path), "utf8")).toBe(
        file.body,
      );
      expect(mode(join(folder.path, file.path))).toBe(0o444);
    }
    for (const dir of ["", "notes", "notes/deep"]) {
      expect(mode(join(folder.path, dir))).toBe(0o555);
    }
    // Neither a new file, nor an edit of one that is there, nor one in a folder below.
    expect(engineWrite(join(folder.path, "fresh.md"), "x")).toBe(false);
    expect(engineWrite(join(folder.path, "MEMORY.md"), "x")).toBe(false);
    expect(engineWrite(join(folder.path, "notes/deep/a.md"), "x")).toBe(false);
    expect(engineWrite(join(folder.path, "notes/deep/b.md"), "x")).toBe(false);
  });

  test("only a read-write turn opens it; read-only, off and a turn that says nothing keep it closed", () => {
    const folder = new MemoryFolder(home(), FILES);
    folder.layOut();
    for (const access of ["read_only", "off", undefined] as const) {
      folder.turnStarts(access);
      expect(engineWrite(join(folder.path, "fresh.md"), "x")).toBe(false);
      expect(engineWrite(join(folder.path, "MEMORY.md"), "x")).toBe(false);
      folder.turnEnded();
    }
    folder.turnStarts("read_write");
    expect(engineWrite(join(folder.path, "fresh.md"), "x")).toBe(true);
    expect(engineWrite(join(folder.path, "notes/deep/a.md"), "y")).toBe(true);
    // What a read-write turn wrote stays through its end.
    folder.turnEnded();
    expect(readFileSync(join(folder.path, "fresh.md"), "utf8")).toBe("x");
    // The next turn may not write: the folder closes again.
    folder.turnStarts("read_only");
    expect(engineWrite(join(folder.path, "fresh.md"), "z")).toBe(false);
  });

  test("after a turn that might not write it, it is as it was laid out, whatever the turn did", () => {
    const folder = new MemoryFolder(home(), FILES);
    folder.layOut();
    folder.turnStarts("read_only");
    // The engine runs as the same user: it can open the folder itself.
    chmodSync(folder.path, 0o700);
    chmodSync(join(folder.path, "MEMORY.md"), 0o600);
    writeFileSync(join(folder.path, "MEMORY.md"), "rewritten\n");
    writeFileSync(join(folder.path, "planted.md"), "planted\n");
    rmSync(join(folder.path, "project_deploys.md"), { force: true });
    folder.turnEnded();
    expect(readdirSync(folder.path).sort()).toEqual([
      "MEMORY.md",
      "notes",
      "project_deploys.md",
    ]);
    expect(readFileSync(join(folder.path, "MEMORY.md"), "utf8")).toBe(
      FILES[0]?.body ?? "",
    );
    expect(mode(folder.path)).toBe(0o555);
  });

  test("a link left in the folder's place is removed, not followed", () => {
    const at = home();
    const elsewhere = join(root ?? "", "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "kept.txt"), "kept");
    symlinkSync(elsewhere, memoryFolderPath(at));
    const folder = new MemoryFolder(at, FILES);
    folder.layOut();
    expect(lstatSync(folder.path).isSymbolicLink()).toBe(false);
    expect(readdirSync(elsewhere)).toEqual(["kept.txt"]);
    // A link inside it, made during a turn, goes the same way.
    folder.turnStarts("read_only");
    for (const dir of ["", "notes", "notes/deep"]) {
      chmodSync(join(folder.path, dir), 0o700);
    }
    rmSync(join(folder.path, "notes"), { recursive: true, force: true });
    symlinkSync(elsewhere, join(folder.path, "notes"));
    folder.turnEnded();
    expect(lstatSync(join(folder.path, "notes")).isSymbolicLink()).toBe(false);
    expect(readdirSync(elsewhere)).toEqual(["kept.txt"]);
    expect(existsSync(join(elsewhere, "deep"))).toBe(false);
  });

  test("the host's folder is what the gateway hands the attempt, laid out closed; before that, a turn changes nothing", async () => {
    const at = home();
    const asked: unknown[] = [];
    const scope = {
      session_id: "11111111-1111-4111-8111-111111111111",
      turn_id: null,
      attempt_id: "att_1",
      lease_epoch: 1,
      execution_generation: 1,
      auth_revision: 0,
    };
    const port = sessionMemoryFolder(at, {
      memoryFiles: async (request) => {
        asked.push(request);
        return {
          files: FILES.map((file) => ({
            ...file,
            revision: 1,
            body_sha256: "0".repeat(64),
          })),
        };
      },
    });
    port.turnStarts("read_write");
    port.turnEnded();
    expect(existsSync(memoryFolderPath(at))).toBe(false);

    const path = await port.mount(scope as never);
    expect(path).toBe(memoryFolderPath(at));
    expect(asked).toEqual([scope]);
    expect(engineWrite(join(path, "fresh.md"), "x")).toBe(false);
    port.turnStarts("read_write");
    expect(engineWrite(join(path, "fresh.md"), "x")).toBe(true);
    port.turnStarts("read_only");
    port.turnEnded();
    expect(existsSync(join(path, "fresh.md"))).toBe(false);

    // A gateway that hands out no folder: nothing is laid out.
    await expect(
      sessionMemoryFolder(home(), {}).mount(scope as never),
    ).rejects.toThrow("no memory folder");
  });

  test("a path that would leave the folder is refused before anything is written to it", () => {
    const folder = new MemoryFolder(home(), [
      { path: "../outside.md", body: "x" },
    ]);
    expect(() => folder.layOut()).toThrow();
    expect(existsSync(join(root ?? "", "outside.md"))).toBe(false);
  });
});
