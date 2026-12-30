import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type {
  BootstrapClaimResponse,
  CheckpointRef,
  CheckpointRequest,
  RestorePlanResponse,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import type {
  CheckpointManifest,
  CheckpointPreparation,
  ImageRuntime,
  RuntimeFingerprint,
  TranscriptMirror,
} from "@werft-ai/runtime-core";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import { createGitWorkspaceBundleVerifier } from "@werft-ai/storage";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import { isolatedGit } from "@werft-ai/testkit/git";
import {
  type GitHttpServer,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { fetchBranchInstructions } from "./branch-instructions.ts";
import { SessionCheckpoints } from "./session-checkpoints.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { replacedBaseInputLine } from "./unrestored-input.ts";
import { GitWorkspace } from "./workspace.ts";
import { DEFAULT_WORKSPACE_CAPTURE_LIMITS } from "./workspace-capture.ts";

/**
 * Sessions made of random steps: work, pushes and what others push, saves,
 * and workers that go on from what was saved. Two things hold in every one:
 *
 * - each save is written, and the server's verifier takes it;
 * - what a worker brings back is the workspace as it was, and where the
 *   remote has lost the history it needs, each text the session wrote or
 *   merged is in the new workspace or named as not there.
 */

const claude = realRuntimeFor("claude_agent_sdk");
const {
  profileDigestScheme: _scheme,
  restorableSchemes: _restorable,
  ...engineBuild
}: ImageRuntime = JSON.parse(claude.imageFingerprint());
const runtime: RuntimeFingerprint = {
  ...engineBuild,
  profileSha256: "a".repeat(64),
};
const resume = "engine-session-1";
const ready: CheckpointPreparation = {
  status: "ready",
  checkpoint: {
    engine: engineBuild.engine,
    resume,
    sdkVersion: engineBuild.sdkVersion,
  },
};
const nonce = "ab".repeat(32);
/** Below `large.bin`, far above anything else a scene writes. */
const LIMIT = 60_000;
/** Untracked files are read by descriptor, which not every host can. */
const procfs = existsSync("/proc/self/fd");
const verifier = createGitWorkspaceBundleVerifier();

const noise = (length: number) =>
  Array.from({ length: Math.ceil(length / 36) }, () =>
    crypto.randomUUID(),
  ).join("");
const TOKEN = /\b(?:own|theirs)-\d+\b/g;
const tokensOf = (text: string) => new Set(text.match(TOKEN) ?? []);

const FILES = ["a.txt", "b.txt", "dir/c.txt"] as const;
const file = fc.constantFrom(...FILES);
const save = fc.record({ do: fc.constant("save" as const) });
const resumed = fc.record({
  do: fc.constant("resume" as const),
  how: fc.constantFrom("restore", "reuse", "workspace"),
  /** Whether the server asks this worker to leave the remote's history out. */
  light: fc.constantFrom(true, true, true, false),
  /** From here on a bundle may not hold `large.bin`. */
  limited: fc.boolean(),
});
const push = fc.record({
  do: fc.constant("push" as const),
  to: fc.constantFrom("main", "feat"),
  force: fc.boolean(),
});
const commit = fc.record({
  do: fc.constant("commit" as const),
  /** Null for a file no other step writes. */
  file: fc.option(file),
  /** Pushed to main and fetched back, where main takes it. */
  pushed: fc.boolean(),
});
const others = fc.record({
  do: fc.constant("others" as const),
  to: fc.constantFrom("main", "feat"),
  commits: fc.integer({ min: 1, max: 2 }),
});
const step = fc.oneof(
  { weight: 5, arbitrary: save },
  { weight: 6, arbitrary: resumed },
  { weight: 9, arbitrary: commit },
  { weight: 3, arbitrary: push },
  { weight: 3, arbitrary: others },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("gone" as const) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("pull" as const),
      from: fc.constantFrom("main", "feat"),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("rebase" as const),
      onto: fc.constantFrom("main", "feat"),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("branch from" as const),
      at: fc.constantFrom("main", "main~1", "feat"),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant("edit" as const), file }),
  },
  {
    weight: 10,
    arbitrary: fc.record({
      do: fc.constantFrom(
        "fetch",
        "amend",
        "reset",
        "branch",
        "main",
        "detach",
        "stash",
        "stage",
        "prune",
        "tag",
        "others drop",
        "others fork",
        "save fails",
        "save refused",
        "submodule",
        "bump",
      ),
    }),
  },
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;
type Start = {
  /** Whether the server asks the first worker for light checkpoints. */
  light: boolean;
  /** Whether the session first pushes a file no limited bundle can hold. */
  large: boolean;
  /** Whether the remote gives a commit no branch is at. */
  byId: boolean;
  /** Whether the remote starts over after the last save. */
  gone: boolean;
  /** Whether the repository has a submodule. */
  submodule: boolean;
};

const scene = fc.record({
  start: fc.record({
    light: fc.boolean(),
    large: fc.boolean(),
    byId: fc.boolean(),
    gone: fc.boolean(),
    submodule: fc.boolean(),
  }),
  steps: fc.array(step, { minLength: 4, maxLength: 12 }),
});

const scratch = await mkdtemp(join(tmpdir(), "werft-scenes-"));
const server: GitHttpServer = await startGitHttpServer({
  intercept(request) {
    if (request.url.includes("/advertised-")) {
      request.headers.delete("git-protocol");
    }
    return undefined;
  },
});
let scenes = 0;
const git = isolatedGit(() => scratch);

afterAll(async () => {
  await server.stop();
  await rm(scratch, { force: true, recursive: true });
});

class Gateway extends FakeWorkerGateway {
  constructor(
    workspace: WorkspaceDescriptor,
    private readonly light: boolean,
    private readonly planned?: RestorePlanResponse,
    restore?: CheckpointRef,
  ) {
    super({ workspace, ...(restore === undefined ? {} : { restore }) });
    if (restore !== undefined) this.checkpointRevision = restore.revision;
  }

  override async requestCheckpoint(request: CheckpointRequest) {
    const response = await super.requestCheckpoint(request);
    return response.status === "ready" && this.light
      ? { ...response, leave_out_remote: true as const }
      : response;
  }

  override async restorePlan(
    request: Parameters<FakeWorkerGateway["restorePlan"]>[0],
  ) {
    return this.planned ?? super.restorePlan(request);
  }
}

type Saved = { manifest: CheckpointManifest; ref: CheckpointRef };

const scopeOf = (claim: BootstrapClaimResponse) => ({
  session_id: claim.session_id,
  turn_id: "turn-1",
  attempt_id: claim.attempt_id,
  lease_epoch: claim.lease_epoch,
  execution_generation: claim.execution_generation,
  auth_revision: claim.auth_revision,
});

/** The words of every text a restore should bring back or tell of. */
type Told = {
  head: string;
  branch: string | null;
  branches: string;
  /** The commit each submodule is at. */
  submodules: string;
  status: string;
  diff: string;
  staged: string;
  stashes: string;
  /** The words of the files on disk, and of each branch HEAD is not on. */
  files: Set<string>;
  elsewhere: Map<string, Set<string>>;
};

class Scene {
  readonly root: string;
  readonly origin: string;
  readonly other: string;
  readonly workspace: string;
  readonly descriptor: WorkspaceDescriptor;
  readonly objects: MemoryCheckpointObjectStore =
    createMemoryCheckpointObjectStore();
  readonly log: string[] = [];
  #words = 0;
  #generation = 0;
  #limit: number | undefined;
  #light: boolean;
  #port!: SessionCheckpoints;
  #gateway!: Gateway;
  #saved: Saved | undefined;
  /** What the clone this workspace began as had: never the session's. */
  #given = new Set<string>();
  /** What the remote has had at any time since. */
  readonly #published = new Set<string>();
  /** Where resets and drops stop: at or above it is `large.bin`. */
  #floor = "";
  /** The commit the repository came with for its submodule. */
  #lib = "";
  /** The commit that brought `large.bin`. */
  #large: string | undefined;

  constructor(readonly start: Start) {
    scenes += 1;
    this.#light = start.light;
    const name = `${start.byId ? "any" : "advertised"}-${scenes}`;
    this.root = join(scratch, name);
    this.origin = join(server.root, `${name}.git`);
    this.other = join(this.root, "other");
    this.workspace = join(this.root, "workspace");
    this.descriptor = {
      repository: {
        id: "sample-app",
        url: `${server.origin}/${name}.git`,
        branch: "main",
      },
    };
  }

  #at = (...args: string[]) => git(this.workspace, ...args);
  /** For a step that has nothing to do where git will not. */
  #try = (...args: string[]) =>
    this.#at(...args).then(
      (out) => out,
      () => undefined,
    );

  #name(kind: string) {
    this.#words += 1;
    return `${kind}-${this.#words}`;
  }

  async #write(at: string, path: string, who: "own" | "theirs") {
    this.#words += 1;
    await mkdir(join(at, path, ".."), { recursive: true });
    await writeFile(join(at, path), `${who}-${this.#words}\n`);
  }

  /** A host that cannot save untracked files gets them tracked. */
  async #trackWhereUnreadable(...paths: string[]) {
    for (const path of procfs ? [] : paths) {
      const tracked = await this.#try("ls-files", "--error-unmatch", path);
      if (tracked === undefined) await this.#at("add", path);
    }
  }

  async #commit(at: string, path: string, who: "own" | "theirs") {
    await this.#write(at, path, who);
    await git(at, "add", "--all");
    await git(at, "commit", "--quiet", "-m", `${who} ${this.#words}`);
  }

  #worker(gateway: Gateway) {
    const { workspace } = this;
    const preparer = new GitWorkspace(workspace, ["CLAUDE.md"]);
    const say = (event: string, fields?: unknown) => {
      this.log.push(`  ${event} ${JSON.stringify(fields)}`);
    };
    let waits = 0;
    const port = new SessionCheckpoints({
      // The remote always answers here, so a worker that keeps asking has
      // asked for what will never be there.
      sleep: async () => {
        waits += 1;
        if (waits > 3) throw new Error("the worker would wait for ever");
      },
      fingerprint: () => runtime,
      gateway,
      logger: {
        // Why a volume was not taken as it is.
        info: (event, fields) => {
          if (event === "workspace_metric") say(event, fields);
        },
        warn: say,
        error: say,
      },
      objectPrefix: () => "sessions/11111111-1111-4111-8111-111111111111/",
      objects: this.objects,
      workspaceRoot: workspace,
      instructionFiles: ["CLAUDE.md"],
      limits: {
        ...DEFAULT_WORKSPACE_CAPTURE_LIMITS,
        maxBundleBytes:
          this.#limit ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
      },
      instructionsCommit: () => preparer.instructionsCommit(),
      clonedCommit: () => preparer.clonedCommit(),
      refreshInstructions: (input) =>
        fetchBranchInstructions({
          ...input,
          instructionFiles: ["CLAUDE.md"],
          repositoryTransport: null,
        }),
      remoteBase: {
        repositoryTransport: null,
        clone: (descriptor, signal) => preparer.replace({ descriptor, signal }),
        attach: (repository, signal) =>
          preparer.attachRepository(repository, signal),
      },
      runtime: {
        checkpointCodec: claude.checkpointCodec,
        openTranscriptStore: claude.openTranscriptStore,
        transcriptsDirectory: claude.transcriptsDirectory,
      },
    });
    this.#port = port;
    this.#gateway = gateway;
    return { port, preparer };
  }

  #claim() {
    return this.#gateway.bootstrapClaim({
      execution_id: `execution-${this.#generation}`,
      execution_generation: this.#generation,
      credential: { kind: "launch_nonce", nonce: "nonce" },
    });
  }

  async begin() {
    await mkdir(this.root);
    const init = ["init", "--quiet", "--initial-branch=main"];
    await git(scratch, ...init, "--bare", this.origin);
    await git(scratch, ...init, this.other);
    await writeFile(join(this.other, "CLAUDE.md"), "rules\n");
    for (const path of FILES) await this.#write(this.other, path, "theirs");
    // One the session does not start on, whose words are all in the clone too.
    await git(this.other, "add", "--all");
    await git(this.other, "commit", "--quiet", "-m", "the first");
    if (this.start.submodule) {
      const lib = join(server.root, `lib-${basename(this.root)}`);
      await git(scratch, ...init, lib);
      await writeFile(join(lib, "lib.txt"), "lib\n");
      await git(lib, "add", "--all");
      await git(lib, "commit", "--quiet", "-m", "lib");
      this.#lib = (await git(lib, "rev-parse", "HEAD")).trim();
      const url = `${server.origin}/${basename(lib)}/.git`;
      await git(this.other, "submodule", "--quiet", "add", url, "lib");
      await git(lib, "commit", "--quiet", "--allow-empty", "-m", "newer");
    }
    await this.#commit(this.other, "theirs.txt", "theirs");
    await git(this.other, "push", "--quiet", this.origin, "main");
    this.#generation = 1;
    const { port, preparer } = this.#worker(
      new Gateway(this.descriptor, this.start.light),
    );
    const signal = new AbortController().signal;
    await preparer.prepare({
      descriptor: this.descriptor,
      restore: null,
      signal,
    });
    await this.#beganAsClone();
    await this.#speak(await port.restorePlan(await this.#claim(), signal));
    if (this.start.large) {
      await writeFile(join(this.workspace, "large.bin"), noise(2 * LIMIT));
      await this.#at("add", "--all");
      await this.#at("commit", "--quiet", "-m", "large");
      this.#floor = (await this.#at("rev-parse", "HEAD")).trim();
      this.#large = this.#floor;
      await this.#push("main", false);
    }
  }

  async #beganAsClone() {
    this.#given = await this.#wordsOnDisk();
    this.#floor = (await this.#at("rev-parse", "HEAD")).trim();
  }

  async #speak(plan: { sessionStore?: unknown }) {
    await (plan.sessionStore as TranscriptMirror).append(
      { projectKey: "-workspace", sessionId: resume },
      [{ type: "user", uuid: crypto.randomUUID(), message: "hi" }],
    );
  }

  async #push(to: string, force: boolean) {
    const pushed = await this.#try(
      "push",
      "--quiet",
      ...(force ? ["--force"] : []),
      this.origin,
      `HEAD:refs/heads/${to}`,
    );
    if (pushed === undefined) return;
    await this.#at("fetch", "--quiet", "origin");
    await this.#notePublished();
  }

  async #onRemote() {
    return tokensOf(await git(this.origin, "log", "--branches", "-m", "-p"));
  }

  async #notePublished() {
    for (const word of await this.#onRemote()) this.#published.add(word);
  }

  /** The others' clone at what the remote has now on `branch`, if anything. */
  async #othersOn(branch: string) {
    const has = await git(
      this.origin,
      "rev-parse",
      "--verify",
      `refs/heads/${branch}`,
    ).catch(() => undefined);
    const from = has === undefined ? "main" : branch;
    await git(this.other, "fetch", "--quiet", this.origin, from);
    await git(
      this.other,
      ...["switch", "--quiet", "--discard-changes"],
      ...["--force-create", branch, "FETCH_HEAD"],
    );
  }

  /** What no branch of the remote has is gone from it, as after its gc. */
  async #forget() {
    await git(this.origin, "reflog", "expire", "--expire=now", "--all");
    await git(this.origin, "gc", "--quiet", "--prune=now");
  }

  async run(step: Step) {
    switch (step.do) {
      case "save":
        return this.save();
      case "save fails": {
        const put = this.objects.putImmutable;
        this.objects.putImmutable = async () => {
          throw new Error("the store is down");
        };
        const saved = await this.#publish().finally(() => {
          this.objects.putImmutable = put;
        });
        expect(saved).toBeUndefined();
        return;
      }
      case "save refused": {
        // Written, and turned away by the server, as one it could not open was.
        const at = this.#gateway.checkpointRevision;
        await this.#publish();
        this.#gateway.checkpointRevision = at;
        const claim = await this.#claim();
        return this.#port.finalizeRefused("refused", scopeOf(claim));
      }
      case "resume":
        return this.resume(step);
      case "edit":
        await this.#write(this.workspace, step.file, "own");
        await this.#write(this.workspace, "new.txt", "own");
        return this.#trackWhereUnreadable(step.file, "new.txt");
      case "stage":
        await this.#write(this.workspace, "a.txt", "own");
        await this.#at("add", "a.txt");
        return;
      case "commit":
        await this.#commit(
          this.workspace,
          step.file ?? `own-${this.#words + 1}.txt`,
          "own",
        );
        if (step.pushed) await this.#push("main", false);
        return;
      case "push":
        return this.#push(step.to, step.force);
      case "fetch":
        await this.#at("fetch", "--quiet", "origin");
        return;
      case "pull": {
        await this.#at("fetch", "--quiet", "origin");
        const merged = await this.#try(
          ...["merge", "--quiet", "--no-edit", "-X", "ours"],
          `origin/${step.from}`,
        );
        if (merged === undefined) await this.#try("merge", "--abort");
        return;
      }
      case "rebase": {
        await this.#at("fetch", "--quiet", "origin");
        const moved = await this.#try(
          ...["rebase", "--quiet", "-X", "theirs"],
          `origin/${step.onto}`,
        );
        if (moved === undefined) await this.#try("rebase", "--abort");
        return;
      }
      case "branch from": {
        await this.#at("fetch", "--quiet", "origin");
        const switched = await this.#try(
          ...["switch", "--quiet", "--create", this.#name("side")],
          ...["--no-track", `origin/${step.at}`],
        );
        if (switched === undefined) return;
        return this.#commit(
          this.workspace,
          `own-${this.#words + 1}.txt`,
          "own",
        );
      }
      case "amend":
        if ((await this.#at("rev-parse", "HEAD")).trim() === this.#floor) {
          return;
        }
        await this.#at(
          ...["commit", "--quiet", "--amend", "--allow-empty"],
          ...["-m", this.#name("amended")],
        );
        return;
      case "reset": {
        const above = await this.#try(
          ...["merge-base", "--is-ancestor", this.#floor, "HEAD~1"],
        );
        if (above !== undefined) {
          await this.#at("reset", "--quiet", "--hard", "HEAD~1");
        }
        return;
      }
      case "branch":
        await this.#at(
          ...["switch", "--quiet", "--create", this.#name("side")],
        );
        return;
      case "main":
        await this.#try("switch", "--quiet", "main");
        return;
      case "detach":
        await this.#at("switch", "--quiet", "--detach");
        return;
      case "stash":
        await this.#write(this.workspace, "b.txt", "own");
        await this.#trackWhereUnreadable("b.txt");
        await this.#try("stash", "push", "--quiet");
        return;
      case "tag":
        await this.#at("tag", this.#name("mark"));
        return;
      case "submodule":
        await this.#at("submodule", "--quiet", "update", "--init");
        return;
      case "bump":
        if (!existsSync(join(this.workspace, "lib", ".git"))) return;
        await git(
          join(this.workspace, "lib"),
          ...["checkout", "--quiet", "origin/main"],
        );
        await this.#at("add", "lib");
        return;
      case "prune":
        await this.#at("reflog", "expire", "--expire=now", "--all");
        await this.#at("gc", "--quiet", "--prune=now");
        return;
      case "others":
        await this.#othersOn(step.to);
        for (let at = 0; at < step.commits; at += 1) {
          await this.#commit(
            this.other,
            at === 0 ? "theirs.txt" : "CLAUDE.md",
            "theirs",
          );
        }
        await git(this.other, "push", "--quiet", this.origin, step.to);
        return this.#notePublished();
      case "others fork": {
        // A branch that left main before the session started.
        await git(this.other, "fetch", "--quiet", this.origin, "main");
        const forked = await git(
          this.other,
          ...["switch", "--quiet", "--discard-changes"],
          ...["--force-create", "feat", "FETCH_HEAD~1"],
        ).catch(() => undefined);
        if (forked === undefined) return;
        await this.#commit(this.other, "forked.txt", "theirs");
        const push = ["push", "--quiet", "--force", this.origin, "feat"];
        await git(this.other, ...push);
        return this.#notePublished();
      }
      case "others drop":
        // The last commit of main is taken back, whosever it is.
        await this.#othersOn("main");
        if (
          (await git(
            this.other,
            ...["rev-list", "--count", "--first-parent", "HEAD"],
          ).then(Number)) < (this.start.large ? 5 : 3)
        ) {
          return;
        }
        await git(this.other, "reset", "--quiet", "--hard", "HEAD~1");
        await git(
          this.other,
          "push",
          "--quiet",
          "--force",
          this.origin,
          "main",
        );
        return this.#forget();
      case "gone": {
        await this.#othersOn("main");
        const fresh = this.#name("fresh");
        await git(this.other, "checkout", "--quiet", "--orphan", fresh);
        await git(this.other, "rm", "-r", "--quiet", "--force", ".");
        await writeFile(join(this.other, "CLAUDE.md"), "rules\n");
        await this.#commit(this.other, "theirs.txt", "theirs");
        await git(
          this.other,
          ...["push", "--quiet", "--force", this.origin],
          `${fresh}:main`,
        );
        const listed = await git(
          this.origin,
          ...["for-each-ref", "--format=%(refname)", "refs/heads/"],
        );
        for (const ref of listed.trim().split("\n")) {
          if (ref !== "refs/heads/main") {
            await git(this.origin, "update-ref", "-d", ref);
          }
        }
        await this.#forget();
        return this.#notePublished();
      }
    }
  }

  async #publish() {
    // A step that moved the workspace leaves a submodule's folder behind.
    await this.#at("submodule", "--quiet", "update");
    const claim = await this.#claim();
    const ref = await this.#port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    if (ref === null) return undefined;
    this.#gateway.checkpointRevision = ref.revision;
    const bytes = await this.objects.get(
      ref.manifest_ref,
      ref.manifest_version,
    );
    return {
      manifest: claude.checkpointCodec.decode(bytes as Uint8Array),
      ref,
    };
  }

  async save() {
    const saved = await this.#publish();
    if (saved === undefined) throw new Error("the save was refused");
    this.#saved = saved;
    const { workspace } = saved.manifest;
    this.log.push(
      `  saved v${saved.manifest.version} on ${workspace.baseBundles?.length ?? 0}, ${workspace.bundle.bytes} bytes, ${JSON.stringify(workspace.remoteBase ?? null)}`,
    );
    // As finalize: the chain as it was stored, and nothing else.
    const at = await mkdtemp(join(this.root, "verify-"));
    const links = await Promise.all(
      [...(workspace.baseBundles ?? []), workspace.bundle].map(
        async ({ bytes, key, version }, index) => {
          const path = join(at, `${index}.bundle`);
          const body = await this.objects.get(key, version);
          await writeFile(path, body as Uint8Array);
          return { bytes, key, path };
        },
      ),
    );
    const tip = links.pop();
    if (tip === undefined) throw new Error("a save without a bundle");
    const verdict = await verifier.verify({
      ...tip,
      ...(links.length > 0 && { bases: links }),
      commit: workspace.gitCommit,
      ...(workspace.remoteBase && { needs: workspace.remoteBase.needs }),
      ...(workspace.sources && { sources: workspace.sources }),
    });
    await rm(at, { force: true, recursive: true });
    expect(verdict.status === "restorable" ? "" : verdict.reason).toBe("");
  }

  async #wordsOnDisk() {
    const words = new Set<string>();
    for (const path of await readdir(this.workspace, { recursive: true })) {
      if (path === ".git" || path.startsWith(".git/")) continue;
      const text = await readFile(join(this.workspace, path), "utf8").catch(
        () => "",
      );
      for (const word of tokensOf(text)) words.add(word);
    }
    return words;
  }

  async #state(): Promise<Told> {
    const branch = (await this.#try("symbolic-ref", "--short", "HEAD"))?.trim();
    const branches = await this.#at(
      ...["for-each-ref", "--format=%(refname:short) %(objectname)"],
      "refs/heads/",
    );
    const elsewhere = new Map<string, Set<string>>();
    // What HEAD builds on is told with HEAD's own commits.
    const apart = await this.#at(
      ...["for-each-ref", "--format=%(refname:short)", "--no-merged=HEAD"],
      "refs/heads/",
    );
    for (const name of apart.trim().split("\n")) {
      if (name === "") continue;
      const text = await this.#try("grep", "-h", "-e", "-", name, "--");
      elsewhere.set(name, tokensOf(text ?? ""));
    }
    return {
      head: (await this.#at("rev-parse", "HEAD")).trim(),
      branch: branch ?? null,
      branches,
      submodules: await this.#at("ls-files", "--stage", "--", "lib"),
      status: await this.#at("status", "--porcelain"),
      diff: await this.#at("diff", "HEAD"),
      staged: await this.#at("diff", "--cached"),
      stashes: await this.#at("stash", "list", "--format=%T"),
      files: await this.#wordsOnDisk(),
      elsewhere,
    };
  }

  async resume(
    { how, light, limited }: Omit<Extract<Step, { do: "resume" }>, "do">,
    { saved = false } = {},
  ) {
    if (!saved) await this.save();
    const { manifest, ref } = this.#saved as Saved;
    const savedLight = this.#light;
    const before = await this.#state();
    const offer = await this.#port.workspaceSeal();
    if (how === "reuse") {
      if (offer === undefined) throw new Error("the volume was not sealed");
      await writeFile(
        join(this.workspace, ".git", "werft-workspace-stamp"),
        nonce,
      );
    } else {
      await rm(this.workspace, { force: true, recursive: true });
      await mkdir(this.workspace);
    }
    // Only a light save can hold less than `large.bin`, and only while the
    // remote has it: with nobody to leave it to, a refusal is the answer.
    if (
      limited &&
      light &&
      this.#large !== undefined &&
      (await this.#remoteReaches(this.#large, "main"))
    ) {
      this.#limit = LIMIT;
    }
    this.#light = light || this.#limit !== undefined;
    this.#generation += 1;
    const { port } = this.#worker(
      new Gateway(
        this.descriptor,
        this.#light,
        {
          status: "ready",
          plan: {
            revision: ref.revision,
            manifest_ref: ref.manifest_ref,
            manifest_sha256: ref.manifest_sha256,
            engine: manifest.engine,
            resume: manifest.resume,
            cwd: manifest.cwd,
            git_commit: manifest.workspace.gitCommit,
            artifacts: [],
            object_keys: [],
          },
        },
        ref,
      ),
    );
    const claim = await this.#claim();
    const plan = await port.restorePlan(
      how === "workspace"
        ? {
            ...claim,
            restore: null,
            workspace_restore: ref,
            workspace_stale: true,
          }
        : how === "restore" || offer === undefined
          ? claim
          : {
              ...claim,
              workspace_reuse: {
                nonce,
                fingerprint: offer.fingerprint,
                ...(offer.instructions_commit === undefined
                  ? {}
                  : { instructions_commit: offer.instructions_commit }),
              },
            },
      new AbortController().signal,
    );
    if (how === "workspace") await this.#speak(plan);
    const after = await this.#state();
    if (plan.replacedBase === undefined) {
      // Neither the index nor the stash is in what the server did not ask
      // to be light, which a volume taken as it is has all the same.
      const carried = ({ staged, status, stashes, ...rest }: Told) =>
        savedLight || ("reusedVolume" in plan && plan.reusedVolume)
          ? { ...rest, staged, status, stashes }
          : rest;
      expect(carried(after)).toEqual(carried(before));
      return;
    }

    const told = replacedBaseInputLine(plan.replacedBase);
    this.log.push(`  onto a fresh clone: ${told}`);
    const kept = await Promise.all(
      (manifest.workspace.remoteBase?.needs ?? []).map(async (need) =>
        (await this.#remoteReaches(need)) ? need : "",
      ),
    );
    if (kept.every((need) => need !== "")) {
      throw new Error("the remote still has all this checkpoint needs");
    }
    const remote = await this.#onRemote();
    const { lost, elsewhere, branches, stashes } = plan.replacedBase;
    const silent: string[] = [];
    const missing = (words: Iterable<string>) =>
      [...words].filter(
        (word) => !this.#given.has(word) && !after.files.has(word),
      );
    for (const word of missing(before.files)) {
      const said =
        (lost !== undefined && this.#published.has(word)) ||
        (elsewhere !== undefined && remote.has(word));
      if (!said) silent.push(word);
    }
    for (const [name, words] of before.elsewhere) {
      if (branches.includes(name)) continue;
      for (const word of missing(words)) {
        if (after.elsewhere.get(name)?.has(word)) continue;
        if (remote.has(word)) continue;
        if (lost !== undefined && this.#published.has(word)) continue;
        silent.push(`${word} of ${name}`);
      }
    }
    if (
      before.submodules !== "" &&
      !before.submodules.includes(this.#lib) &&
      before.submodules !== after.submodules &&
      lost === undefined &&
      !plan.replacedBase.kept.includes("lib")
    ) {
      silent.push(before.submodules);
    }
    expect(silent).toEqual([]);
    const entries = (list: string) => list.split("\n").filter(Boolean).length;
    expect(entries(after.stashes) + stashes.length).toBe(
      entries(before.stashes),
    );
    expect(after.branch).toBe(before.branch);
    await this.#beganAsClone();
  }

  async #remoteReaches(commit: string, branch = "") {
    const listed = await git(
      this.origin,
      ...["for-each-ref", `--contains=${commit}`, `refs/heads/${branch}`],
    ).catch(() => "");
    return listed !== "";
  }
}

/** Plays one scene, and says every step of it where something is lost. */
async function play(start: Start, steps: readonly Step[]) {
  const session = new Scene(start);
  try {
    await session.begin();
    for (const step of steps) {
      session.log.push(JSON.stringify(step));
      await session.run(step);
    }
    session.log.push("the last worker");
    await session.save();
    if (start.gone) await session.run({ do: "gone" });
    await session.resume(
      { how: "restore", light: true, limited: false },
      { saved: true },
    );
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${session.log.join("\n")}`,
      { cause: error },
    );
  } finally {
    await rm(session.root, { force: true, recursive: true });
    await rm(session.origin, { force: true, recursive: true });
  }
}

test("a session keeps what it holds across any run of saves and workers", async () => {
  await assertProperty(
    fc.asyncProperty(scene, ({ start, steps }) => play(start, steps)),
    { runs: 12 },
  );
}, 600_000);

describe("a saved session is saved again once it works on a commit of the remote's it did not build on before", () => {
  const start: Start = {
    light: true,
    large: false,
    byId: true,
    gone: false,
    submodule: false,
  };
  const work: Step = { do: "commit", file: "a.txt", pushed: false };
  const save: Step = { do: "save" };
  const older: Step = { do: "branch from", at: "main~1" };
  const forked: Step[] = [work, save, { do: "others fork" }];
  for (const [name, steps] of [
    ["a branch from an older commit", [work, save, older]],
    [
      "another branch, and back",
      [...forked, { do: "branch from", at: "feat" }, save, { do: "main" }],
    ],
    ["a merge of a branch", [...forked, { do: "pull", from: "feat" }]],
    ["a rebase onto a branch", [...forked, { do: "rebase", onto: "feat" }]],
    [
      "a rebase onto newer commits",
      [
        work,
        save,
        { do: "others", to: "main", commits: 2 },
        { do: "rebase", onto: "main" },
      ],
    ],
    ["several saves later", [work, save, older, save, work, save]],
    [
      "after saves of it were refused",
      [work, save, older, { do: "save refused" }, work, { do: "save refused" }],
    ],
  ] as Array<[string, Step[]]>) {
    test(name, () => play(start, steps), 60_000);
  }
});

describe("a session keeps the commit its submodule was moved on to", () => {
  const moved: Step[] = [{ do: "submodule" }, { do: "bump" }];
  const start: Start = {
    light: true,
    large: false,
    byId: true,
    gone: false,
    submodule: true,
  };
  for (const [name, from, steps] of [
    ["uncommitted", start, moved],
    ["uncommitted, in a whole checkpoint", { ...start, light: false }, moved],
    ["uncommitted, onto a fresh clone", { ...start, gone: true }, moved],
    [
      "committed, onto a fresh clone",
      { ...start, gone: true },
      [...moved, { do: "commit", file: null, pushed: false }],
    ],
  ] as Array<[string, Start, Step[]]>) {
    test(name, () => play(from, steps), 60_000);
  }
});
