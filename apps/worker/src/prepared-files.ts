import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdCompress, createZstdDecompress } from "node:zlib";
import type { ImmutableObjectSource } from "@werft-ai/runtime-core";
import { PACKAGE_DIRECTORIES } from "./package-managers.ts";
import { runGit, workerScratch } from "./workspace.ts";

const MANIFEST = ".git/werft-prepared.json";
const MANIFEST_MAX_BYTES = 8 * 1024 * 1024;
/** As `placePackageDirectories` names it. */
const PACKAGES = /^werft-packages-[A-Za-z0-9]+$/;
/** What a package manager writes of a run, not of a package. */
const OF_ONE_RUN = new Set(["tmp", "_logs"]);

type Manifest = {
  /** The name of `placePackageDirectories`' scratch folder. */
  packages: string;
  /** What goes back into the workspace, each whole or not at all. */
  paths: string[];
};

const readLocally = (root: string, args: string[], signal: AbortSignal) =>
  runGit(args, {
    cwd: root,
    network: null,
    overrides: [],
    redact: (text: string) => text,
    signal,
  });

async function ignoredIn(
  root: string,
  whole: boolean,
  signal: AbortSignal,
): Promise<string[]> {
  const args = ["ls-files", "-z", "--others", "--ignored"];
  const { code, stdout, stderr } = await readLocally(
    root,
    [...args, "--exclude-standard", ...(whole ? ["--directory"] : [])],
    signal,
  );
  if (code !== 0) throw new Error(`git ls-files failed: ${stderr}`);
  return stdout.split("\0").filter((path) => path !== "");
}

/** A file of settings or a log, which a build may have copied; not a package's. */
const leftOut = (path: string) =>
  !path.includes("node_modules/") &&
  path
    .split("/")
    .some((part) => /^\.env(\.|$)/.test(part) || part.endsWith(".log"));

/** Where HOME's package directories are; null where they are in HOME itself. */
async function packagesOf(home: string): Promise<string | null> {
  const first = PACKAGE_DIRECTORIES[0];
  const place = await readlink(join(home, first)).catch(() => null);
  return place === null ? null : dirname(place);
}

/** What the tree is known to hold of itself: links in it lead nowhere. */
const inPlace = async (root: string, path: string) =>
  (await realpath(join(root, path)).catch(() => null)) === join(root, path);

/**
 * The list of a preparation, whose commands could have written all of it and
 * made every folder around it: read as no more than it may be, and refused
 * whole where one path of it would take from, or put, anywhere but the
 * workspace's own folders.
 */
async function manifestIn(
  scratch: string,
  root: string,
  signal: AbortSignal,
): Promise<Manifest> {
  const refused = (what: string) =>
    new Error(`The prepared files' list is not one: ${what}`);
  if (!(await inPlace(scratch, ".git"))) throw refused("its folder");
  const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants;
  const file = await open(
    join(scratch, MANIFEST),
    O_RDONLY | O_NONBLOCK | O_NOFOLLOW,
  );
  let text: string;
  try {
    const found = await file.stat();
    if (!found.isFile() || found.size > MANIFEST_MAX_BYTES) {
      throw refused("its file");
    }
    text = await file.readFile("utf8");
  } finally {
    await file.close();
  }
  const { packages, paths } = JSON.parse(text) as Partial<
    Record<keyof Manifest, unknown>
  >;
  if (typeof packages !== "string" || !PACKAGES.test(packages)) {
    throw refused("its packages");
  }
  if (!Array.isArray(paths)) throw refused("its paths");
  const downloaded = join(".git", packages);
  if (
    (await found(join(scratch, downloaded))) !== null &&
    !(await inPlace(scratch, downloaded))
  ) {
    throw refused("its packages");
  }
  for (const path of paths) {
    signal.throwIfAborted();
    if (typeof path !== "string" || !(await movable(path, scratch, root))) {
      throw refused("a path");
    }
  }
  return { packages, paths };
}

/** Whether the folders `path` is in are folders on both sides, none of git's. */
async function movable(
  path: string,
  scratch: string,
  root: string,
): Promise<boolean> {
  const parts = path.split("/");
  if (parts.some((part) => /^(|\.|\.\.|\.git)$/i.test(part))) return false;
  const folders = parts.slice(0, -1);
  if (!(await inPlace(scratch, folders.join("/")))) return false;
  // Those the workspace has not are made.
  while (folders.length > 0 && (await found(join(root, ...folders))) === null) {
    folders.pop();
  }
  return inPlace(root, folders.join("/"));
}

/**
 * What the commands left behind, as one compressed file: what git ignores in
 * the workspace, which is what they installed and built, and what the package
 * managers downloaded. Tracked files are the repository's and are not in it.
 */
export async function packPrepared(of: {
  root: string;
  home: string;
  signal: AbortSignal;
}): Promise<{ file: ImmutableObjectSource; size: number }> {
  const { root, home, signal } = of;
  const packages = await packagesOf(home);
  const scratch = await workerScratch(root, "prepared");
  if (
    packages === null ||
    !PACKAGES.test(basename(packages)) ||
    scratch === undefined
  ) {
    throw new Error("The workspace has no place for what was downloaded");
  }
  const files = (await ignoredIn(root, false, signal)).filter(
    (path) => !leftOut(path),
  );
  for (const name of PACKAGE_DIRECTORIES) {
    for (const entry of await readdir(join(packages, name))) {
      if (OF_ONE_RUN.has(entry)) continue;
      files.push(join(".git", basename(packages), name, entry));
    }
  }
  const manifest: Manifest = {
    packages: basename(packages),
    paths: (await ignoredIn(root, true, signal))
      .map((path) => path.replace(/\/$/, ""))
      .filter((path) => !leftOut(path)),
  };
  // Whatever a command left there, a link among them, is not written through.
  await rm(join(root, MANIFEST), { recursive: true, force: true });
  await writeFile(join(root, MANIFEST), JSON.stringify(manifest), {
    flag: "wx",
  });
  const list = join(scratch, "files");
  await writeFile(
    list,
    [MANIFEST, ...files].map((path) => `${path}\0`).join(""),
  );
  const archive = join(scratch, "files.tar.zst");

  const tar = spawn("tar", ["-cf", "-", "-C", root, "--null", "-T", list], {
    signal,
    stdio: ["ignore", "pipe", "ignore"],
  });
  let size = 0;
  let bytes = 0;
  const hash = createHash("sha256");
  const written = pipeline(
    tar.stdout,
    passing((chunk) => {
      size += chunk.length;
    }),
    createZstdCompress(),
    passing((chunk) => {
      bytes += chunk.length;
      hash.update(chunk);
    }),
    createWriteStream(archive),
    { signal },
  );
  // 1: a file changed while it was read, as a daemon a command left would do.
  const code = await exitBeside(written, tar);
  if (code !== 0 && code !== 1) throw new Error(`tar exited with ${code}`);
  return {
    file: {
      bytes,
      sha256: hash.digest("hex"),
      open: () => createReadStream(archive),
    },
    size,
  };
}

/**
 * Puts a preparation's files in place. Nothing of it is seen before all of it
 * arrived and its digest is the one the server named; what the workspace
 * holds already stays as it is.
 */
export async function unpackPrepared(of: {
  root: string;
  home: string;
  body: AsyncIterable<Uint8Array>;
  sha256: string;
  /** What they take once unpacked; more is not written. */
  size: number;
  /** `packages` have nothing in them yet, and take the place they had. */
  first: boolean;
  scratch: string;
  /** Nothing is put in place before it resolves, or once it rejects. */
  confirmed: Promise<void>;
  signal: AbortSignal;
}): Promise<void> {
  const { home, body, sha256, size, first, signal } = of;
  const [root, scratch] = await Promise.all([
    realpath(of.root),
    realpath(of.scratch),
  ]);
  const tar = spawn("tar", ["-xf", "-", "-C", scratch], {
    signal,
    stdio: ["pipe", "ignore", "ignore"],
  });
  const hash = createHash("sha256");
  let read = false;
  let unpacked = 0;
  const written = pipeline(
    async function* () {
      for await (const chunk of body) {
        hash.update(chunk);
        // A store may fill the same buffer again for the next one.
        yield Buffer.from(chunk);
      }
      read = true;
    },
    createZstdDecompress(),
    passing((chunk) => {
      unpacked += chunk.length;
      if (unpacked > size) throw new Error("The prepared files are too large");
    }),
    tar.stdin,
    { signal },
  );
  // `tar` may be gone before its input is known to have ended. Whether it was
  // sent everything is the digest's to say. What it writes is another matter:
  // output that closes early may lack something.
  const closedByTar = (error: unknown) =>
    read &&
    (error as NodeJS.ErrnoException | null)?.code ===
      "ERR_STREAM_PREMATURE_CLOSE";
  const code = await exitBeside(written, tar, closedByTar);
  if (code !== 0) throw new Error(`tar exited with ${code}`);
  if (hash.digest("hex") !== sha256) {
    throw new Error("The prepared files are not the ones that were kept");
  }
  const { packages, paths } = await manifestIn(scratch, root, signal);
  await of.confirmed;
  for (const path of paths) {
    await moveUnlessThere(join(scratch, path), join(root, path));
  }
  const now = await packagesOf(home);
  if (now === null) return;
  // What was built and installed names the folder it was made in, so the
  // folder is found under that name again.
  const before = join(root, ".git", packages);
  if (first) {
    await rename(now, before);
    await symlink(before, now);
  } else if ((await found(before)) === null) await symlink(now, before);
  const downloaded = join(scratch, ".git", packages);
  if ((await found(downloaded)) !== null) await merge(downloaded, before);
}

const found = (path: string) => lstat(path).catch(() => null);

async function moveUnlessThere(from: string, to: string): Promise<void> {
  const moved = await found(from);
  if (moved === null || (await found(to)) !== null) return;
  await mkdir(dirname(to), { recursive: true });
  // Go keeps its modules read-only, and such a folder does not move.
  const closed = moved.isDirectory() && (moved.mode & 0o200) === 0;
  if (closed) await chmod(from, moved.mode | 0o200);
  await rename(from, to);
  if (closed) await chmod(to, moved.mode);
}

/** Moves into `to` what it has nothing in the place of. */
async function merge(from: string, to: string): Promise<void> {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    const there = await found(target);
    if (entry.isDirectory() && there?.isDirectory()) {
      await merge(source, target);
    } else await moveUnlessThere(source, target);
  }
}

const passing = (seen: (chunk: Uint8Array) => void) =>
  new Transform({
    transform(chunk, _, done) {
      try {
        seen(chunk);
        done(null, chunk);
      } catch (error) {
        done(error as Error);
      }
    },
  });

/**
 * How `tar` ended, once it has and `streams` are through. Both are waited for
 * whichever fails: nothing is left writing, and no failure goes unheard but
 * one that is `harmless` beside a `tar` that ended well.
 */
async function exitBeside(
  streams: Promise<void>,
  tar: ReturnType<typeof spawn>,
  harmless: (error: unknown) => boolean = () => false,
): Promise<number | null> {
  const exited = new Promise<number | null>((resolve, reject) => {
    tar.once("error", (error) => {
      // One that was stopped still has to end.
      if (tar.pid === undefined) reject(error);
    });
    tar.once("close", resolve);
  });
  const [sent, exit] = await Promise.allSettled([streams, exited]);
  const well = exit.status === "fulfilled" && exit.value === 0;
  if (sent.status === "rejected" && !(well && harmless(sent.reason))) {
    throw sent.reason;
  }
  if (exit.status === "rejected") throw exit.reason;
  return exit.value;
}
