import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDescriptor } from "@werft-ai/contracts";
import type { SessionHistory } from "./capture-history.ts";
import type { Remote } from "./git-environment.ts";
import type { RepositoryAccess } from "./remote-base.ts";
import { attachedRemote } from "./repository-routes.ts";
import type { SessionCheckpointsOptions } from "./session-checkpoints.ts";
import { check, type GitResult, runGit, splitSecret } from "./workspace.ts";

/** How a capture reaches the remotes of the workspace's submodules. */
export type SubmoduleAccess = {
  /** What the claim gave the session, its attached repositories included. */
  workspace?: WorkspaceDescriptor | undefined;
  repositoryTransport?: RepositoryAccess["repositoryTransport"];
  egressTraceId?: (() => string | undefined) | undefined;
};

const ANSWER_BYTES = 32 * 1024 * 1024;

/** Commits are read as they are, not as a file beside them sums them up. */
export const AS_STORED: Array<[string, string]> = [
  ["core.commitGraph", "false"],
];

/**
 * How long a worker waits for the remotes of submodules, over all it asks them
 * for: a save waits `saveMs` at most, and all of them together `allMs` in any
 * `withinMs`. A drain is shorter than that (`drainTimeoutMs`), so what it loses
 * to remotes that stay silent is `allMs`. Past either, a remote is not asked and
 * counts as one that did not answer.
 *
 * A judgement that lets a turn be stopped promises the save after it, which
 * asks the same again and is tried twice. So it gets half of what a save may
 * wait, and a third of what is left for all: where it hears its answers in
 * that, both tries have the time to hear them too.
 */
export class RemoteWaits {
  /** When any remote was being asked; asked together, they count once. */
  readonly #spans: Array<{ from: number; to: number }> = [];
  #asking = 0;

  constructor(
    /** For tests. */
    private readonly limits = {
      saveMs: 10_000,
      allMs: 20_000,
      withinMs: 120_000,
    },
  ) {}

  /** What a save, or a judgement of one, that began at `began` may still wait. */
  leftMs(began: number, judging = false): number {
    const { saveMs, allMs, withinMs } = this.limits;
    const now = performance.now();
    const waited = (since: number) =>
      this.#spans.reduce(
        (all, { from, to }) =>
          all + Math.max(0, Math.min(to, now) - Math.max(from, since)),
        0,
      );
    const own = waited(began);
    const all = allMs - (waited(now - withinMs) - own);
    return (
      (judging ? Math.min(saveMs / 2, all / 3) : Math.min(saveMs, all)) - own
    );
  }

  async during<T>(ask: () => Promise<T>): Promise<T> {
    const now = performance.now();
    if (this.#asking === 0) {
      while ((this.#spans[0]?.to ?? now) < now - this.limits.withinMs) {
        this.#spans.shift();
      }
      this.#spans.push({ from: now, to: Number.POSITIVE_INFINITY });
    }
    this.#asking += 1;
    try {
      return await ask();
    } finally {
      this.#asking -= 1;
      const last = this.#spans.at(-1);
      if (this.#asking === 0 && last) last.to = performance.now();
    }
  }
}

/**
 * The http(s) address a submodule's remote is asked at; undefined for a path
 * here or a transport that is not asked. A host that serves a repository over
 * ssh has it under the same path over https.
 */
export function askedAt(url: string): string | undefined {
  if (/^https?:\/\//i.test(url)) return url;
  const [, host, path] =
    /^ssh:\/\/(?:[^@/]*@)?([^/:]+)(?::\d*)?\/(.+)$/i.exec(url) ??
    /^(?:[^@/:]*@)?([^/:@]+):(?!:|\/\/)\/?(.+)$/.exec(url) ??
    [];
  return host === undefined ? undefined : `https://${host}/${path}`;
}

/** What a submodule's repository has already, for a remote to give the rest. */
type History = {
  objects: string;
  shallow: string;
  commits: readonly string[];
};

/** `left` as `ownCommits` reads it, and whether every remote gave its history. */
type MissingWithHistory = { left: string | undefined; whole: boolean };

/**
 * What the remotes of submodules say, during one save, that they have: the only
 * word on which it leaves a session's commit out. No answer is kept for the
 * next save, only how long they were waited for (`waits`). Git runs outside the
 * submodule, so neither what its refs say of the remote nor what its config
 * names has a part in an answer.
 */
export class RemoteAnswers {
  readonly #tips = new Map<string, Promise<string[] | undefined>>();
  readonly #missing = new Map<string, Promise<MissingWithHistory>>();
  readonly #began = performance.now();

  constructor(
    private readonly access: SubmoduleAccess | undefined,
    private readonly signal: AbortSignal,
    private readonly waits = new RemoteWaits(),
    /** Whether a save is only judged here, and comes after. */
    private readonly judging = false,
  ) {}

  /** Its branches' and tags' objects; undefined when it does not say. */
  async tips(address: string): Promise<string[] | undefined> {
    const tips = this.#tips.get(address) ?? this.#askTips(address);
    this.#tips.set(address, tips);
    return await tips;
  }

  async #askTips(address: string): Promise<string[] | undefined> {
    const listed = await this.#ask(address, "/", (url) => [
      ...["ls-remote", "--heads", "--tags", "--", url],
    ]);
    return listed?.stdout
      .split("\n")
      .flatMap((line) => /^[0-9a-f]{40,64}(?=\t)/.exec(line) ?? []);
  }

  /**
   * What `missing` answers over the object directory of a repository made for
   * it, with the commits the branches at `addresses` have beyond `had`. A
   * server gives out a commit by its id after no branch has it any more, so
   * asking for one says nothing; its branches' history does. `state` is all
   * else that answer goes by: the same is not asked twice in one save, which
   * may take several captures.
   */
  async missingWithHistory(
    addresses: readonly string[],
    had: History,
    state: unknown,
    missing: (objects: string) => Promise<string | undefined>,
  ): Promise<MissingWithHistory> {
    const key = JSON.stringify([addresses, had, state]);
    const answer =
      this.#missing.get(key) ?? this.#fetchHistory(addresses, had, missing);
    this.#missing.set(key, answer);
    return await answer;
  }

  async #fetchHistory(
    addresses: readonly string[],
    had: History,
    missing: (objects: string) => Promise<string | undefined>,
  ): Promise<MissingWithHistory> {
    const into = await mkdtemp(join(tmpdir(), "werft-submodule-remote-"));
    const env = {
      GIT_DIR: into,
      // Quoted: a submodule's name, and so its path, may have a colon in it.
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(had.objects),
    };
    try {
      const git = (args: string[], input?: string) =>
        check(this.#run(args, into, { env, input }), args[0] ?? "");
      await git(["init", "--quiet", "--bare", "--template=", into]);
      if (existsSync(had.shallow)) {
        await copyFile(had.shallow, join(into, "shallow"));
      }
      await git(
        ["update-ref", "--stdin"],
        had.commits.map((oid, at) => `create refs/had/${at} ${oid}\n`).join(""),
      );
      let whole = true;
      for (const [at, address] of addresses.entries()) {
        const fetched = await this.#ask(
          address,
          into,
          (url) => [
            ...["fetch", "--quiet", "--no-tags", "--no-write-fetch-head"],
            ...["--filter=tree:0", "--", url, `+refs/heads/*:refs/at/${at}/*`],
          ],
          env,
        );
        whole &&= fetched !== undefined;
      }
      return { left: await missing(join(into, "objects")), whole };
    } finally {
      await rm(into, { force: true, recursive: true });
    }
  }

  /**
   * Git run against the remote at `address`; undefined when it fails, or when
   * no more time is left to wait for one (`RemoteWaits`).
   */
  async #ask(
    address: string,
    cwd: string,
    args: (url: string) => string[],
    env: Record<string, string> = {},
  ): Promise<GitResult | undefined> {
    const deadlineMs = Math.ceil(this.waits.leftMs(this.#began, this.judging));
    if (deadlineMs <= 0) return undefined;
    try {
      const remote = this.#remote(address);
      // The host may have moved to https. Another transport stays refused.
      const moved = remote.route === undefined && remote.protocol === "http";
      const said = await this.waits.during(() =>
        this.#run(args(remote.route ?? remote.url), cwd, {
          deadlineMs,
          env: { ...env, ...(moved && { GIT_ALLOW_PROTOCOL: "http:https" }) },
          remote,
        }),
      );
      return said.code === 0 ? said : undefined;
    } catch {
      this.signal.throwIfAborted();
      return undefined;
    }
  }

  #remote(address: string): Remote {
    const { workspace, repositoryTransport } = this.access ?? {};
    return (
      (workspace &&
        attachedRemote(address, workspace, repositoryTransport ?? null)) ??
      splitSecret(address)
    );
  }

  #run(
    args: string[],
    cwd: string,
    options: {
      deadlineMs?: number;
      env: Record<string, string>;
      input?: string | undefined;
      remote?: Remote;
    },
  ): Promise<GitResult> {
    const { deadlineMs, env, input, remote } = options;
    return runGit(args, {
      cwd,
      ...(deadlineMs !== undefined && { deadlineMs }),
      egressTraceId: this.access?.egressTraceId?.(),
      extra: { env },
      ...(input !== undefined && { input }),
      maxStdoutBytes: ANSWER_BYTES,
      network: remote ?? null,
      overrides: AS_STORED,
      redact: (text) => text,
      signal: this.signal,
    });
  }
}

/** What the captures of one save judge submodules by, sharing its answers. */
export const submoduleGrounds = (
  options: Pick<SessionCheckpointsOptions, "clonedCommit" | "remoteBase">,
  bound: { claim: SubmoduleAccess; history?: SessionHistory } | undefined,
  waits: RemoteWaits,
  judging = false,
) => ({
  began: [bound?.history?.began, options.clonedCommit?.()],
  restored: bound?.history?.restored,
  submodules: new RemoteAnswers(
    { ...options.remoteBase, ...bound?.claim },
    new AbortController().signal,
    waits,
    judging,
  ),
});

/** The answers one save shares, or how a single capture gets its own. */
export type SubmoduleRemotes = RemoteAnswers | SubmoduleAccess | undefined;

export const remotesOf = (remotes: SubmoduleRemotes, signal: AbortSignal) =>
  remotes instanceof RemoteAnswers
    ? remotes
    : new RemoteAnswers(remotes, signal);
