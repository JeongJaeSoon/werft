import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import type {
  WorkspaceBundleFile,
  WorkspaceBundleVerifier,
  WorkspaceDiff,
  WorkspaceDiffBase,
  WorkspaceDiffFile,
} from "@werft-ai/platform";
import {
  CHECKPOINT_INDEX_REF,
  checkpointBundleRefs,
  gitBundleOffersFrom,
  MAX_CHECKPOINT_SOURCES,
  manifestSourcesOf,
  OutsideError,
  PEELED_REF_FORMAT,
  peeledCommits,
  readGitBundleHeader,
} from "@werft-ai/runtime-core";

import {
  defaultGitRunner,
  FETCH_CHECK_GIT_CONFIG,
  type GitCommandResult,
  type GitCommandRunner,
  type GitResourceLimits,
  gitConfigArgs,
  gitConfigEnv,
  UNTRUSTED_GIT_CONFIG,
  UNTRUSTED_GIT_ENV,
} from "@werft-ai/system";

export type GitWorkspaceBundleVerifierOptions = {
  /**
   * Ceiling for all the gits that count a commit's changes together. Past
   * it the changes are not counted; the verdict stands.
   */
  readonly diffTimeoutMs?: number;
  readonly gitRunner?: GitCommandRunner;
  /**
   * Address space each git process may use. What bounds a bundle's cost is
   * its largest object, not its size on the wire: index-pack holds a delta's
   * base and result whole, and a delta header declares whatever result size
   * it likes.
   */
  readonly maxGitMemoryBytes?: number;
  /**
   * Most objects a pack may declare before it is refused unread. The byte
   * ceiling the service applies bounds the input, not the work: a pack of
   * tiny deltas can declare millions of objects, and index-pack's memory
   * and index size grow with the count, not the bytes. Real workspaces at
   * the byte ceiling hold thousands, so the default leaves a wide margin.
   */
  readonly maxPackObjects?: number;
  /**
   * Where the throwaway repository lives; defaults to the OS temp directory.
   * Tests point it at a directory they can list to prove nothing is left.
   */
  readonly tempRoot?: string;
  /**
   * Ceiling for each git invocation on a bundle of up to
   * `GIT_VERIFY_TIMEOUT_REFERENCE_BYTES`; a larger one gets proportionally
   * more (`gitVerifyTimeoutMs`). A git still running past that is wedged,
   * not busy.
   */
  readonly timeoutMs?: number;
};

export const DEFAULT_GIT_VERIFY_TIMEOUT_MS = 60_000;
export const DEFAULT_GIT_DIFF_TIMEOUT_MS = 20_000;
/**
 * What `verify` checks and refuses, as a number. A pass is remembered only
 * under the version it was made with (`version`), so raise this with any
 * change to those: the checks below, the structural read they start from
 * (`gitBundleOffersFrom`, `checkpointBundleRefs`, `manifestSourcesOf`), the
 * git commands and their configuration. Limits and git's own version are in
 * the version already.
 */
export const GIT_BUNDLE_VERIFIER_RULES = 3;
/**
 * The refs one capture writes at most: HEAD's commit, the worktree, the
 * index, the instructions, a branch, its upstream and the source branches.
 */
const CAPTURE_REFS = MAX_CHECKPOINT_SOURCES + 6;
/** A bundle's header is at most a mebibyte; the pack's magic follows it. */
const BUNDLE_HEADER_ROOM_BYTES = 1024 * 1024 + 16;
/**
 * The bundle size the fixed timeout covers; larger bundles receive time in
 * direct proportion through `gitVerifyTimeoutMs`.
 */
const GIT_VERIFY_TIMEOUT_REFERENCE_BYTES = 256 * 1024 * 1024;

/**
 * Each git's timeout, and so its CPU limit, for a bundle of `bytes`:
 * `timeoutMs` up to the reference size, and the same time per byte above it.
 */
export function gitVerifyTimeoutMs(
  bytes: number,
  timeoutMs = DEFAULT_GIT_VERIFY_TIMEOUT_MS,
): number {
  return Math.max(
    timeoutMs,
    Math.ceil((bytes / GIT_VERIFY_TIMEOUT_REFERENCE_BYTES) * timeoutMs),
  );
}
const DEFAULT_MAX_PACK_OBJECTS = 1_000_000;
/**
 * 1.5 GiB. Git may hold a base and resolved result near
 * `core.bigFileThreshold` at once. The cap leaves margin for that valid case
 * and refuses multi-gigabyte results declared by a small delta.
 */
export const DEFAULT_MAX_GIT_MEMORY_BYTES = 1536 * 1024 * 1024;

/**
 * Headroom over the largest file git should write, for what the estimate in
 * `gitLimits` does not itemise (index-pack's temporary names, the ref files).
 */
const FILE_SIZE_SLACK_BYTES = 1024 * 1024;

/**
 * `git check-ref-format`'s rules, so that any name git itself would write
 * into a bundle passes and anything git would reject in a refspec never
 * reaches one: `HEAD`, or a `refs/`-rooted path whose components are
 * non-empty, do not start with a dot, do not end with a dot or `.lock`, and
 * contain no control character, space, `~`, `^`, `:`, `?`, `*`, `[`,
 * backslash, `..` or `@{`. A leading dash is refused as well, so the name
 * can never read as an option.
 */
export function gitRefNameAcceptable(ref: string): boolean {
  if (ref === "HEAD") return true;
  if (!ref.startsWith("refs/") || ref.endsWith("/")) return false;
  if (ref.startsWith("-") || ref.includes("..") || ref.includes("@{")) {
    return false;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: git's rule
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(ref)) return false;
  return ref
    .split("/")
    .every(
      (component) =>
        component.length > 0 &&
        !component.startsWith(".") &&
        !component.endsWith(".") &&
        !component.endsWith(".lock"),
    );
}

/**
 * The git-backed `WorkspaceBundleVerifier`: proves the bundle's pack really
 * holds the commit it claims, which is the one thing bytes alone cannot show.
 *
 * `git bundle verify` only reads the header, so a pack whose header was
 * rewritten passes it. A fetch into an empty bare repository does not: git
 * indexes every object, fsck-checks it, and then walks from the ref tip to
 * make sure every reachable object arrived. `rev-list --objects` afterwards
 * repeats that walk for the commit the manifest pinned, so the verdict covers
 * the pinned commit rather than whichever ref the bundle happened to name. A
 * chain that leaves out the history its remote has (`needs`) cannot be
 * fetched; `openLightChain` settles the same without the remote.
 *
 * Two kinds of failure, kept apart because the service turns a verdict into
 * a permanent rejection and a throw into a retryable outage. Git refusing the
 * pack — a missing or corrupt object, a tip the pack did not deliver — is a
 * verdict about the bundle and comes back `unusable`. Everything else — no
 * temp space, no git binary, a spawn failure, a repository that would not
 * initialise, a git killed by a signal or by the timeout, a git or helper
 * that ran out of the memory, file size or CPU it is allowed, or a failure
 * this code does not recognise — is thrown, so a healthy checkpoint is never
 * retired over a full disk or a busy host. Recognition is by git's own
 * wording under `LC_ALL=C`; the list is git's refusals, not the OS errors, so
 * that an unknown message errs toward a retry rather than a rejection.
 *
 * Running out of a limit is a fault rather than a verdict for the same
 * reason the timeout is: "Out of memory" reads the same whether the pack
 * asked for too much or the host had too little, and a limit sized wrong
 * must not retire a healthy checkpoint for good. A hostile bundle is retried
 * instead, and every retry costs no more than the limits allow.
 *
 * Nothing about this run outlives it: the repository is created under a fresh
 * temp directory and removed whichever way the run ends.
 */
export function createGitWorkspaceBundleVerifier(
  options: GitWorkspaceBundleVerifierOptions = {},
): WorkspaceBundleVerifier {
  const gitRunner = options.gitRunner ?? defaultGitRunner;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_VERIFY_TIMEOUT_MS;
  const maxPackObjects = options.maxPackObjects ?? DEFAULT_MAX_PACK_OBJECTS;
  const maxGitMemoryBytes =
    options.maxGitMemoryBytes ?? DEFAULT_MAX_GIT_MEMORY_BYTES;
  const diffTimeoutMs = options.diffTimeoutMs ?? DEFAULT_GIT_DIFF_TIMEOUT_MS;
  const policy = JSON.stringify({
    maxGitMemoryBytes,
    maxPackObjects,
    timeoutMs,
  });
  let version: Promise<string> | undefined;
  return {
    policy,
    version() {
      // A newer git may refuse what an older one passed, so the git that
      // runs is named too. Asked once; a failure is not kept.
      version ??= gitRunner(["--version"], {
        clearGitEnvironment: true,
        env: { LC_ALL: "C" },
        timeoutMs,
      })
        .then((result) => {
          const git = result.stdout.trim();
          if (result.exitCode !== 0 || git.length === 0) {
            throw new OutsideError(
              "git",
              `git --version failed with exit code ${result.exitCode}: ${result.stderr.trim()}`,
            );
          }
          return JSON.stringify([GIT_BUNDLE_VERIFIER_RULES, policy, git]);
        })
        .catch((error: unknown) => {
          version = undefined;
          throw error;
        });
      return version;
    },
    async verify({
      bases = [],
      bytes,
      commit,
      diffFrom,
      key,
      needs,
      path,
      sources = [],
    }) {
      // They become git arguments and lines of a file git reads.
      const based = needs?.map((oid) => oid.toLowerCase());
      if (based?.some((oid) => !OBJECT_ID.test(oid)) === true) {
        return {
          status: "unusable",
          reason: "the manifest's remote base names what is not a commit id",
        };
      }
      // The structural read is the cheap gate: no git process for bytes that
      // are not a whole chain of bundles offering the commit, and it hands
      // back the refs to fetch and the object count each pack declares. What
      // the remote has counts as had, like an earlier link's tips.
      const earlier = new Set<string>(based);
      const links: LinkFile[] = [];
      let objects = 0;
      for (const [index, link] of [...bases, { bytes, key, path }].entries()) {
        const tip = index === bases.length;
        const offer = await gitBundleOffersFrom(
          createReadStream(link.path),
          tip ? commit : undefined,
          earlier,
        );
        const unusable = (reason: string) => ({
          status: "unusable" as const,
          reason: bases.length === 0 ? reason : `${link.key}: ${reason}`,
        });
        if (offer.status !== "offers") return unusable(offer.reason);
        const refs = [...offer.refs];
        // The ref name goes into a refspec and, if git objects to it, into
        // stderr. Only a name git itself would accept gets that far, so a
        // bundle cannot choose what the failure below looks like.
        const odd = refs.find((ref) => !gitRefNameAcceptable(ref));
        if (odd !== undefined) {
          return unusable(
            `git bundle ref name is not one git would accept: ${JSON.stringify(odd)}`,
          );
        }
        // Without a fetch to read the header, git is told each ref's object
        // by argument: only what a capture writes, and only an object id.
        if (based !== undefined && refs.length > CAPTURE_REFS) {
          return unusable(
            `Checkpoint bundle carries ${refs.length} refs, over the ${CAPTURE_REFS} a capture writes`,
          );
        }
        if (
          based !== undefined &&
          offer.tips.some((oid) => !OBJECT_ID.test(oid))
        ) {
          return unusable("git bundle lists a ref at what is not an object id");
        }
        for (const oid of offer.tips) earlier.add(oid);
        objects += offer.objects;
        links.push({
          bytes: link.bytes,
          path: link.path,
          refs,
          tips: [...offer.tips],
        });
      }
      if (objects > maxPackObjects) {
        return {
          status: "unusable",
          reason: `git bundle declares ${objects} objects, over the ${maxPackObjects} the control plane will index`,
        };
      }
      const directory = await mkdtemp(
        join(options.tempRoot ?? tmpdir(), "bundle-verify-"),
      );
      const total = links.reduce((sum, link) => sum + link.bytes, 0);
      const env = {
        // The verdict must not depend on whoever runs the control plane:
        // no user config, no system config, no prompts, and git's
        // messages in the one language `refused` below reads.
        ...UNTRUSTED_GIT_ENV,
        ...gitConfigEnv(UNTRUSTED_GIT_CONFIG),
        LC_ALL: "C",
        // Whatever git puts aside goes where the finally below removes it.
        TMPDIR: directory,
      };
      // Only a fetch completes a thin pack; a light link is indexed as it is.
      const thin = bases.length > 0 && based === undefined;
      // Each fetch gets the time its own bundle earns, and the walk over the
      // whole history the time all of them do.
      const git = (args: readonly string[], cwd: string, budgetBytes = total) =>
        gitRunner(args, {
          clearGitEnvironment: true,
          cwd,
          env,
          limits: gitLimits(
            total,
            objects,
            gitVerifyTimeoutMs(budgetBytes, timeoutMs),
            thin,
          ),
          timeoutMs: gitVerifyTimeoutMs(budgetBytes, timeoutMs),
        });
      try {
        const repository = join(directory, "repo.git");
        const init = await git(
          ["init", "--quiet", "--bare", repository],
          directory,
        );
        if (init.exitCode !== 0) {
          throw new OutsideError(
            "git",
            `git init failed with exit code ${init.exitCode}: ${init.stderr.trim()}`,
          );
        }
        // fsck on the way in rejects malformed objects; the connectivity check
        // fetch runs by default rejects a tip the pack does not deliver.
        // Maintenance is off because fetch otherwise detaches
        // `git maintenance run --auto`, which outlives this call and can
        // recreate the repository after it has been removed. One index-pack
        // thread keeps a verification to one core; left alone it takes one
        // per CPU.
        // In chain order, every ref of each, as a restore fetches them: a
        // link's tips are where the next one's prerequisites are looked for,
        // and any ref of the last may be all that lands the commit.
        if (based !== undefined) {
          const unopened = await openLightChain(git, repository, links, based);
          if (unopened !== undefined) return unopened;
        } else {
          for (const [index, link] of links.entries()) {
            const fetch = await git(
              fetchArgs(
                link.path,
                link.refs.map(
                  (ref, at) => `${ref}:refs/verify/chain/${index}/${at}`,
                ),
              ),
              repository,
              link.bytes,
            );
            if (fetch.exitCode !== 0) return refused("git fetch", fetch);
          }
        }
        // The header lets the commit be an earlier link's tip, because a tag
        // over it is just another ref there. The last link's refs are what a
        // restore checks out, so they meet the rule it applies
        // (`checkpointBundleRefs`): its worktree ref lands the commit, as a
        // ref or a tag over one.
        const last = links.length - 1;
        const landed = await git(
          [
            "for-each-ref",
            `--format=${PEELED_REF_FORMAT}`,
            `refs/verify/chain/${last}/`,
          ],
          repository,
        );
        if (landed.exitCode !== 0) return refused("git for-each-ref", landed);
        const peeled = peeledCommits(landed.stdout);
        const lastRefs = (links[last]?.refs ?? []).map(
          (ref, at) =>
            [
              ref,
              peeled.get(`refs/verify/chain/${last}/${at}`) ?? null,
            ] as const,
        );
        const index = lastRefs.find(
          ([ref]) => ref === CHECKPOINT_INDEX_REF,
        )?.[1];
        let indexParents: string[] | undefined;
        if (index !== undefined && index !== null) {
          const parents = await git(["rev-parse", `${index}^@`], repository);
          if (parents.exitCode !== 0) return refused("git rev-parse", parents);
          indexParents = parents.stdout.split("\n").filter((p) => p !== "");
        }
        const checked = checkpointBundleRefs(
          lastRefs,
          commit.toLowerCase(),
          indexParents,
        );
        if (checked.status === "invalid") {
          return {
            status: "unusable",
            reason:
              bases.length === 0 ? checked.reason : `${key}: ${checked.reason}`,
          };
        }
        const carried = manifestSourcesOf(checked.refs);
        const missing = sources.find(
          (named) =>
            !carried.some(
              (source) =>
                source.name === named.name && source.commit === named.commit,
            ),
        );
        if (missing !== undefined) {
          return {
            status: "unusable",
            reason: `the manifest's source branch ${missing.name} is not at ${missing.commit} in the bundle`,
          };
        }
        const walk = await git(
          [
            "rev-list",
            "--objects",
            "--quiet",
            `${commit}^{commit}`,
            ...sources.map((source) => `${source.commit}^{commit}`),
            ...(based === undefined ? [] : ["--not", ...based]),
            "--",
          ],
          repository,
        );
        if (walk.exitCode !== 0) return refused("git rev-list", walk);
        if (diffFrom === undefined) return { status: "restorable" };
        // A parent chain this one does not include is opened after the
        // verdict, so nothing it holds can stand in for what the chain lacks.
        const parent =
          "commit" in diffFrom && diffFrom.bundles !== undefined
            ? await offeredParent(diffFrom.bundles, diffFrom.needs).catch(
                () => undefined,
              )
            : { bytes: 0, light: false, links: [], objects: 0 };
        if (parent === undefined) return { status: "restorable", diff: null };
        // One clock for all the gits that count: each gets what is left of
        // it, and a count that has used it up stops before the next git.
        const countingDeadline = Date.now() + diffTimeoutMs;
        const counting = (args: readonly string[]) => {
          const left = countingDeadline - Date.now();
          if (left <= 0) {
            throw new Error("the count used up the time allowed for it");
          }
          return gitRunner(args, {
            clearGitEnvironment: true,
            cwd: repository,
            env,
            limits: gitLimits(
              total + parent.bytes,
              objects + parent.objects,
              left,
              thin || (!parent.light && parent.links.length > 1),
            ),
            timeoutMs: left,
          });
        };
        return {
          status: "restorable",
          diff: await countChanges(counting, {
            commit,
            from: diffFrom,
            needs: based,
            parent,
            repository,
            upstream: checked.refs.upstream?.commit ?? null,
          }),
        };
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    },
  };

  /**
   * Disk needs no total: a bundle is always unpacked by index-pack, never
   * into loose objects, so what git writes is a copy of the pack (no bigger
   * than the bundle), its index (one entry per declared object, up to 40
   * bytes each for SHA-256) and a reverse index smaller than that. Capping
   * each file at the larger of the two keeps that true of whatever git is
   * handed. A later link of a chain is a thin pack, which index-pack
   * completes with the delta bases it names from the links before it, each
   * one whole: on top of everything the chain carries, the cap leaves room
   * for one base as large as git may hold in memory to resolve. CPU gets
   * the wall-clock budget: one thread cannot use more.
   */
  function gitLimits(
    bundleBytes: number,
    objects: number,
    budgetMs: number,
    thin: boolean,
  ): GitResourceLimits {
    return {
      cpuSeconds: Math.ceil(budgetMs / 1000),
      fileSizeBytes:
        Math.max(bundleBytes, 1024 + objects * 40) +
        (thin ? maxGitMemoryBytes : 0) +
        FILE_SIZE_SLACK_BYTES,
      memoryBytes: maxGitMemoryBytes,
    };
  }
}

const OBJECT_ID = /^[0-9a-f]{40}$/;

type LinkFile = {
  readonly bytes: number;
  readonly path: string;
  readonly refs: readonly string[];
  /** Each ref's object id, in the order of `refs`. */
  readonly tips: readonly string[];
};

/**
 * Opens a chain whose bundles leave out the history `needs` have at the
 * remote, which a fetch refuses for the prerequisites it cannot find. What
 * the fetch would have settled is settled by hand, link by link in chain
 * order as a restore opens them: the pack is indexed with every object
 * checked, then everything the link's refs reach is walked, down to `needs`
 * and the links before it, where anything missing stops git. The repository
 * is shallow at `needs`, so history ends there for the walk and for the
 * count of changes after it. Not `--strict`: it also looks for the objects
 * left out on purpose.
 *
 * Leaves the last link's refs under `refs/verify/chain/<last>/`, as the
 * fetch does.
 */
async function openLightChain(
  git: (
    args: readonly string[],
    cwd: string,
    budgetBytes?: number,
  ) => Promise<GitCommandResult>,
  repository: string,
  links: readonly LinkFile[],
  needs: readonly string[],
): Promise<{ status: "unusable"; reason: string } | undefined> {
  await writeFile(
    join(repository, "shallow"),
    needs.map((oid) => `${oid}\n`).join(""),
  );
  const had = [...needs];
  for (const [index, link] of links.entries()) {
    const pack = join(repository, "objects", "pack", `pack-link-${index}.pack`);
    await copyPack(link.path, pack);
    const indexed = await git(
      ["-c", "pack.threads=1", "index-pack", "--fsck-objects", pack],
      repository,
      link.bytes,
    );
    if (indexed.exitCode !== 0) return refused("git index-pack", indexed);
    const reached = await git(
      ["rev-list", "--objects", "--quiet", ...link.tips, "--not", ...had, "--"],
      repository,
      link.bytes,
    );
    if (reached.exitCode !== 0) return refused("git rev-list", reached);
    had.push(...link.tips);
  }
  const last = links.length - 1;
  for (const [at, oid] of (links[last]?.tips ?? []).entries()) {
    const named = await git(
      ["update-ref", `refs/verify/chain/${last}/${at}`, oid],
      repository,
    );
    if (named.exitCode !== 0) return refused("git update-ref", named);
  }
  return undefined;
}

/**
 * A fetch of `refspecs` from a bundle into the repository it runs in:
 * fsck on the way in and a connectivity check on what arrives.
 */
function fetchArgs(bundle: string, refspecs: readonly string[]): string[] {
  return [
    ...gitConfigArgs(FETCH_CHECK_GIT_CONFIG),
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
    "-c",
    "pack.threads=1",
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    // Absolute: fetch runs inside the repository, not where the service put
    // the file.
    resolve(bundle),
    ...refspecs,
  ];
}

/**
 * Writes the pack of the bundle at `bundle` to `pack`. The runner gives git
 * no input to read it from, and git indexes a pack only from its start.
 */
async function copyPack(bundle: string, pack: string): Promise<void> {
  const file = await open(bundle, "r");
  let start: number | undefined;
  try {
    const head = Buffer.allocUnsafe(BUNDLE_HEADER_ROOM_BYTES);
    const { bytesRead } = await file.read(head, 0, head.byteLength, 0);
    start = readGitBundleHeader(head.subarray(0, bytesRead))?.packOffset;
  } finally {
    await file.close();
  }
  if (start === undefined) {
    throw new Error("a bundle that passed the structural read has no header");
  }
  await pipeline(
    createReadStream(bundle, { start }),
    createWriteStream(pack, { flags: "wx", mode: 0o600 }),
  );
}

/**
 * How git words a refusal of the pack or of the commit, under `LC_ALL=C`.
 * Specific diagnostics only: `fetch` names a corrupt or truncated pack, a
 * malformed object or a tip the pack did not deliver; `rev-list` names a
 * commit that never arrived. Generic words such as "pack" or "index-pack"
 * also appear when git fails to fork or open a directory, so they are not
 * here.
 */
const GIT_REFUSALS = [
  // fetch: connectivity and fsck.
  "did not send all necessary objects",
  "bad object",
  "missing blob",
  "missing tree",
  "missing commit",
  "missing tag",
  "fsck error",
  "not all child objects",
  "object of unexpected type",
  "did not receive expected object",
  // index-pack: the pack itself, as builtin/index-pack.c words it.
  "pack signature mismatch",
  "pack version",
  "premature end of pack file",
  "early eof",
  "unexpected end of",
  "pack has junk at the end",
  "pack is corrupted",
  "pack has bad object",
  "bad pack",
  "is corrupt",
  "inflate returned",
  "serious inflate inconsistency",
  // One or many: a pack indexed from a file is never completed.
  "unresolved delta",
  "delta base offset",
  "bad object header",
  "bad object type",
  "unknown object type",
  "invalid object",
  "not a valid object",
  "sha1 collision",
  "pack too large",
  // A later link of a chain whose prerequisites the earlier ones lack.
  "lacks these prerequisite commits",
  // rev-list: the pinned commit never arrived.
  "bad revision",
  "does not appear to be a git repository",
  // rev-list over a light chain, which no fetch checked first: a folder or
  // a commit below the tips is missing.
  "bad tree object",
  "revision walk setup failed",
  // Belt and braces behind gitRefNameAcceptable: a ref the gate passed and git
  // still will not fetch is the bundle's doing, not the host's.
  "invalid refspec",
];

/**
 * The host getting in git's way, wherever the message otherwise lands. These
 * take precedence: `cannot fork() for git index-pack: Resource temporarily
 * unavailable` mentions the pack helper and is still not about the pack.
 */
const HOST_FAULTS = [
  "resource temporarily unavailable",
  "cannot fork",
  "permission denied",
  "no space left on device",
  "disk quota exceeded",
  "too many open files",
  "input/output error",
  "cannot allocate memory",
  "out of memory",
  "read-only file system",
  // index-pack reading an object size wider than its size_t: a
  // limit of the git that runs, like memory, so the same bytes can be a
  // valid object to a wider git.
  "too large for this platform",
];

/**
 * How fetch reports a helper killed outright — by a file-size or CPU limit,
 * or by anyone else — which never got to say what it thought of the pack.
 * Matched only among the last two lines, which are always git's own: fsck
 * echoes bundle content (a `.gitmodules` URL, say) earlier in stderr. The
 * words in `HOST_FAULTS` can still be echoed that way, because narrowing
 * them risks the opposite mistake of retiring a checkpoint over a host
 * fault; a bundle that talks itself into a retry costs one capped attempt,
 * and stops it repeating.
 */
const HELPER_KILLED = /^error: [\w-]+ died of signal \d+$/;

function refused(
  command: string,
  result: GitCommandResult,
): { status: "unusable"; reason: string } {
  const detail = result.stderr.trim();
  const message = `${command} failed with exit code ${result.exitCode}: ${detail}`;
  if (result.timedOut) throw new OutsideError("git", message);
  if (result.signal !== undefined) {
    throw new OutsideError("git", `${command} was killed by ${result.signal}`);
  }
  // git's last words are the ones that say why it stopped, and they are what
  // the cut dropped: a pack that made fsck talk past the limit and then ran
  // git out of memory would otherwise be judged by its complaints alone.
  if (result.truncated) {
    throw new OutsideError(
      "git",
      `${message} (output cut short, so not classified)`,
    );
  }
  if (
    detail
      .split("\n")
      .slice(-2)
      .some((line) => HELPER_KILLED.test(line))
  ) {
    throw new OutsideError("git", message);
  }
  const lowered = detail.toLowerCase();
  if (HOST_FAULTS.some((fault) => lowered.includes(fault))) {
    throw new OutsideError("git", message);
  }
  if (GIT_REFUSALS.some((refusal) => lowered.includes(refusal))) {
    return { status: "unusable", reason: message };
  }
  throw new OutsideError(
    "git",
    `${message} (not a refusal git is known to give a bundle)`,
  );
}

const DIFF_ARGS = [
  "diff",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "-M",
];

type ParentLinks = {
  readonly bytes: number;
  readonly light: boolean;
  readonly links: readonly WorkspaceBundleFile[];
  readonly objects: number;
};

/**
 * What the structural read makes of the parent's chain, read in order like
 * the chain being verified, or undefined when it is not one.
 */
async function offeredParent(
  links: readonly WorkspaceBundleFile[],
  needs: readonly string[] | undefined,
): Promise<ParentLinks | undefined> {
  const earlier = new Set(needs?.map((oid) => oid.toLowerCase()));
  let objects = 0;
  for (const link of links) {
    const offer = await gitBundleOffersFrom(
      createReadStream(link.path),
      undefined,
      earlier,
    );
    if (offer.status !== "offers") return undefined;
    for (const oid of offer.tips) earlier.add(oid);
    objects += offer.objects;
  }
  return {
    bytes: links.reduce((sum, link) => sum + link.bytes, 0),
    light: needs !== undefined,
    links,
    objects,
  };
}

/**
 * Puts the parent's chain into the repository so a commit of it can be
 * diffed, as a restore would open it: fetched whole, or indexed as it is.
 * Nothing of it is judged; it was verified when its own checkpoint was.
 */
async function openParent(
  git: (args: readonly string[]) => Promise<GitCommandResult>,
  repository: string,
  parent: ParentLinks,
): Promise<boolean> {
  for (const [index, link] of parent.links.entries()) {
    let opened: GitCommandResult;
    if (parent.light) {
      const pack = join(
        repository,
        "objects",
        "pack",
        `pack-parent-${index}.pack`,
      );
      await copyPack(link.path, pack);
      opened = await git([
        "-c",
        "pack.threads=1",
        "index-pack",
        "--fsck-objects",
        pack,
      ]);
    } else {
      opened = await git(
        fetchArgs(link.path, [`+refs/*:refs/verify/parent/${index}/*`]),
      );
    }
    if (opened.exitCode !== 0 || opened.timedOut) return false;
  }
  return true;
}

/**
 * The one of `needs` the commit builds on, which a light chain counts its
 * first checkpoint from: the history below it is the remote's, and it is where
 * the history the commit shares with the branch's upstream ends. Undefined
 * unless exactly one of them is below the commit.
 */
async function needBelow(
  git: (args: readonly string[]) => Promise<GitCommandResult>,
  needs: readonly string[],
  commit: string,
): Promise<string | undefined> {
  const below: string[] = [];
  for (const need of needs) {
    const answer = await git([
      "merge-base",
      "--is-ancestor",
      need,
      `${commit}^{commit}`,
    ]);
    if (answer.timedOut || answer.signal !== undefined || answer.exitCode > 1) {
      return undefined;
    }
    if (answer.exitCode === 0) below.push(need);
  }
  return below.length === 1 ? below[0] : undefined;
}

/**
 * What `commit` changed against `from`, or null when git cannot say. The
 * totals come from `--shortstat`, which counts every path whatever the
 * listing kept; the listing is cut where git's output was.
 */
async function countChanges(
  git: (args: readonly string[]) => Promise<GitCommandResult>,
  input: {
    commit: string;
    from: WorkspaceDiffBase;
    needs: readonly string[] | undefined;
    parent: ParentLinks;
    repository: string;
    upstream: string | null;
  },
): Promise<WorkspaceDiff | null> {
  const { commit, from, needs, upstream } = input;
  const ok = (result: GitCommandResult) =>
    result.exitCode === 0 && !result.timedOut && result.signal === undefined;
  try {
    if (!(await openParent(git, input.repository, input.parent))) return null;
    let base: string | undefined;
    if ("commit" in from) {
      base = from.commit;
    } else if (needs !== undefined) {
      base = await needBelow(git, needs, commit);
    } else {
      if (upstream === null) return null;
      const shared = await git(["merge-base", upstream, commit]);
      if (!ok(shared) || shared.truncated) return null;
      base = shared.stdout.trim();
    }
    if (base === undefined || !/^[0-9a-f]{40,64}$/.test(base)) return null;
    const range = [`${base}^{commit}`, `${commit}^{commit}`, "--"];
    const totals = await git([...DIFF_ARGS, "--shortstat", ...range]);
    if (!ok(totals) || totals.truncated) return null;
    const count = (word: RegExp) =>
      Number(word.exec(totals.stdout)?.[1] ?? "0");
    const listing = await git([...DIFF_ARGS, "--numstat", "-z", ...range]);
    if (!ok(listing)) return null;
    return {
      additions: count(/(\d+) insertions?\(\+\)/),
      deletions: count(/(\d+) deletions?\(-\)/),
      files: numstatFiles(listing.stdout),
      filesChanged: count(/(\d+) files? changed/),
    };
  } catch {
    return null;
  }
}

/**
 * `--numstat -z` records: `added\tdeleted\tpath\0`, or for a rename
 * `added\tdeleted\t\0old\0new\0`; `-\t-` for a binary file. A cut listing
 * loses its last, partial record.
 */
export function numstatFiles(stdout: string): WorkspaceDiffFile[] {
  const tokens = stdout.split("\0");
  // The text after the last NUL is empty when whole, partial when cut; a
  // rename cut between its names stops the loop below.
  tokens.pop();
  const files: WorkspaceDiffFile[] = [];
  for (let at = 0; at < tokens.length; at += 1) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(tokens[at] ?? "");
    if (match === null) break;
    const [, added = "-", deleted = "-", named = ""] = match;
    let path = named;
    let previousPath: string | null = null;
    if (named === "") {
      const old = tokens[at + 1];
      const now = tokens[at + 2];
      if (old === undefined || now === undefined) break;
      previousPath = old;
      path = now;
      at += 2;
    }
    const binary = added === "-" || deleted === "-";
    files.push({
      additions: binary ? null : Number(added),
      binary,
      deletions: binary ? null : Number(deleted),
      path,
      previousPath,
    });
  }
  return files;
}
