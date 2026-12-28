import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_PUSH_REFUSAL_FILES } from "@werft-ai/contracts";
import {
  type GitPushInput,
  type GitPushResult,
  isScanSettingsFile,
  OutsideError,
  type Pushable,
  type PushReceivable,
  type PushRemote,
  type PushScanner,
  SCAN_IGNORE_FILE,
} from "@werft-ai/platform";
import {
  DEFAULT_MAX_GIT_MEMORY_BYTES,
  gitRefNameAcceptable,
} from "@werft-ai/storage";
import {
  defaultGitRunner,
  diskRoom,
  FETCH_CHECK_GIT_CONFIG,
  type GitCommandResult,
  type GitCommandRunner,
  gitConfigArgs,
  UNTRUSTED_GIT_CONFIG,
  UNTRUSTED_GIT_ENV,
} from "@werft-ai/system";
import {
  filesAddingInternalRoute,
  INTERNAL_ROUTE_PICKAXE,
  internalRouteMatcher,
} from "./internal-route.ts";
import { parseIgnored, pushSecrets, withheldNames } from "./push-secrets.ts";

const DEFAULT_SILENT_MS = 5 * 60_000;
/** Ends a git that spins; one that gets on is far from it. */
const CPU_SECONDS = 60 * 60;
/** So that git still starts, to say why it cannot write, on a full disk. */
const LEAST_FILE_BYTES = 16 * 1024 * 1024;
// Over a hundred thousand branches and tags, or the names of as many files.
const MAX_LISTED_BYTES = 32 * 1024 * 1024;
// What a push is compared with that nothing on the remote stands under.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** A tag can name a tag. Nobody makes more of them than this on purpose. */
const MAX_TAGS_DEEP = 10;

type Refused = Extract<GitPushResult, { status: "refused" }>;

/**
 * The git under a session's push: a throwaway bare repository that takes the
 * client's pack, and one push of `<object>:<ref>` for each ref.
 *
 * The pack was written by the agent, so nothing in it may run here. The
 * repository is bare (no checkout, so no filter, attribute, submodule or
 * fsmonitor ever applies), starts from no template (no hooks), and every git
 * reads no user or system config.
 *
 * Errors carry exit codes and fixed wording only. What git prints comes in
 * part from the remote, and only its reason for turning a ref down is passed
 * on (`said`).
 */
export function createGitPusher(options: {
  gitRunner?: GitCommandRunner;
  /** How long a git may print nothing before it is taken to be stuck. */
  silentMs?: number;
  maxGitMemoryBytes?: number;
  /** What a push's directory has room for; the disk's, unless told otherwise. */
  roomOf?: (directory: string) => Promise<number>;
  /**
   * The credential URL workers are given; no push may add an address on
   * it. Empty, any packages route path is taken for one.
   */
  internalOrigins?: readonly string[];
  /** Reads what a push adds before it goes; without an answer none goes. */
  scanner: PushScanner;
}): Pushable & PushReceivable {
  const internalRoute = internalRouteMatcher(options.internalOrigins ?? []);
  const gitRunner = options.gitRunner ?? defaultGitRunner;
  const roomOf = options.roomOf ?? diskRoom;

  /** git in a bare repository of `directory`, on the disk's room as it is now. */
  async function gitIn(
    input: PushRemote & { directory: string },
    name = "repo.git",
  ) {
    const { directory, headers, remoteUrl } = input;
    const limits = {
      cpuSeconds: CPU_SECONDS,
      fileSizeBytes: Math.max(LEAST_FILE_BYTES, await roomOf(directory)),
      memoryBytes: options.maxGitMemoryBytes ?? DEFAULT_MAX_GIT_MEMORY_BYTES,
    };
    const baseEnv = { ...UNTRUSTED_GIT_ENV, LC_ALL: "C", TMPDIR: directory };
    const remoteEnv: Record<string, string> = {
      ...baseEnv,
      GIT_ALLOW_PROTOCOL: "http:https",
      GIT_CONFIG_COUNT: String(headers.length + 1),
      GIT_CONFIG_KEY_0: "http.followRedirects",
      GIT_CONFIG_VALUE_0: "false",
    };
    headers.forEach(([name, value], index) => {
      remoteEnv[`GIT_CONFIG_KEY_${index + 1}`] =
        `http.${remoteUrl}.extraHeader`;
      remoteEnv[`GIT_CONFIG_VALUE_${index + 1}`] = `${name}: ${value}`;
    });
    const repository = join(directory, name);
    const run = (
      args: readonly string[],
      { remote = false, outputLimitBytes }: RunOptions = {},
    ) =>
      gitRunner(
        [
          ...gitConfigArgs(UNTRUSTED_GIT_CONFIG),
          "--git-dir",
          repository,
          ...args,
        ],
        {
          clearGitEnvironment: true,
          cwd: directory,
          env: remote ? remoteEnv : baseEnv,
          limits,
          ...(outputLimitBytes === undefined ? {} : { outputLimitBytes }),
          silentMs: options.silentMs ?? DEFAULT_SILENT_MS,
        },
      );
    /** Fetches objects, checked, and never a tag or a submodule beside them. */
    const fetch = (
      refspecs: readonly string[],
      options: readonly ("--prune" | "--filter=tree:0")[] = [],
    ) =>
      run(
        [
          ...gitConfigArgs(FETCH_CHECK_GIT_CONFIG),
          "fetch",
          "--progress",
          ...options,
          "--no-tags",
          "--no-write-fetch-head",
          remoteUrl,
          ...refspecs,
        ],
        { remote: true },
      );
    return {
      run,
      fetch,
      repository,
      async init() {
        const made = await run([
          "init",
          "--quiet",
          "--bare",
          "--template=",
          repository,
        ]);
        if (made.exitCode !== 0) {
          throw new Error(`git init failed with exit code ${made.exitCode}`);
        }
      },
    };
  }
  type Git = Awaited<ReturnType<typeof gitIn>>;

  return {
    async refs(input) {
      const git = await gitIn(input);
      await git.init();
      const listed = await git.run(
        ["ls-remote", input.remoteUrl, "refs/heads/*", "refs/tags/*"],
        { remote: true, outputLimitBytes: MAX_LISTED_BYTES },
      );
      // A tag's commit is listed beside it under a name that is no ref.
      return whole(listed)
        ? [...parseLsRemote(listed.stdout).refs].filter(
            ([ref]) => !ref.endsWith("^{}"),
          )
        : null;
    },

    async open(input) {
      const git = await gitIn(input);
      await git.init();
      // A push that only deletes sends no pack.
      if (input.objects.length === 0) return true;
      const pack = join(git.repository, "objects", "pack", "pack-pushed.pack");
      await rename(input.pack, pack);
      const indexed = await git.run(["index-pack", "-v", pack]);
      if (indexed.exitCode !== 0) return false;
      // Only commits are walked; a `?` is one the pack builds on and does not
      // hold.
      const walked = await git.run(
        ["rev-list", "--missing=print", ...input.objects],
        { outputLimitBytes: MAX_LISTED_BYTES },
      );
      if (!whole(walked)) return false;
      const needs = walked.stdout
        .split("\n")
        .filter((line) => /^\?[0-9a-f]{40}$/.test(line))
        .map((line, at) => `${line.slice(1)}:refs/push/needs/${at}`);
      if (needs.length > 0) {
        const fetched = await git.fetch(needs);
        if (fetched.exitCode !== 0) return false;
      }
      // Every object in it and every one it names, now that the rest is here.
      const checked = await git.run([
        "index-pack",
        "-v",
        "--strict",
        "-o",
        join(input.directory, "checked.idx"),
        pack,
      ]);
      return checked.exitCode === 0;
    },

    async push(input) {
      // The ref becomes half of a refspec, which a `:` would split elsewhere.
      if (!gitRefNameAcceptable(input.ref)) {
        return refused("push_failed", "the target is not a usable ref");
      }
      try {
        const git = await gitIn(input);
        const listed = await git.run(
          ["ls-remote", "--symref", input.remoteUrl, "HEAD", input.ref],
          { remote: true },
        );
        if (listed.exitCode !== 0) {
          return refused(
            "push_failed",
            `git ls-remote exited ${listed.exitCode}`,
          );
        }
        const remote = parseLsRemote(listed.stdout);
        if ((remote.refs.get(input.ref) ?? null) !== input.expected) {
          return refused(
            "non_fast_forward",
            "the ref moved after the client had read it",
          );
        }
        if (input.object !== null) {
          const refusal = await check(git, input, input.object, remote);
          if (refusal !== null) return refusal;
          const held = await bringsHeldBack(
            input,
            input.object,
            remote.refs.get("HEAD"),
          );
          if (held !== null) return held;
        }
        if (!(await input.stillAllowed())) {
          return refused("push_failed", "the push is no longer allowed");
        }
        return await send(git, input);
      } catch (error) {
        if (error instanceof OutsideError) {
          return refused("push_failed", error.message);
        }
        throw error;
      }
    },
  };

  /** Why the push may not bring `object` to `ref`; null when it may. */
  async function check(
    git: Git,
    input: GitPushInput,
    object: string,
    remote: ReturnType<typeof parseLsRemote>,
  ): Promise<Refused | null> {
    const { commit, tags } = await peeled(git, object);
    const toTag = input.ref.startsWith("refs/tags/");
    if (commit === null || (tags.length > 0 && !toTag)) {
      return refused("not_a_commit", "the pushed object names no commit");
    }
    // By the remote's own word too: which branch it is can change meanwhile.
    const toDefault =
      input.ref === `refs/heads/${input.defaultBranch}` ||
      input.ref === remote.head;

    /** The commit of a tip the remote has, fetched unless the pack brought it. */
    const tipCommit = async (name: string, tip: string | null | undefined) => {
      if (tip == null) return null;
      const read = () =>
        git.run(["rev-parse", "--verify", "--quiet", `${tip}^{commit}`]);
      let found = await read();
      if (found.exitCode !== 0) {
        got(name, await git.fetch([`+${tip}:refs/push/tips/${name}`]));
        found = await read();
      }
      return found.exitCode === 0 ? found.stdout.trim() : null;
    };
    const defaultTip = await tipCommit("default", remote.refs.get("HEAD"));
    const before = await tipCommit("before", input.expected);

    // A push must build on the repository it goes to: a session working on
    // several could otherwise put one's content into another. What the ref
    // itself held counts, for a branch that never shared the default's history.
    const shared = async (tip: string | null) => {
      if (tip === null) return null;
      const base = await git.run(["merge-base", commit, tip]);
      if (base.exitCode > 1) {
        throw new Error(`git merge-base exited ${base.exitCode}`);
      }
      return base.exitCode === 0 ? base.stdout.trim() : null;
    };
    const onDefault = await shared(defaultTip);
    const onBefore = await shared(before);
    if (
      (defaultTip !== null || before !== null) &&
      onDefault === null &&
      onBefore === null
    ) {
      return refused(
        "unrelated_history",
        "the pushed commit shares no history with the repository",
      );
    }

    if (toDefault) {
      // From tip to tip, not in the new commits: what another branch already
      // brought to the remote is new to this one all the same.
      const changed = await git.run(
        [
          "diff",
          "--name-only",
          "--no-renames",
          "-z",
          before ?? EMPTY_TREE,
          commit,
        ],
        { outputLimitBytes: MAX_LISTED_BYTES },
      );
      if (!whole(changed)) {
        return refused(
          "secret_check_unfinished",
          "the changed files could not be listed",
        );
      }
      const settings = changed.stdout.split("\0").filter(isScanSettingsFile);
      if (settings.length > 0) {
        return await refusedFor(
          input,
          settings,
          "scan_settings_changed",
          `${settings.length} files set what the secret check looks for`,
        );
      }
    }

    // Only lines the push adds: an address already on the remote is not this
    // push's to answer for. A new ref, and one written anew, are compared with
    // where they left the default branch.
    const buildsOn = before !== null && onBefore === before;
    const comparedWith =
      toDefault || buildsOn ? before : (onDefault ?? onBefore);
    const added = await git.run(
      [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "-U0",
        `-G${INTERNAL_ROUTE_PICKAXE}`,
        comparedWith ?? EMPTY_TREE,
        commit,
      ],
      { outputLimitBytes: MAX_LISTED_BYTES },
    );
    if (!whole(added)) {
      return refused(
        "push_failed",
        "the new commits could not be read for the internal address check",
      );
    }
    const files = filesAddingInternalRoute(added.stdout, internalRoute);
    if (files.length > 0) {
      return await refusedFor(
        input,
        files,
        "internal_registry_address",
        `${files.length} files add an internal registry address`,
      );
    }

    return await checkSecrets(git, input, { commit, tags, defaultTip, before });
  }

  /** After `check`, which has fetched what the ref and the default branch hold. */
  async function bringsHeldBack(
    input: GitPushInput,
    object: string,
    defaultTip: string | undefined,
  ): Promise<Refused | null> {
    const { expected, heldBack } = input;
    const tips = [...new Set(await heldBack?.())];
    if (tips.length === 0) return null;
    // One fetch for however many, of commits alone. It has a repository of
    // its own, over the push's objects: a filtered fetch marks the one it
    // goes into as missing some, and the push is sent from the other.
    const git = await gitIn(input, "held.git");
    await git.init();
    await writeFile(
      join(git.repository, "objects", "info", "alternates"),
      `${join(input.directory, "repo.git", "objects")}\n`,
    );
    got(
      "the commits held back",
      await git.fetch(
        tips.map((tip, at) => `+${tip}:refs/held/${at}`),
        ["--filter=tree:0"],
      ),
    );
    const list = async (args: readonly string[]) => {
      const listed = await git.run(args, {
        outputLimitBytes: MAX_LISTED_BYTES,
      });
      if (!whole(listed)) {
        throw new OutsideError("git", "the commits held back were not listed");
      }
      return listed.stdout.split("\n").filter(Boolean);
    };
    const there = expected === null ? [] : [expected];
    const tipsBrought = await list([
      "for-each-ref",
      "--format=%(objectname)",
      `--merged=${object}`,
      ...there.map((commit) => `--no-merged=${commit}`),
      "refs/held/",
    ]);
    // What the default branch has too is no longer theirs alone.
    const elsewhere = [
      "--not",
      ...there,
      ...(defaultTip === undefined ? [] : [defaultTip]),
    ];
    const held = new Set(
      await list(["rev-list", "--glob=refs/held/*", ...elsewhere]),
    );
    const brought = await list(["rev-list", object, ...elsewhere]);
    return tipsBrought.length > 0 || brought.some((commit) => held.has(commit))
      ? refused("held_back", "the push brings a commit held back from the ref")
      : null;
  }

  async function checkSecrets(
    git: Git,
    input: GitPushInput,
    push: {
      commit: string;
      tags: readonly string[];
      defaultTip: string | null;
      before: string | null;
    },
  ): Promise<Refused | null> {
    const { commit, tags, defaultTip, before } = push;
    // As the default branch has it: one this push brings lets nothing by.
    const ignored =
      defaultTip === null
        ? null
        : await git.run(
            ["cat-file", "blob", `${defaultTip}:${SCAN_IGNORE_FILE}`],
            { outputLimitBytes: MAX_LISTED_BYTES },
          );
    // Cut off, its last line could name another place than was written.
    if (ignored?.truncated === true) {
      return refused(
        "secret_check_unfinished",
        "the default branch's ignore file could not be read whole",
      );
    }
    const look = (not: readonly string[]) =>
      pushSecrets({
        run: (args, outputLimitBytes) =>
          git.run(
            args,
            outputLimitBytes === undefined ? {} : { outputLimitBytes },
          ),
        directory: input.directory,
        tip: commit,
        not,
        tags,
        ignored: parseIgnored(ignored?.exitCode === 0 ? ignored.stdout : ""),
        sessionId: input.sessionId,
        scanner: options.scanner,
      });
    const tips = [defaultTip, before].filter((tip) => tip !== null);
    let secrets = await look(tips);
    if (secrets.status !== "clean") {
      // Work continued from another branch carries that branch's commits,
      // which are on the remote already. Only its branches are read: anyone
      // can make a `refs/pull` ref. Not for every push, as they can be many.
      // One deleted since is no longer there.
      got(
        "the branches",
        await git.fetch(["+refs/heads/*:refs/push/branches/*"], ["--prune"]),
      );
      secrets = await look([...tips, "--glob=refs/push/branches/*"]);
    }
    if (secrets.status === "unfinished") {
      return refused("secret_check_unfinished", secrets.detail);
    }
    if (secrets.status === "found") {
      return {
        ...refused(
          "secret_found",
          `the push holds ${secrets.total} secrets or secret files`,
        ),
        files: secrets.files,
      };
    }
    return null;
  }

  /** A refusal for `files`, whose names may hold a secret themselves. */
  async function refusedFor(
    { directory, sessionId }: GitPushInput,
    files: readonly string[],
    refusal: Refused["refusal"],
    detail: string,
  ): Promise<Refused> {
    const names = await withheldNames(files.slice(0, MAX_PUSH_REFUSAL_FILES), {
      directory,
      sessionId,
      scanner: options.scanner,
    });
    return names === null
      ? refused(
          "secret_check_unfinished",
          "the names of the files could not be checked",
        )
      : { ...refused(refusal, detail), files: names };
  }
}

type RunOptions = { remote?: boolean; outputLimitBytes?: number };
type Run = (
  args: readonly string[],
  options?: RunOptions,
) => Promise<GitCommandResult>;

/** Ends the push when a fetch it cannot be judged without failed. */
function got(what: string, result: GitCommandResult): void {
  if (result.exitCode !== 0) {
    throw new OutsideError(
      "git",
      `git fetch of ${what} exited ${result.exitCode}`,
    );
  }
}

/**
 * The commit `object` names, and what the tags on the way to it say. Null for
 * one that ends at a file or a folder.
 */
async function peeled(
  { run }: { run: Run },
  object: string,
): Promise<{ commit: string | null; tags: string[] }> {
  const tags: string[] = [];
  for (let at = object; tags.length <= MAX_TAGS_DEEP; ) {
    const type = (await run(["cat-file", "-t", at])).stdout.trim();
    if (type === "")
      throw new Error("the pack does not hold the pushed object");
    if (type === "commit") return { commit: at, tags };
    if (type !== "tag") break;
    const read = await run(["cat-file", "tag", at], {
      outputLimitBytes: MAX_LISTED_BYTES,
    });
    const next = /^object ([0-9a-f]{40})\n/.exec(read.stdout)?.[1];
    if (!whole(read) || next === undefined) break;
    tags.push(read.stdout);
    at = next;
  }
  return { commit: null, tags };
}

/** Sends the one ref, on the condition that it still holds what it was seen to. */
async function send(
  { run }: { run: Run },
  { remoteUrl, ref, object, expected }: GitPushInput,
): Promise<GitPushResult> {
  const pushed = await run(
    [
      "push",
      "--porcelain",
      "--progress",
      "--no-verify",
      "--no-follow-tags",
      "--no-recurse-submodules",
      `--force-with-lease=${ref}:${expected ?? ""}`,
      remoteUrl,
      `${object ?? ""}:${ref}`,
    ],
    { remote: true },
  );
  if (pushed.exitCode === 0) return { status: "pushed" };
  if (workflowsPermissionRefused(pushed.stdout)) {
    return {
      ...refused(
        "push_failed",
        "the remote refused a workflow change without workflows permission",
      ),
      reasonCode: "workflows_refused",
    };
  }
  if (/^!\t.*\t\[rejected\]/m.test(pushed.stdout)) {
    return refused("non_fast_forward", "the ref moved before the push went");
  }
  const said = remoteSaid(pushed);
  // Its own answer, for the ref or (a 403) for the whole push; anything else
  // broke off on the way.
  if (said !== null || /returned error: 403\b/.test(pushed.stderr)) {
    return {
      ...refused("remote_rejected", "the remote turned the push down"),
      ...(said === null ? {} : { said }),
    };
  }
  return refused("push_failed", `git push exited ${pushed.exitCode}`);
}

const MAX_SAID_LINES = 20;
const MAX_SAID_CHARS = 300;

/**
 * Why the remote turned the pushed ref down, null when it did not: the reason
 * on the ref's own line (`! <src>:<dst> [remote rejected] (<reason>)`), and
 * of what it printed beside, the errors and the rules it names:
 *
 *     remote: error: GH013: Repository rule violations found for refs/heads/x.
 *     remote: - Changes must be made through a pull request.
 */
export function remoteSaid(
  pushed: Pick<GitCommandResult, "stdout" | "stderr">,
): string | null {
  const [, reason] =
    /^!\t[^\t]*\t\[remote rejected\] \((.*)\)$/m.exec(pushed.stdout) ?? [];
  if (reason === undefined) return null;
  const beside = pushed.stderr
    .split(/[\r\n]+/)
    .flatMap((line) => /^remote: *((?:error: |- ).*)$/.exec(line)?.[1] ?? []);
  return [...new Set([reason, ...beside])]
    .slice(0, MAX_SAID_LINES)
    .map((line) => line.replace(/\p{C}/gu, "").trim().slice(0, MAX_SAID_CHARS))
    .join(" ");
}

/**
 * GitHub's porcelain line for a push an App token may not make:
 * `! <src>:<dst> [remote rejected] (refusing to allow a GitHub App to create
 * or update workflow `.github/workflows/x.yml` without `workflows` permission)`.
 */
export function workflowsPermissionRefused(stdout: string): boolean {
  return /^!\t.*\[remote rejected\].*without `?workflows`? permission/m.test(
    stdout,
  );
}

const whole = (result: GitCommandResult) =>
  result.exitCode === 0 && result.truncated !== true;

function refused(refusal: Refused["refusal"], detail: string): Refused {
  return { status: "refused", refusal, detail };
}

/** `ls-remote --symref` output: where HEAD points, and each ref's object. */
export function parseLsRemote(stdout: string): {
  head: string | null;
  refs: Map<string, string>;
} {
  let head: string | null = null;
  const refs = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const [left, name] = line.split("\t");
    if (left === undefined || name === undefined) continue;
    if (left.startsWith("ref: ")) {
      if (name === "HEAD") head = left.slice("ref: ".length);
    } else if (/^[0-9a-f]{40}$/.test(left)) {
      refs.set(name, left);
    }
  }
  return { head, refs };
}
