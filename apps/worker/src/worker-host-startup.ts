import type {
  AdditionalWorkspaceRepository,
  BootstrapClaimResponse,
  MemoryDropped,
  RepositoryAttachOrder,
  RepositoryAttachResult,
  WorkerScope,
  WorkerStartKind,
} from "@werft-ai/contracts";
import {
  REPOSITORY_PINS_MAX,
  repositoryInstructionsOn,
} from "@werft-ai/contracts";
import {
  type AgentRun,
  type RuntimeStart,
  type RuntimeStartConfig,
  runtimeRequirementsOf,
  unmetFeatures,
  unsupportedFeaturesReason,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { RuntimeResumePlan, WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerLogger } from "./console-logger.ts";
import { messageOf as describe } from "./message-of.ts";
import { GITHUB_NPM_SECRET } from "./package-managers.ts";
import type { PendingRequestRegistry } from "./pending-requests.ts";
import { goPrivateModules } from "./repository-routes.ts";
import type { SecretScrubber } from "./secret-scrubber.ts";
import {
  attachedEnvironments,
  sessionEnvironments,
} from "./session-environment.ts";
import {
  STARTED_OVER_DAMAGED_INPUT_LINE,
  STARTED_OVER_INPUT_LINE,
} from "./unrestored-input.ts";
import { settledWithin } from "./waits.ts";
import {
  PACKAGE_RELEASE_MS,
  type Stop,
  type WorkerHostOptions,
} from "./worker-host-types.ts";
import { type AttachedRepositories, AttachLimitError } from "./workspace.ts";
import {
  absentServersInputLine,
  firstInputLine,
  restoreNotices,
} from "./workspace-mcp-left-out.ts";
import { reportReuseDeclined } from "./workspace-reuse.ts";

/**
 * Whether the session follows what its repositories say. The switch is only on
 * the claim of a session that has one from the start; no other is ever off.
 */
const followsRepositories = (claim: BootstrapClaimResponse) =>
  claim.workspace.repository === null ||
  repositoryInstructionsOn(claim.runtime_config.project_settings);

const registeredIn = (claim: BootstrapClaimResponse, id: string | null) =>
  (claim.registered_skills ?? [])
    .filter(({ repository_id }) => repository_id === id)
    .map(({ path }) => path);

/** What the startup steps read of the host, and the host's waits they run under. */
export type WorkerStartupDeps = {
  readonly checkpoints: WorkerCheckpointPort;
  readonly logger: WorkerLogger;
  readonly options: WorkerHostOptions;
  readonly pending: PendingRequestRegistry | undefined;
  readonly preparation: AbortController;
  readonly scope: WorkerScope;
  readonly stopping: Stop | undefined;
  untilStopped<T>(work: Promise<T>): Promise<T | undefined>;
  withinGrace(ms: number): number;
  withRetry<T>(call: () => Promise<T>, giveUp?: () => boolean): Promise<T>;
};

/**
 * The worker's steps before the first input: the memory folder, extension
 * bundles, engine routes, workspace and restore, repository pins and attaches,
 * and the ready report.
 */
export class WorkerStartup {
  /** The restore in flight or done, settled either way; see `shutdown`. */
  restoring: Promise<void> | undefined;
  /** Where the claim's memory folder was laid out; undefined when none was. */
  memoryDirectory: string | undefined;
  // Attachments run one at a time, and only once the workspace is prepared
  // and restored: an order can come with the first heartbeat, before
  // `startUp` has a `.git` to add a remote to. `attaching` keeps a repeated
  // order from queueing the same fetch twice.
  startAttachments: () => void = () => {};
  private attachQueue = new Promise<void>((resolve) => {
    this.startAttachments = resolve;
  });
  private readonly attaching = new Set<string>();
  // Repository id to the pinned commit startup could not fetch: an order
  // queued before the failure still names that commit.
  private readonly restoreFailures = new Map<string, string>();
  /** What startup fetched of the additional repositories, by id. */
  private fetched: ReadonlyMap<string, string> = new Map();
  /** Said before the first input: servers left out and what the workspace lacks. */
  unrestoredLine: string | undefined;
  /** Told with the first input: what the restore left behind, by name. */
  restoreNotices: readonly string[] = [];
  /**
   * Said before the next input: files the session's earlier attempts'
   * read-write turns changed and could not tell, as the mount answered them.
   */
  earlierDropped: MemoryDropped | undefined;
  /** The disk holds what this attempt did not put there. */
  leftoverDisk = false;
  /** The last workspace is gone and this attempt prepared a new one. */
  private startedOver = false;
  // What the startup report says, on the monotonic clock.
  private startKind: WorkerStartKind | undefined;
  private workspaceDone: { at: number; ms: number } | undefined;
  /** What the package managers take from the engine's environment. */
  private packageVariables: Readonly<Record<string, string>> | undefined;

  constructor(private readonly deps: WorkerStartupDeps) {}

  /**
   * The claim's extension bundles, in place before the engine starts. Unlike
   * the instruction files this is fatal: a session that pinned a bundle never
   * runs without it, so an error here fails the start and its reason is the
   * release's.
   */
  /**
   * Lays the agent's memory folder out when the claim names one. A folder
   * that cannot be fetched or laid out is left out, and the engine's memory
   * stays off: the session runs without what it remembered, not at all less.
   */
  async mountMemory(claim: BootstrapClaimResponse): Promise<void> {
    const memory = this.deps.options.memory;
    if (claim.agent_memory !== true || memory === undefined) return;
    try {
      this.memoryDirectory = await this.deps.untilStopped(
        memory.mount({ ...this.deps.scope, turn_id: null }),
      );
      this.earlierDropped = memory.earlierDropped();
    } catch (error) {
      this.deps.logger.warn("worker.memory.not_mounted", {
        reason: describe(error),
      });
    }
  }

  async publishExtensions(claim: BootstrapClaimResponse): Promise<void> {
    const bundles = claim.runtime_config.extensions;
    if (bundles === undefined) return;
    if (bundles.length > 0 && !claim.runtime_config.tools.includes("Skill")) {
      throw new Error(
        `This session pins extension bundles (${bundles.map((bundle) => bundle.name).join(", ")}), whose skills the model uses only through the "Skill" tool, and the tools it runs with do not list it. Release the agent with a tool list that has "Skill".`,
      );
    }
    const publish = this.deps.options.extensionBundles;
    if (publish === undefined) {
      throw new Error("This worker cannot publish extension bundles");
    }
    await this.deps.untilStopped(publish(claim, this.deps.preparation.signal));
  }

  async placeInstructions(claim: BootstrapClaimResponse): Promise<void> {
    // A convenience file: the engine's prompt carries the same text.
    // Raced with a stop like the other stages, so slow I/O cannot hold
    // the shutdown back.
    const placing = this.deps.options.placeInstructions;
    if (placing !== undefined) {
      await this.deps.untilStopped(
        placing(claim, this.deps.preparation.signal)
          .then((placement) =>
            this.deps.logger.info("worker.instruction_files.placed", {
              placement,
            }),
          )
          .catch((error: unknown) =>
            this.deps.logger.warn("worker.instruction_files.not_placed", {
              reason: describe(error),
            }),
          ),
      );
    }
  }

  /**
   * What the engine is handed from the claim besides its plan: the git
   * settings, the authorities its tools trust (written first), how its person
   * asks for a hide, the variables, those of a repository attached later
   * through a call, and what it is to send of itself, as this session's.
   */
  async engineInputs(
    claim: BootstrapClaimResponse,
    scrubber: SecretScrubber,
  ): Promise<
    Pick<
      RuntimeStartConfig,
      | "gitEnvironment"
      | "egressTrust"
      | "sessionEnvironment"
      | "shellEnvironment"
      | "telemetry"
    > &
      Pick<
        RuntimeStart,
        | "allowRules"
        | "allowRulesLeftOut"
        | "privateRepositories"
        | "privateRepositoriesLeftOut"
        | "repositoryEnvironments"
        | "repositoryGuides"
      >
  > {
    const { gateway, engineTelemetry, guides } = this.deps.options;
    const telemetry =
      claim.engine_telemetry && engineTelemetry?.open(claim.engine_telemetry);
    if (telemetry)
      engineTelemetry?.hold(telemetry, {
        credentials: { authorization: `Bearer ${claim.session_credential}` },
        scrubber,
      });
    const attached = gateway.attachedEnvironment?.bind(gateway);
    const known = gateway.privateRepositories?.bind(gateway);
    const written = gateway.allowRules?.bind(gateway);
    const leftOut =
      (what: "allow_rules" | "private_repositories") => (count: number) => {
        if (count > 0)
          this.deps.logger.warn(`worker.${what}.left_out`, {
            left_out: count,
            reason: "no_room",
          });
      };
    const gitEnvironment = this.deps.options.gitEnvironment?.(claim);
    const egressTrust = await this.deps.options.egressTrust?.(claim);
    const environments = sessionEnvironments(claim.session_environment);
    return {
      ...environments,
      ...(this.packageVariables === undefined
        ? {}
        : {
            sessionEnvironment: {
              ...environments.sessionEnvironment,
              ...this.packageVariables,
            },
          }),
      ...(attached === undefined
        ? {}
        : {
            repositoryEnvironments: () =>
              attachedEnvironments(() => attached({ ...this.deps.scope })),
          }),
      ...(guides === undefined ? {} : { repositoryGuides: () => guides.all() }),
      ...(written === undefined
        ? {}
        : {
            allowRules: async () =>
              (await written({ ...this.deps.scope })).rules,
            // Their number alone: the rules are the owners' own words.
            allowRulesLeftOut: leftOut("allow_rules"),
          }),
      ...(known === undefined
        ? {}
        : {
            privateRepositories: async () => {
              const told = await known({ ...this.deps.scope, every: true });
              return { names: told.repositories, every: told.every === true };
            },
            privateRepositoriesLeftOut: leftOut("private_repositories"),
          }),
      ...(gitEnvironment === undefined ? {} : { gitEnvironment }),
      ...(egressTrust === undefined ? {} : { egressTrust }),
      ...(telemetry === undefined ? {} : { telemetry }),
    };
  }

  /**
   * The engine's git routes and package manager configuration for the
   * claim's repositories, written again whenever one is attached. Each file
   * is staged and renamed into place, so git and go never read half of one.
   */
  async writeEngineRoutes(
    claim: BootstrapClaimResponse,
    goingOn: () => boolean = () => true,
  ): Promise<void> {
    // Not a boundary: the gate judges every repository the route is asked for.
    const token =
      claim.repository_access?.token ??
      [
        claim.workspace.repository,
        ...(claim.workspace.additional_repositories ?? []),
      ].find((repository) => repository?.access !== undefined)?.access?.token;
    const routed =
      (await this.deps.options
        .repositoryRoutes?.(claim.workspace, token)
        .catch((error: unknown) => {
          this.deps.logger.warn("worker.repository_routes.not_written", {
            reason: describe(error),
          });
          return false;
        })) ?? false;
    // Startup asks between the two files, as it does between its steps.
    if (!goingOn()) return;
    // Nor this: the proxy is. Without it an install fails. A Go module named
    // private with no route to it would go to github.com directly.
    this.packageVariables = await this.deps.options
      .packageManagers?.(
        claim.packages.access.token,
        routed ? goPrivateModules(claim.workspace) : [],
        claim.session_environment?.some(
          ({ name, source }) =>
            name === GITHUB_NPM_SECRET && source === "api_connection",
        ),
      )
      .catch((error: unknown) => {
        this.deps.logger.warn("worker.package_managers.not_written", {
          reason: describe(error),
        });
        return undefined;
      });
  }

  /**
   * Fetches the repositories the agent attached mid-session, one at a time,
   * and reports each outcome
   * on the next control poll. One whose fetch a stop cut short is left
   * unreported: it stays pending for the next attempt, whose claim already
   * carries it.
   */
  onAttachments(
    claim: BootstrapClaimResponse,
    orders: RepositoryAttachOrder[],
  ): void {
    for (const order of orders) {
      if (this.attaching.has(order.id)) continue;
      this.attaching.add(order.id);
      this.attachQueue = this.attachQueue
        .then(() => this.attachOne(claim, order))
        .finally(() => this.attaching.delete(order.id));
    }
  }

  private async attachOne(
    claim: BootstrapClaimResponse,
    order: RepositoryAttachOrder,
  ): Promise<void> {
    const attach = this.deps.options.workspace.attachRepository;
    // `commit` is the session's pin: the fetch takes it and the report echoes
    // it, so settling keeps the pin as it is. An order handed out before the
    // claim's repositories were pinned has none; the claim's entry has it.
    // One startup could not restore is fetched anew at the branch's tip.
    const { receipt_id, commit: ordered, ...entry } = order;
    const lost = this.restoreFailures.get(order.id);
    const pinned =
      ordered !== undefined && ordered !== lost
        ? ordered
        : claim.workspace.additional_repositories?.find(
            (listed) => listed.id === order.id,
          )?.commit;
    const repository: AdditionalWorkspaceRepository = {
      ...entry,
      ...(pinned === undefined ? {} : { commit: pinned }),
      ...(claim.repository_access === undefined
        ? {}
        : { access: claim.repository_access }),
    };
    let result: RepositoryAttachResult;
    try {
      if (attach === undefined) {
        throw new Error("This worker's workspace takes no repository");
      }
      const commit = await attach.call(
        this.deps.options.workspace,
        repository,
        this.deps.preparation.signal,
      );
      result = {
        repository_id: order.id,
        receipt_id,
        status: "attached",
        commit,
      };
      // What this fetch took is what a later order in this attempt takes
      // too, one startup could not restore included.
      const listed = claim.workspace.additional_repositories ?? [];
      const known = listed.find((entry) => entry.id === order.id);
      if (known === undefined) {
        claim.workspace.additional_repositories = [
          ...listed,
          { ...repository, commit },
        ];
      } else {
        known.commit = commit;
      }
      await this.writeEngineRoutes(claim);
      this.deps.options.prepared?.attached(order.id);
      // Before the report, which is what the agent's call waits on.
      if (followsRepositories(claim)) {
        await this.deps.options.guides?.take(
          {
            id: order.id,
            url: repository.url,
            own: false,
            registered: registeredIn(claim, order.id),
          },
          { commit },
          this.deps.preparation.signal,
        );
      }
    } catch (error) {
      if (this.deps.preparation.signal.aborted) return;
      result = {
        repository_id: order.id,
        receipt_id,
        status: "failed",
        failure:
          error instanceof AttachLimitError ? error.failure : "fetch_failed",
      };
      this.deps.logger.warn("worker.workspace.attach_failed", {
        repository_id: order.id,
        failure: result.failure,
        reason: describe(error),
      });
    }
    this.deps.logger.info("worker.workspace.repository_attached", {
      repository_id: order.id,
      status: result.status,
    });
    this.deps.pending?.reportAttached(result);
  }

  /**
   * Prepares the workspace and resolves the restore plan, or gives up at the
   * first stop — the startup budget's included. Both are raced with it: a
   * preparation that ignores its abort, or a restore that never answers,
   * would otherwise hold a session the heartbeat keeps leased. Undefined
   * once stopped; whatever either answers after that is not used.
   */
  async startUp(
    claim: BootstrapClaimResponse,
  ): Promise<RuntimeResumePlan | undefined> {
    const began = performance.now();
    const plan = await this.prepareWorkspace(claim);
    if (plan !== undefined) await this.takeGuides(claim, plan);
    if (plan !== undefined) {
      // Without it they stay in HOME, where a large install may not fit.
      await this.deps.options.packageDirectories?.().catch((error: unknown) =>
        this.deps.logger.warn("worker.package_directories.not_placed", {
          reason: describe(error),
        }),
      );
      this.startPrepared(claim);
    }
    const at = performance.now();
    this.workspaceDone = { at, ms: at - began };
    return plan;
  }

  /** A disk taken up as it was left holds what the session installed. */
  private startPrepared({ workspace }: BootstrapClaimResponse): void {
    if (this.startKind === "reuse" || this.leftoverDisk) return;
    const { prepared } = this.deps.options;
    const own = workspace.repository?.id;
    if (own) prepared?.start(own);
    for (const id of this.fetched.keys()) prepared?.attached(id);
  }

  /** What the repositories in place now say, before the engine is told. */
  private async takeGuides(
    claim: BootstrapClaimResponse,
    plan: RuntimeResumePlan,
  ): Promise<void> {
    const { guides, workspace } = this.deps.options;
    if (guides === undefined || !followsRepositories(claim)) return;
    const { repository, additional_repositories: others = [] } =
      claim.workspace;
    const commit = workspace.instructionsCommit();
    const own = plan.instructionsPin ?? (commit === null ? null : { commit });
    const { signal } = this.deps.preparation;
    await this.deps.untilStopped(
      Promise.all([
        ...(repository === null || own === null
          ? []
          : [
              guides.take(
                {
                  id: repository.id ?? "own",
                  url: repository.url,
                  own: true,
                  registered: registeredIn(claim, repository.id),
                },
                own,
                signal,
              ),
            ]),
        ...others.flatMap(({ id, url, commit: pinned }) => {
          const at = this.fetched.has(id) && (pinned ?? this.fetched.get(id));
          const registered = registeredIn(claim, id);
          return at
            ? [
                guides.take(
                  { id, url, own: false, registered },
                  { commit: at },
                  signal,
                ),
              ]
            : [];
        }),
      ]).catch((error: unknown) => {
        if (!signal.aborted) throw error;
      }),
    );
  }

  /**
   * The way out's counterpart of `startUp`'s package directories. Neither a
   * failure nor a volume that never answers keeps the session from its release.
   */
  async releasePackageDirectories(): Promise<void> {
    const warn = (reason: string) =>
      this.deps.logger.warn("worker.package_directories.not_released", {
        reason,
      });
    const releasing = this.deps.options
      .releasePackageDirectories?.()
      .catch((error: unknown) => warn(describe(error)));
    const within = this.deps.withinGrace(PACKAGE_RELEASE_MS);
    if (!(await settledWithin(Promise.resolve(releasing), within))) {
      warn(`Not done within ${Math.round(within)} ms`);
    }
  }

  private async prepareWorkspace(
    claim: BootstrapClaimResponse,
  ): Promise<RuntimeResumePlan | undefined> {
    const repository = claim.workspace.repository;
    // A restarted session whose volume is gone: nothing is cloned, and the
    // checkpoint's workspace is brought back in the preparer's place.
    const workspaceRestore =
      (await this.deps.checkpoints.workspaceRestore?.(claim)) ?? null;
    const signal = this.deps.preparation.signal;
    const cleared = await this.deps.untilStopped(
      (async () => this.deps.checkpoints.clearStale?.(claim, signal))().then(
        (did) => did === true,
        (error: unknown) => {
          if (signal.aborted) return undefined;
          throw error;
        },
      ),
    );
    if (cleared === undefined || this.deps.stopping !== undefined) return;
    this.startedOver = cleared;
    const prepared = await this.deps.untilStopped(
      this.deps.options.workspace
        .prepare({
          descriptor: claim.workspace,
          restore: claim.restore ?? workspaceRestore,
          signal: this.deps.preparation.signal,
        })
        .catch((error: unknown) => {
          // A stop aborts the preparation; that is the stop's outcome, not a
          // failure of its own.
          if (this.deps.preparation.signal.aborted) return undefined;
          throw error;
        }),
    );
    if (prepared === undefined || this.deps.stopping !== undefined) return;
    // A refusal throws above, so every action here is a start kind.
    if (prepared !== "refuse") this.startKind = prepared;
    // Taken up as an earlier attempt left it. A restore replaces the disk
    // whole, and `prepare` answers neither of these when one is due.
    this.leftoverDisk = prepared === "reuse" || prepared === "keep";
    this.deps.logger.info("worker.workspace.prepared", {
      action: prepared,
      repository_id: repository?.id ?? null,
      branch: repository?.branch ?? null,
    });
    let plan = await this.restorePlan(claim);
    const reused = plan?.mode === "resume" && plan.reusedVolume === true;
    // One start, one kind: a volume taken as it is was not restored.
    if (reused) this.startKind = "reuse";
    const extra = claim.workspace.additional_repositories ?? [];
    const attach = this.deps.options.workspace.attachRepositories;
    if (plan === undefined || extra.length === 0 || attach === undefined) {
      return plan;
    }
    // After the restore, which rebuilds the checkout with origin alone.
    const attachAll = () =>
      this.deps.untilStopped(
        attach.call(this.deps.options.workspace, {
          descriptor: claim.workspace,
          placed: plan?.placedRepositories,
          signal: this.deps.preparation.signal,
        }),
      );
    let attached = await attachAll();
    if (attached === undefined || this.deps.stopping !== undefined) return;
    // A volume taken as it is still holds what was fetched into it before,
    // so one that cannot fetch it again now is restored over after all.
    if (reused && attached.failed.length > 0) {
      reportReuseDeclined(this.deps.logger, "attach_failed");
      const { workspace_reuse: _, ...unsealed } = claim;
      plan = await this.restorePlan(unsealed);
      if (plan === undefined) return;
      this.startKind = "restore";
      attached = await attachAll();
      if (attached === undefined || this.deps.stopping !== undefined) return;
    }
    this.deps.logger.info("worker.workspace.repositories_attached", {
      attached: attached.attached,
      failed: attached.failed,
    });
    this.fetched = attached.commits;
    const pinned = await this.deps.untilStopped(
      this.pinRepositories(claim, attached, plan.placedRepositories),
    );
    if (pinned === undefined || this.deps.stopping !== undefined) return;
    return plan;
  }

  private async restorePlan(
    claim: BootstrapClaimResponse,
  ): Promise<RuntimeResumePlan | undefined> {
    const restoring = this.deps.checkpoints
      .restorePlan(claim, this.deps.preparation.signal)
      .catch((error: unknown) => {
        if (this.deps.preparation.signal.aborted) return undefined;
        throw error;
      });
    this.restoring = restoring.then(
      () => {},
      () => {},
    );
    return this.deps.untilStopped(restoring);
  }

  /**
   * Records, before the engine sees them, the commits the claim's unpinned
   * repositories were fetched at, so every later claim of the session takes
   * the same ones. A session that pinned another commit first (a second
   * attempt racing this one) has that one fetched instead. A control-host
   * without the route keeps nothing and the run goes on unpinned; any other
   * failure fails the claim rather than let the engine read a commit the
   * session has not recorded. A pinned one the fetch could not take, for
   * whatever reason, is reported too: the session stops handing it out, it
   * leaves this attempt's list and routes, and no order of this attempt takes
   * that commit again.
   *
   * One the restore placed is reported as fetched too: the session may have
   * marked it as lost before, which the claim does not say.
   */
  private async pinRepositories(
    claim: BootstrapClaimResponse,
    { commits, failed }: Pick<AttachedRepositories, "commits" | "failed">,
    placed: readonly string[] = [],
  ): Promise<true> {
    const report = this.deps.options.gateway.repositoryPins;
    const listed = claim.workspace.additional_repositories ?? [];
    const unpinned = listed.flatMap((repository) => {
      const commit = commits.get(repository.id);
      return commit !== undefined &&
        (repository.commit === undefined || placed.includes(repository.id))
        ? [{ repository_id: repository.id, commit }]
        : [];
    });
    const lost = listed.flatMap((repository) =>
      repository.commit !== undefined && failed.includes(repository.id)
        ? [{ repository_id: repository.id, commit: repository.commit }]
        : [],
    );
    // The commit alone: the fetch's own error can quote the remote.
    for (const loss of lost) {
      this.restoreFailures.set(loss.repository_id, loss.commit);
      this.deps.logger.warn("worker.workspace.restore_failed", loss);
    }
    if (lost.length > 0) {
      // Not attached any more: no route either, or the engine's own git
      // would fetch the branch's tip without an attach.
      claim.workspace.additional_repositories = listed.filter(
        (repository) => !this.restoreFailures.has(repository.id),
      );
      await this.writeEngineRoutes(claim);
    }
    if (report === undefined || unpinned.length + lost.length === 0) {
      return true;
    }
    const kept = new Map<string, string>();
    const reported = Math.max(unpinned.length, lost.length);
    for (let at = 0; at < reported; at += REPOSITORY_PINS_MAX) {
      const restoreFailed = lost.slice(at, at + REPOSITORY_PINS_MAX);
      try {
        const answer = await report.call(this.deps.options.gateway, {
          ...this.deps.scope,
          pins: unpinned.slice(at, at + REPOSITORY_PINS_MAX),
          ...(restoreFailed.length === 0
            ? {}
            : { restore_failed: restoreFailed }),
        });
        for (const pin of answer.pins) kept.set(pin.repository_id, pin.commit);
      } catch (error) {
        // Only the first batch can say the route is missing; later, a 404
        // would leave the pins already kept unfetched.
        if (
          at === 0 &&
          error instanceof WorkerGatewayRequestError &&
          error.status === 404
        ) {
          this.deps.logger.warn("worker.workspace.pins_unsupported", {
            repositories: unpinned.length,
          });
          return true;
        }
        throw error;
      }
    }
    const attach = this.deps.options.workspace.attachRepository;
    for (const repository of listed) {
      const commit = kept.get(repository.id);
      // The restore left one it placed where the session's work builds on it.
      if (commit === undefined || placed.includes(repository.id)) continue;
      repository.commit = commit;
      if (commit === commits.get(repository.id) || attach === undefined) {
        continue;
      }
      // Another attempt pinned first; its commit is the session's.
      await attach.call(
        this.deps.options.workspace,
        repository,
        this.deps.preparation.signal,
      );
    }
    this.deps.logger.info("worker.workspace.repositories_pinned", {
      pinned: [...kept.keys()],
    });
    return true;
  }

  /**
   * Refuses, before any input, a claim whose settings need a feature the
   * started engine does not offer — the control plane checked the release
   * against its own copy of the descriptor, which this image may not match.
   * Then tells the gateway this attempt restored what its claim named and can
   * take input: a session resumed out of `paused` admits none until then
   * . The engine is waited on first — its transcript loaded
   * the engine initialized — so a restore that fails there fails the resume
   * instead of reaching the first turn. The revision reported is the one the
   * restore loaded (the claim's, for a plan resuming this container's disk);
   * a plan that fell back to a fresh engine reports none, which the gateway
   * refuses for a resuming session. A
   * claim with nothing to restore has nothing to prove and sends no report,
   * so a worker ahead of its API still serves new sessions. Inside the
   * startup budget. False once stopped.
   */
  async reportReady(
    run: AgentRun,
    plan: RuntimeResumePlan,
    claim: BootstrapClaimResponse,
  ): Promise<boolean> {
    const negotiated = await this.deps.untilStopped(run.ready());
    if (negotiated === undefined || this.deps.stopping !== undefined)
      return false;
    const unmet = unmetFeatures(
      negotiated.effective,
      negotiated.effectiveExtraFeatures,
      runtimeRequirementsOf(claim.runtime_config),
    );
    if (unmet.length > 0) {
      throw new Error(unsupportedFeaturesReason(claim.runtime, unmet));
    }
    this.reportStartup();
    this.unrestoredLine = absentServersInputLine(claim.runtime_config);
    if (this.startedOver) {
      this.unrestoredLine = [
        this.unrestoredLine,
        claim.workspace_damaged
          ? STARTED_OVER_DAMAGED_INPUT_LINE
          : STARTED_OVER_INPUT_LINE,
      ]
        .filter((line) => line !== undefined)
        .join("\n\n");
    }
    // Set for a workspace brought back alone too, which has no `restore`.
    const replaced = plan.replacedBase;
    const restored =
      plan.mode === "resume"
        ? (plan.restoredRevision ?? claim.restore?.revision ?? null)
        : null;
    // A resume is always of a revision: its claim named the one to restore.
    const resumed = plan.mode === "resume" ? plan : undefined;
    const unrestored = resumed?.unrestored;
    const stash = resumed?.stashLeftOut;
    this.unrestoredLine = firstInputLine(
      this.unrestoredLine,
      stash,
      plan.contentsOnDemand ?? claim.workspace.repository?.contents_on_demand,
    );
    this.restoreNotices = restoreNotices({
      replaced,
      unrestored,
      submodules: resumed?.emptySubmodules,
      lost: plan.lostSubmodules,
    });
    if (claim.restore === null && replaced === undefined) return true;
    let base = replaced && {
      revision: replaced.revision,
      conflicts: replaced.conflicts,
      kept: replaced.kept.length,
      staged: replaced.staged.length,
      commits: replaced.commits.length,
      branches: replaced.branches.length,
      stashes: replaced.stashes.length,
      ...(replaced.lost === undefined ? {} : { lost: replaced.lost }),
    };
    const ready = (paths: typeof unrestored, left: typeof stash) =>
      this.deps.options.gateway.ready({
        ...this.deps.scope,
        restored_revision: restored,
        ...(base === undefined ? {} : { replaced_base: base }),
        ...(paths === undefined ? {} : { unrestored_paths: paths }),
        ...(left === undefined
          ? {}
          : {
              stash_left_out: {
                ignored: left.ignored,
                over_limit: left.overLimit,
                skipped: left.skipped,
              },
            }),
      });
    // A gateway older than a field refuses it: the thread goes untold of
    // that part, and the engine is still told with the first input. The
    // stash is dropped first, so a gateway that knows the paths still hears
    // them.
    const tell = (
      paths: typeof unrestored,
      left: typeof stash,
    ): Promise<{ activated: boolean }> =>
      ready(paths, left).catch((error: unknown) => {
        if (
          (paths === undefined && left === undefined && base === undefined) ||
          !(error instanceof WorkerGatewayRequestError) ||
          error.code !== "BAD_REQUEST"
        ) {
          throw error;
        }
        // The newest field goes first.
        if (base !== undefined) {
          const { lost, ...known } = base;
          base = lost === undefined ? undefined : known;
          return tell(paths, left);
        }
        return left !== undefined && paths !== undefined
          ? tell(paths, undefined)
          : ready(undefined, undefined);
      });
    const answer = await this.deps.untilStopped(
      this.deps.withRetry(() => tell(unrestored, stash)),
    );
    if (answer === undefined || this.deps.stopping !== undefined) return false;
    if (answer.activated) {
      this.deps.logger.info("worker.resume.ready", {
        restore_revision: restored,
      });
    }
    return true;
  }

  /**
   * Once, as the engine first answered: how the workspace was found and how
   * long each phase took. Sent without waiting and never retried; a gateway
   * that does not take it (an older one answers 404) only loses the figure.
   */
  private reportStartup(): void {
    const kind = this.startKind;
    const done = this.workspaceDone;
    const gateway = this.deps.options.gateway;
    if (kind === undefined || done === undefined || !gateway.startup) return;
    gateway
      .startup({
        ...this.deps.scope,
        start_kind: kind,
        workspace_ms: Math.round(done.ms),
        engine_ms: Math.round(performance.now() - done.at),
      })
      .catch((error: unknown) => {
        this.deps.logger.warn("worker.startup.not_reported", {
          reason: describe(error),
        });
      });
  }
}
