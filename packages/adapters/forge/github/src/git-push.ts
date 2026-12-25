import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type GitPushInput,
  type GitPushResult,
  type Pushable,
  type PushReceivable,
  type PushScanner,
  SCAN_IGNORE_FILE,
} from "@werft-ai/platform";
import {
  DEFAULT_MAX_GIT_MEMORY_BYTES,
  gitRefNameAcceptable,
  type LinkFile,
  openLightChain,
  rangeAttribution,
} from "@werft-ai/storage";
import {
  defaultGitRunner,
  FETCH_CHECK_GIT_CONFIG,
  type GitCommandResult,
  type GitCommandRunner,
  type GitResourceLimits,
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

const DEFAULT_GIT_PUSH_TIMEOUT_MS = 5 * 60_000;
// Tens of thousands of branches (one cut off is only packed again whole) or
// 200,000 commits.
const MAX_LISTED_BYTES = 8 * 1024 * 1024;
// What a new branch on an empty remote is compared with.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * The git under the platform's push: a throwaway bare repository fed only the
 * checkpoint's bundles, and one push of `<commit>:<ref>`. That makes the
 * pinned commit the ref's tip, so every ancestor the remote does not hold yet
 * (the session's earlier, unpushed commits) goes up with it.
 *
 * The bundles were written by the agent, so nothing in them may run here.
 * The repository is bare (no checkout, so no filter, attribute, submodule or
 * fsmonitor ever applies), starts from no template (no hooks), and every git
 * reads no user or system config. A bundle carries refs and objects only, not
 * config.
 *
 * Errors carry exit codes and fixed wording only. What git prints comes in
 * part from the remote, and is not passed on.
 */
export function createGitPusher(options: {
  gitRunner?: GitCommandRunner;
  timeoutMs?: number;
  maxGitMemoryBytes?: number;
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
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_PUSH_TIMEOUT_MS;
  const memoryBytes = options.maxGitMemoryBytes ?? DEFAULT_MAX_GIT_MEMORY_BYTES;

  /** git in a new bare repository of `directory`, taking `bytes` of objects. */
  async function throwaway(
    input: Pick<GitPushInput, "directory" | "deadline"> &
      Partial<Pick<GitPushInput, "remoteUrl" | "headers">>,
    bytes: number,
  ) {
    const { headers = [] } = input;
    const repository = join(input.directory, "repo.git");
    const limits: GitResourceLimits = {
      cpuSeconds: Math.ceil(timeoutMs / 1000),
      fileSizeBytes: bytes + memoryBytes + 1024 * 1024,
      memoryBytes,
    };
    const baseEnv = {
      ...UNTRUSTED_GIT_ENV,
      LC_ALL: "C",
      TMPDIR: input.directory,
    };
    const remoteEnv: Record<string, string> = {
      ...baseEnv,
      GIT_ALLOW_PROTOCOL: "http:https",
      GIT_CONFIG_COUNT: String(headers.length + 1),
      GIT_CONFIG_KEY_0: "http.followRedirects",
      GIT_CONFIG_VALUE_0: "false",
    };
    headers.forEach(([name, value], index) => {
      remoteEnv[`GIT_CONFIG_KEY_${index + 1}`] =
        `http.${input.remoteUrl}.extraHeader`;
      remoteEnv[`GIT_CONFIG_VALUE_${index + 1}`] = `${name}: ${value}`;
    });
    const git = (
      args: readonly string[],
      remote = false,
      outputLimitBytes?: number,
    ) => {
      const left = Math.min(timeoutMs, input.deadline - Date.now());
      if (left <= 0) throw new Error("the push ran past its deadline");
      return gitRunner([...gitConfigArgs(UNTRUSTED_GIT_CONFIG), ...args], {
        clearGitEnvironment: true,
        cwd: input.directory,
        env: remote ? remoteEnv : baseEnv,
        limits,
        ...(outputLimitBytes === undefined ? {} : { outputLimitBytes }),
        timeoutMs: left,
      });
    };
    const must = async (what: string, args: readonly string[]) => {
      const result = await git(args);
      if (result.exitCode !== 0) {
        throw new Error(`${what} failed with exit code ${result.exitCode}`);
      }
      return result.stdout;
    };
    await must("git init", [
      "init",
      "--quiet",
      "--bare",
      "--template=",
      repository,
    ]);
    const inRepo = (args: readonly string[]) => [
      "--git-dir",
      repository,
      ...args,
    ];
    return { git, inRepo, must, repository };
  }

  return {
    async branches(input) {
      const { git, inRepo } = await throwaway(input, 0);
      const listed = await git(
        inRepo(["ls-remote", input.remoteUrl, "refs/heads/*"]),
        true,
        MAX_LISTED_BYTES,
      );
      return listed.exitCode === 0
        ? [...parseLsRemote(listed.stdout).refs]
        : null;
    },

    async open(input) {
      const { git, inRepo, repository } = await throwaway(
        input,
        input.pack.byteLength,
      );
      const pack = join(repository, "objects", "pack", "pack-pushed.pack");
      await writeFile(pack, input.pack);
      const indexed = await git(inRepo(["index-pack", pack]));
      if (indexed.exitCode !== 0) return null;
      // Only commits are walked; a `?` is one the pack builds on and does not
      // hold.
      const walked = await git(
        inRepo(["rev-list", "--missing=print", ...input.commits]),
        false,
        MAX_LISTED_BYTES,
      );
      if (walked.exitCode !== 0 || walked.truncated === true) return null;
      const needs = walked.stdout
        .split("\n")
        .filter((line) => line.startsWith("?"))
        .map((line) => line.slice(1));
      const bundle = join(input.directory, "pushed.bundle");
      const heads = input.commits.map(
        (commit, at) => `${commit} refs/heads/pushed-${at}\n`,
      );
      await writeFile(
        bundle,
        Buffer.concat([
          Buffer.from(`# v2 git bundle\n${heads.join("")}\n`),
          input.pack,
        ]),
      );
      return { bundle, needs };
    },

    async push(input: GitPushInput): Promise<GitPushResult> {
      // The ref becomes half of a refspec, which a `:` would split elsewhere.
      if (!gitRefNameAcceptable(input.ref)) {
        return refused("push_failed", "the target is not a usable ref");
      }
      const sizes = await Promise.all(
        input.bundles.map(async (bundle) => (await stat(bundle)).size),
      );
      const { git, inRepo, must, repository } = await throwaway(
        input,
        sizes.reduce((sum, size) => sum + size, 0),
      );
      const { remoteBase } = input;
      if (remoteBase?.fetch === true) {
        for (const [at, commit] of remoteBase.commits.entries()) {
          // Only an object id: a refspec would also take a ref name or a flag.
          if (!/^[0-9a-f]{40}$/.test(commit)) {
            return refused(
              "push_failed",
              `base commit ${at} is not a commit id`,
            );
          }
          const fetched = await git(
            inRepo([
              ...gitConfigArgs(FETCH_CHECK_GIT_CONFIG),
              "fetch",
              "--quiet",
              "--no-tags",
              "--no-write-fetch-head",
              input.remoteUrl,
              `${commit}:refs/push/remote/${at}`,
            ]),
            true,
          );
          if (fetched.exitCode !== 0) {
            return refused(
              "push_failed",
              `git fetch of base commit ${at} exited ${fetched.exitCode}`,
            );
          }
        }
      }
      const opened: LinkFile[] = [];
      for (const [index, bundle] of input.bundles.entries()) {
        const output = await must(
          "git bundle list-heads",
          inRepo(["bundle", "list-heads", bundle]),
        );
        const heads = output
          .split("\n")
          .map((line) => line.split(" "))
          .filter((head): head is [string, string] => !!head[1]);
        const refs = heads.map(([, ref]) => ref);
        if (refs.some((ref) => !gitRefNameAcceptable(ref))) {
          throw new Error(`bundle ${index} names a ref git would not accept`);
        }
        if (remoteBase?.fetch === false) {
          opened.push({
            bytes: sizes[index] ?? 0,
            path: bundle,
            refs,
            tips: heads.map(([tip]) => tip),
          });
          continue;
        }
        await must(
          "git fetch",
          inRepo([
            ...gitConfigArgs(FETCH_CHECK_GIT_CONFIG),
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-write-fetch-head",
            bundle,
            ...refs.map((ref, at) => `${ref}:refs/push/${index}/${at}`),
          ]),
        );
      }
      if (remoteBase?.fetch === false) {
        // Fixed wording: what index-pack says is not passed on.
        const unopened = await openLightChain(
          (args) => git(inRepo(args)),
          repository,
          opened,
          remoteBase.needs,
        );
        if (unopened !== undefined) {
          return refused("push_failed", "the bundles could not be opened");
        }
      }
      const present = await git(
        inRepo(["cat-file", "-e", `${input.commit}^{commit}`]),
      );
      if (present.exitCode !== 0) {
        throw new Error("the bundle chain does not hold the pinned commit");
      }

      const checking =
        input.attribution !== undefined &&
        input.attribution.expectations.length > 0
          ? input.attribution
          : undefined;
      // A base ref the check cannot use must stop the push, not switch the
      // check off.
      if (checking !== undefined && !gitRefNameAcceptable(checking.baseRef)) {
        return refused(
          "attribution_mismatch",
          "the repository's base branch is not a usable ref for the attribution check",
        );
      }
      const listed = await git(
        inRepo([
          "ls-remote",
          "--symref",
          input.remoteUrl,
          "HEAD",
          input.ref,
          ...(checking === undefined ? [] : [checking.baseRef]),
        ]),
        true,
      );
      if (listed.exitCode !== 0) {
        return refused(
          "push_failed",
          `git ls-remote exited ${listed.exitCode}`,
        );
      }
      const remote = parseLsRemote(listed.stdout);
      if (remote.head === input.ref) {
        return refused("default_branch", "the target is the remote's HEAD");
      }
      const previousCommit = remote.refs.get(input.ref) ?? null;
      let comparedWith = previousCommit ?? EMPTY_TREE;
      if (previousCommit === input.commit) {
        return { status: "pushed", previousCommit };
      }
      if (previousCommit !== null) {
        const ancestor = await git(
          inRepo(["merge-base", "--is-ancestor", previousCommit, input.commit]),
        );
        if (ancestor.exitCode !== 0) {
          return refused(
            "non_fast_forward",
            "the remote branch is not an ancestor of the pinned commit",
          );
        }
      } else if (remote.head !== null) {
        // A new branch must build on the repository it goes to: a session
        // working on several repositories could otherwise put one's content
        // into another. What the bundles already hold is not fetched again.
        if (!gitRefNameAcceptable(remote.head)) {
          return refused("push_failed", "the remote's HEAD is not a branch");
        }
        const fetched = await git(
          inRepo([
            ...gitConfigArgs(FETCH_CHECK_GIT_CONFIG),
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-write-fetch-head",
            input.remoteUrl,
            `+${remote.head}:refs/push/base`,
          ]),
          true,
        );
        if (fetched.exitCode !== 0) {
          return refused("push_failed", `git fetch exited ${fetched.exitCode}`);
        }
        const common = await git(
          inRepo(["merge-base", input.commit, "refs/push/base"]),
        );
        if (common.exitCode !== 0) {
          return refused(
            "unrelated_history",
            "the pinned commit shares no history with the remote's HEAD",
          );
        }
        comparedWith = common.stdout.trim();
      }
      // The tips the session's commits are told apart from, pinned by one
      // ls-remote so a branch that moves meanwhile changes nothing here:
      // the PR base, the default branch and the target as the remote has
      // them. What the bundles already hold is not fetched again.
      const tips = new Map<string, string>();
      const base =
        checking === undefined ? undefined : remote.refs.get(checking.baseRef);
      if (base !== undefined) tips.set("base", base);
      const defaultTip = remote.refs.get("HEAD");
      if (defaultTip !== undefined) tips.set("default", defaultTip);
      if (previousCommit !== null) tips.set("target", previousCommit);
      for (const [name, sha] of tips) {
        const held = await git(inRepo(["cat-file", "-e", `${sha}^{commit}`]));
        if (held.exitCode === 0) continue;
        const fetched = await git(
          inRepo([
            ...gitConfigArgs(FETCH_CHECK_GIT_CONFIG),
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-write-fetch-head",
            input.remoteUrl,
            `${sha}:refs/push/check/${name}`,
          ]),
          true,
        );
        if (fetched.exitCode !== 0) {
          return refused(
            "push_failed",
            `git fetch of the ${name} tip exited ${fetched.exitCode}`,
          );
        }
      }
      // Work continued from another branch carries that branch's commits,
      // which this session did not make. Every branch the remote has is
      // read, and only its branches: anyone can make a `refs/pull` ref.
      // Not read for every push, as they can be many.
      let everyBranch: Promise<GitCommandResult> | undefined;
      const fetchEveryBranch = () => {
        everyBranch ??= git(
          inRepo([
            ...gitConfigArgs(FETCH_CHECK_GIT_CONFIG),
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-write-fetch-head",
            input.remoteUrl,
            "+refs/heads/*:refs/push/branches/*",
          ]),
          true,
        );
        return everyBranch;
      };
      const onRemote = [...tips.values(), "--glob=refs/push/branches/*"];
      if (checking !== undefined) {
        const judge = (not: readonly string[]) =>
          rangeAttribution(
            async (args) => {
              const result = await git(inRepo(args));
              return {
                exitCode: result.exitCode,
                stdout: result.stdout,
                ...(result.truncated === true ? { truncated: true } : {}),
              };
            },
            {
              tip: input.commit,
              not,
              expectations: checking.expectations,
              stripEmails: checking.stripEmails,
            },
          );
        let judged = await judge([...tips.values()]);
        if (judged.status === "unreadable" || judged.mismatches.length > 0) {
          const fetched = await fetchEveryBranch();
          if (fetched.exitCode !== 0) {
            return refused(
              "push_failed",
              `git fetch of the remote's branches exited ${fetched.exitCode}`,
            );
          }
          judged = await judge(onRemote);
        }
        if (judged.status === "unreadable") {
          return refused(
            "attribution_mismatch",
            "the new commits could not be read for the attribution check",
          );
        }
        if (judged.mismatches.length > 0) {
          return {
            status: "refused",
            refusal: "attribution_mismatch",
            detail: `${judged.mismatches.length} of ${judged.checked} new commits lack the issued attribution`,
            mismatches: judged.mismatches,
          };
        }
      }
      // Only lines the push adds: an address already on the remote is not
      // this push's to answer for.
      const added = await git(
        inRepo([
          "diff",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "-U0",
          `-G${INTERNAL_ROUTE_PICKAXE}`,
          comparedWith,
          input.commit,
        ]),
      );
      if (added.exitCode !== 0 || added.truncated === true) {
        return refused(
          "push_failed",
          "the new commits could not be read for the internal address check",
        );
      }
      const files = filesAddingInternalRoute(added.stdout, internalRoute);
      if (files.length > 0) {
        const names = await withheldNames(files, {
          directory: input.directory,
          scanner: options.scanner,
          deadline: input.deadline,
        });
        if (names === null) {
          return refused(
            "secret_check_unfinished",
            "the names of the files could not be checked",
          );
        }
        return {
          status: "refused",
          refusal: "internal_registry_address",
          detail: `${files.length} files add an internal registry address`,
          files: names,
        };
      }
      // As the default branch has it: one this push brings lets nothing by.
      const ignored =
        defaultTip === undefined
          ? null
          : await git(
              inRepo(["cat-file", "blob", `${defaultTip}:${SCAN_IGNORE_FILE}`]),
              false,
              MAX_LISTED_BYTES,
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
            git(inRepo(args), false, outputLimitBytes),
          directory: input.directory,
          tip: input.commit,
          not,
          ignored: parseIgnored(ignored?.exitCode === 0 ? ignored.stdout : ""),
          scanner: options.scanner,
          deadline: input.deadline,
        });
      let secrets = await look([...tips.values()]);
      if (secrets.status !== "clean") {
        const fetched = await fetchEveryBranch();
        if (fetched.exitCode !== 0) {
          return refused(
            "push_failed",
            `git fetch of the remote's branches exited ${fetched.exitCode}`,
          );
        }
        secrets = await look(onRemote);
      }
      if (secrets.status === "unfinished") {
        return refused("secret_check_unfinished", secrets.detail);
      }
      if (secrets.status === "found") {
        return {
          status: "refused",
          refusal: "secret_found",
          detail: `the new commits hold ${secrets.total} secrets or secret files`,
          files: secrets.files,
        };
      }
      if (!(await input.stillAllowed(previousCommit))) {
        return refused("push_failed", "the push is no longer allowed");
      }
      const pushed = await git(
        inRepo([
          "push",
          "--porcelain",
          "--no-verify",
          "--no-follow-tags",
          "--no-recurse-submodules",
          input.remoteUrl,
          `${input.commit}:${input.ref}`,
        ]),
        true,
      );
      if (pushed.exitCode !== 0) {
        if (workflowsPermissionRefused(pushed.stdout)) {
          return {
            status: "refused",
            refusal: "push_failed",
            detail:
              "the remote refused a workflow change without workflows permission",
            reasonCode: "workflows_refused",
          };
        }
        if (/^!\t.*\[rejected\]/m.test(pushed.stdout)) {
          return refused("non_fast_forward", "the remote rejected the update");
        }
        // Its own answer, for the ref or (a 403) for the whole push; anything
        // else broke off on the way.
        return /^!\t.*\[remote rejected\]/m.test(pushed.stdout) ||
          /returned error: 403\b/.test(pushed.stderr)
          ? refused("remote_rejected", "the remote turned the push down")
          : refused("push_failed", `git push exited ${pushed.exitCode}`);
      }
      return { status: "pushed", previousCommit };
    },
  };
}

/**
 * GitHub's porcelain line for a push an App token may not make:
 * `! <src>:<dst> [remote rejected] (refusing to allow a GitHub App to create
 * or update workflow `.github/workflows/x.yml` without `workflows` permission)`.
 * Only classified; the text itself is never kept.
 */
export function workflowsPermissionRefused(stdout: string): boolean {
  return /^!\t.*\[remote rejected\].*without `?workflows`? permission/m.test(
    stdout,
  );
}

function refused(
  refusal: Extract<GitPushResult, { status: "refused" }>["refusal"],
  detail: string,
): GitPushResult {
  return { status: "refused", refusal, detail };
}

/** `ls-remote --symref` output: where HEAD points, and each ref's commit. */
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
