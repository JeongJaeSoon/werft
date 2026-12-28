import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import {
  BundleArchiveError,
  bundleDigest,
  CodedError,
  unpackBundleTar,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { failedWith, loggedAs } from "./message-of.ts";

// Provisional until the start-latency measurement says what a bundle may cost.
const MAX_BUNDLE_BYTES = 32 * 1024 * 1024;

const RETRY_INITIAL_MS = 500;
const RETRY_MAX_MS = 8_000;

/** A bundle that cannot be published; retrying the same bytes would not help. */
export class ExtensionBundleError extends CodedError {
  constructor(message: string) {
    super("EXTENSION_INVALID", message);
  }
}

function notWritten(label: string, error: unknown): ExtensionBundleError {
  const { text, logged } = failedWith(label, error);
  return loggedAs(new ExtensionBundleError(text), logged);
}

export type ExtensionBundleRef = {
  name: string;
  digest: string;
  /** The plugin name the engine is given in place of the manifest's own. */
  plugin_name?: string | undefined;
};

export function publishedBundlePath(home: string, digest: string): string {
  return join(home, ".ext", digest);
}

/** The tree the engine loads: the bundle's own, or its renamed copy. */
export function extensionBundlePath(
  home: string,
  bundle: Pick<ExtensionBundleRef, "digest" | "plugin_name">,
): string {
  return bundle.plugin_name === undefined
    ? publishedBundlePath(home, bundle.digest)
    : join(home, ".ext", `${bundle.digest}.${bundle.plugin_name}`);
}

export type PublishExtensionBundlesOptions = {
  /** The image's HOME (a tmpfs): bundles land under `<home>/.ext/<digest>/`. */
  home: string;
  attemptId: string;
  bundles: readonly ExtensionBundleRef[];
  gateway: Pick<WorkerGatewayClient, "extensionBundle">;
  /** The startup budget: aborting it ends the retries. */
  signal: AbortSignal;
  maxBytes?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Makes every bundle of the claim available read-only at
 * `<home>/.ext/<digest>/`. Each is staged in `.tmp-*`, its content hash is
 * recomputed from the bytes received, and only a match is renamed into place,
 * so a published directory is always the bundle the claim named. A bundle
 * the claim renames is copied from that tree to
 * `<home>/.ext/<digest>.<plugin name>/` with only its manifest's name changed.
 */
export async function publishExtensionBundles(
  options: PublishExtensionBundlesOptions,
): Promise<string[]> {
  const root = join(options.home, ".ext");
  prepareRoot(options.home, root);
  const published: string[] = [];
  for (const bundle of options.bundles) {
    const target = publishedBundlePath(options.home, bundle.digest);
    if (
      !isIntact(target, bundle.digest, options.maxBytes ?? MAX_BUNDLE_BYTES)
    ) {
      discard(target);
      const tar = await download(options, bundle);
      place(options.home, root, target, bundle, tar);
    }
    if (bundle.plugin_name === undefined) {
      published.push(target);
      continue;
    }
    const renamed = extensionBundlePath(options.home, bundle);
    discard(renamed);
    copyRenamed(options.home, root, target, renamed, bundle);
    published.push(renamed);
  }
  return published;
}

/**
 * `<home>/.ext` must be a real directory of ours: a symlink there could carry
 * every bundle into the workspace, and so into the next checkpoint. Staging
 * directories a killed start left behind are swept.
 */
function prepareRoot(home: string, root: string): void {
  let info = lstatOrNull(root);
  if (info === null) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    info = lstatSync(root);
  }
  const uid = process.getuid?.();
  if (!info.isDirectory() || (uid !== undefined && info.uid !== uid)) {
    throw new ExtensionBundleError(
      `${root} is not a directory of this worker; extension bundles are not published through it`,
    );
  }
  const inside = realpathSync(root).startsWith(`${realpathSync(home)}${sep}`);
  if (!inside) {
    throw new ExtensionBundleError(`${root} resolves outside ${home}`);
  }
  for (const name of readdirSync(root)) {
    if (name.startsWith(".tmp-")) discard(join(root, name));
  }
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function isIntact(target: string, digest: string, maxBytes: number): boolean {
  const files: { path: string; mode: number; sha256: string }[] = [];
  let total = 0;
  const walk = (dir: string, prefix: string): boolean => {
    if ((statOf(dir)?.mode ?? 0o222) & 0o222) return false;
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      const info = statOf(path);
      if (info === null || (info.mode & 0o222) !== 0) return false;
      const relative = prefix === "" ? entry : `${prefix}/${entry}`;
      if (info.isDirectory()) {
        if (!walk(path, relative)) return false;
      } else if (info.isFile()) {
        total += info.size;
        if (info.size > maxBytes || total > maxBytes) return false;
        files.push({
          path: relative,
          mode: (info.mode & 0o111) !== 0 ? 0o755 : 0o644,
          sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        });
      } else {
        return false;
      }
    }
    return true;
  };
  try {
    const top = lstatOrNull(target);
    if (top === null || !top.isDirectory()) return false;
    return walk(target, "") && bundleDigest(files) === digest;
  } catch {
    return false;
  }
}

const statOf = (path: string) => lstatOrNull(path);

async function download(
  options: PublishExtensionBundlesOptions,
  bundle: ExtensionBundleRef,
): Promise<Uint8Array> {
  const fetchTar = options.gateway.extensionBundle?.bind(options.gateway);
  const label = `extension ${bundle.name} (${bundle.digest.slice(0, 12)})`;
  if (fetchTar === undefined) {
    throw new ExtensionBundleError(
      `${label}: the gateway client cannot fetch bundles`,
    );
  }
  const sleep = options.sleep ?? pause;
  let delay = RETRY_INITIAL_MS;
  for (;;) {
    try {
      return await fetchTar(options.attemptId, bundle.digest, {
        maxBytes: options.maxBytes ?? MAX_BUNDLE_BYTES,
        signal: options.signal,
      });
    } catch (error) {
      if (!(error instanceof WorkerGatewayRequestError)) throw error;
      if (!error.retryable) {
        throw new ExtensionBundleError(`${label}: ${error.message}`);
      }
      if (!options.signal.aborted) await sleep(delay, options.signal);
      if (options.signal.aborted) {
        throw new ExtensionBundleError(
          `${label}: the startup budget ran out while retrying (${error.message})`,
        );
      }
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    }
  }
}

function safePath(path: string): boolean {
  return (
    path !== "" &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    path
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function place(
  home: string,
  root: string,
  target: string,
  bundle: ExtensionBundleRef,
  tar: Uint8Array,
): void {
  const label = `extension ${bundle.name} (${bundle.digest.slice(0, 12)})`;
  let staged: string | undefined;
  try {
    let entries: ReturnType<typeof unpackBundleTar>;
    try {
      entries = unpackBundleTar(tar);
    } catch (error) {
      if (error instanceof BundleArchiveError) {
        throw new ExtensionBundleError(`${label}: ${error.message}`);
      }
      throw error;
    }
    const seen = new Set<string>();
    const files = entries.map((entry) => {
      if (entry.kind !== "file") {
        throw new ExtensionBundleError(
          `${label}: ${entry.path} is a ${entry.kind}, only regular files are published`,
        );
      }
      if (!safePath(entry.path) || seen.has(entry.path)) {
        throw new ExtensionBundleError(
          `${label}: path ${JSON.stringify(entry.path)} is unsafe or repeated`,
        );
      }
      seen.add(entry.path);
      const mode = (entry.mode & 0o111) !== 0 ? 0o755 : 0o644;
      return {
        path: entry.path,
        mode,
        bytes: entry.bytes,
        sha256: createHash("sha256").update(entry.bytes).digest("hex"),
      };
    });
    const actual = bundleDigest(files);
    if (actual !== bundle.digest) {
      throw new ExtensionBundleError(
        `${label}: the bytes received hash to ${actual.slice(0, 12)}, not the claimed digest`,
      );
    }
    staged = mkdtempSync(join(root, `.tmp-${randomBytes(4).toString("hex")}-`));
    const dirs = new Set<string>([staged]);
    for (const file of files) {
      const at = join(staged, file.path);
      for (
        let dir = dirname(at);
        dir !== staged && !dirs.has(dir);
        dir = dirname(dir)
      ) {
        dirs.add(dir);
      }
      mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
      writeFileSync(at, file.bytes, { flag: "wx", mode: 0o600 });
      chmodSync(at, file.mode === 0o755 ? 0o555 : 0o444);
    }
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
      chmodSync(dir, 0o555);
    }
    renameSync(staged, target);
    staged = target;
    if (!realpathSync(target).startsWith(`${realpathSync(home)}${sep}`)) {
      throw new ExtensionBundleError(`${label}: published outside ${home}`);
    }
    staged = undefined;
  } catch (error) {
    if (staged !== undefined) discard(staged);
    if (error instanceof ExtensionBundleError) throw error;
    throw notWritten(label, error);
  }
}

function copyRenamed(
  home: string,
  root: string,
  source: string,
  target: string,
  bundle: ExtensionBundleRef,
): void {
  const label = `extension ${bundle.name} (${bundle.digest.slice(0, 12)})`;
  let staged: string | undefined;
  try {
    staged = mkdtempSync(join(root, `.tmp-${randomBytes(4).toString("hex")}-`));
    const dirs: string[] = [staged];
    const copy = (from: string, to: string) => {
      for (const entry of readdirSync(from, { withFileTypes: true })) {
        const at = join(to, entry.name);
        if (entry.isDirectory()) {
          mkdirSync(at, { mode: 0o700 });
          dirs.push(at);
          copy(join(from, entry.name), at);
        } else if (entry.isFile()) {
          const mode = lstatSync(join(from, entry.name)).mode;
          writeFileSync(at, readFileSync(join(from, entry.name)), {
            flag: "wx",
            mode: 0o600,
          });
          chmodSync(at, (mode & 0o111) !== 0 ? 0o555 : 0o444);
        } else {
          throw new ExtensionBundleError(
            `${label}: ${entry.name} is not a regular file`,
          );
        }
      }
    };
    copy(source, staged);
    const manifestPath = join(staged, ".claude-plugin", "plugin.json");
    let manifest: unknown;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      throw new ExtensionBundleError(`${label}: no readable plugin manifest`);
    }
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      Array.isArray(manifest)
    ) {
      throw new ExtensionBundleError(
        `${label}: the plugin manifest is not an object`,
      );
    }
    rmSync(manifestPath);
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifest, name: bundle.plugin_name }),
      { flag: "wx", mode: 0o444 },
    );
    for (const dir of dirs.sort((a, b) => b.length - a.length)) {
      chmodSync(dir, 0o555);
    }
    renameSync(staged, target);
    staged = target;
    if (!realpathSync(target).startsWith(`${realpathSync(home)}${sep}`)) {
      throw new ExtensionBundleError(`${label}: published outside ${home}`);
    }
    staged = undefined;
  } catch (error) {
    if (staged !== undefined) discard(staged);
    if (error instanceof ExtensionBundleError) throw error;
    throw notWritten(label, error);
  }
}

function discard(path: string): void {
  // A symlink or file is removed as itself; chmod would follow the link.
  if (!lstatOrNull(path)?.isDirectory()) {
    rmSync(path, { force: true });
    return;
  }
  const open = (dir: string) => {
    try {
      chmodSync(dir, 0o700);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) open(join(dir, entry.name));
      }
    } catch {}
  };
  open(path);
  rmSync(path, { recursive: true, force: true });
}
