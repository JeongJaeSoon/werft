import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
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
  if (packages === null || scratch === undefined) {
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
  await writeFile(join(root, MANIFEST), JSON.stringify(manifest));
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
  const exited = exitOf(tar);
  let size = 0;
  let bytes = 0;
  const hash = createHash("sha256");
  await pipeline(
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
  const code = await exited;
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
  /** `packages` have nothing in them yet, and take the place they had. */
  first: boolean;
  scratch: string;
  signal: AbortSignal;
}): Promise<void> {
  const { root, home, body, sha256, first, scratch, signal } = of;
  const tar = spawn("tar", ["-xf", "-", "-C", scratch], {
    signal,
    stdio: ["pipe", "ignore", "ignore"],
  });
  const exited = exitOf(tar);
  const hash = createHash("sha256");
  await pipeline(
    async function* () {
      for await (const chunk of body) {
        hash.update(chunk);
        // A store may fill the same buffer again for the next one.
        yield Buffer.from(chunk);
      }
    },
    createZstdDecompress(),
    tar.stdin,
    { signal },
  );
  const code = await exited;
  if (code !== 0) throw new Error(`tar exited with ${code}`);
  if (hash.digest("hex") !== sha256) {
    throw new Error("The prepared files are not the ones that were kept");
  }
  const { packages, paths } = JSON.parse(
    await readFile(join(scratch, MANIFEST), "utf8"),
  ) as Manifest;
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

/** Everything of `from` that `to` has nothing in the place of. */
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
      seen(chunk);
      done(null, chunk);
    },
  });

const exitOf = (child: ReturnType<typeof spawn>) =>
  new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
