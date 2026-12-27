import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDescriptor } from "@werft-ai/contracts";
import type { Remote } from "./git-environment.ts";
import type { RepositoryAccess } from "./remote-base.ts";
import { attachedRemote } from "./repository-routes.ts";
import { check, type GitResult, runGit, splitSecret } from "./workspace.ts";

/** How a capture reaches the remotes of the workspace's submodules. */
export type SubmoduleAccess = {
  /** What the claim gave the session, its attached repositories included. */
  workspace?: WorkspaceDescriptor | undefined;
  repositoryTransport?: RepositoryAccess["repositoryTransport"];
  egressTraceId?: (() => string | undefined) | undefined;
};

const ANSWER_WITHIN_MS = 30_000;
/** All the asking of one capture, however many remotes stay silent. */
const ANSWERS_WITHIN_MS = 60_000;
const ANSWER_BYTES = 32 * 1024 * 1024;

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

/**
 * What the remotes of submodules say, during one capture, that they have: the
 * only word on which it leaves a session's commit out. Nothing is kept for the
 * next capture, and git runs outside the submodule, so neither what its refs
 * say of the remote nor what its config names has a part in an answer.
 */
export class RemoteAnswers {
  readonly #tips = new Map<string, Promise<string[] | undefined>>();
  #until: number | undefined;

  constructor(
    private readonly access: SubmoduleAccess | undefined,
    private readonly signal: AbortSignal,
    /** For tests. */
    private readonly allWithinMs = ANSWERS_WITHIN_MS,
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
   * Hands `read` the object directory of a repository made for it, with the
   * commits the branches at `addresses` have beyond `had`, and whether every
   * remote gave its own. A server gives out a commit by its id after no branch
   * has it any more, so asking for one says nothing; its branches' history does.
   */
  async withHistory<T>(
    addresses: readonly string[],
    had: { objects: string; shallow: string; commits: readonly string[] },
    read: (objects: string, whole: boolean) => Promise<T>,
  ): Promise<T> {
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
      return await read(join(into, "objects"), whole);
    } finally {
      await rm(into, { force: true, recursive: true });
    }
  }

  /** Git run against the remote at `address`; undefined when it fails. */
  async #ask(
    address: string,
    cwd: string,
    args: (url: string) => string[],
    env: Record<string, string> = {},
  ): Promise<GitResult | undefined> {
    this.#until ??= Date.now() + this.allWithinMs;
    const leftMs = this.#until - Date.now();
    if (leftMs <= 0) return undefined;
    try {
      const remote = this.#remote(address);
      // The host may have moved to https. Another transport stays refused.
      const moved = remote.route === undefined && remote.protocol === "http";
      const said = await this.#run(args(remote.route ?? remote.url), cwd, {
        deadlineMs: Math.min(ANSWER_WITHIN_MS, leftMs),
        env: { ...env, ...(moved && { GIT_ALLOW_PROTOCOL: "http:https" }) },
        remote,
      });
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
      overrides: [],
      redact: (text) => text,
      signal: this.signal,
    });
  }
}
