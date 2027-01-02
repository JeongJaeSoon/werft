import { existsSync } from "node:fs";
import {
  type BootstrapClaimResponse,
  IMAGE_PACKAGES_FILE,
  isGoogleDriveMcp,
  isGoogleMcp,
  mcpPartsOf,
  OPTIONAL_MCP_PARTS,
  type RuntimeConfig,
  repositoryInstructionsOn,
  TOLD_ERRORS_READ_MAX,
} from "@werft-ai/contracts";
import {
  type CheckpointObjectStore,
  type CommandEnded,
  RuntimeRegistry as InstalledRuntimes,
  type InstructionPart,
  type PlatformMcpServer,
  parseImageRuntime,
  type RuntimeBindings,
  type RuntimeFingerprint,
  type RuntimeModule,
  type RuntimeProfileInput,
  type RuntimeStart,
  type ToolPrecheck,
  type ToolRan,
} from "@werft-ai/runtime-core";
import { installedRuntimes } from "@werft-ai/runtime-registry";
import { diskFree } from "@werft-ai/system";
import type { LogForwarder } from "@werft-ai/system/log-forward";
import { REPAIR_TOOL_PATH } from "./attribution-repair.ts";
import { fetchBranchInstructions } from "./branch-instructions.ts";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import { claimRestorable } from "./checkpoint-restore.ts";
import { commandErrors } from "./command-errors.ts";
import type { WorkerConfig, WorkerTimeouts } from "./config.ts";
import { createConsoleLogger, type WorkerLogger } from "./console-logger.ts";
import { CredentialRelay } from "./credential-relay.ts";
import {
  askComparison,
  createEgressBind,
  egressProxyOf,
  rememberingBound,
} from "./egress-bind.ts";
import { writeEgressTrust } from "./egress-trust.ts";
import { EngineProcesses } from "./engine-processes.ts";
import {
  extensionBundlePath,
  publishExtensionBundles,
} from "./extension-bundles.ts";
import { HttpWorkerGatewayClient } from "./gateway-client.ts";
import { onGitShortage } from "./git-shortage.ts";
import {
  gitEnvironmentFor,
  IMAGE_GIT_HOOKS,
  writeGitTrailers,
} from "./git-trailers.ts";
import { handInImagePackages, readImagePackages } from "./image-packages.ts";
import { placeInstructionFiles } from "./instruction-files.ts";
import { launchBearer } from "./launch-proof.ts";
import { sessionMemoryFolder } from "./memory-folder.ts";
import { messageOf } from "./message-of.ts";
import {
  createWorkerObjectStore,
  isObjectStoreUnanswered,
  ObjectStoreToken,
  resentUntilLeaseEnds,
  TRANSCRIPT_ANSWER_WITHIN_MS,
} from "./object-store.ts";
import {
  installedUv,
  packageManagerVariables,
  placePackageDirectories,
  releasePackageDirectories,
  temporaryDirectory,
  uvConfiguration,
  writePackageManagerConfig,
} from "./package-managers.ts";
import { preparedEnvironments } from "./prepared-environment.ts";
import {
  makeRepositoryGuidesDirectory,
  repositoryGuides,
  repositoryGuidesDirectory,
} from "./repository-guides.ts";
import { writeRepositoryRoutes } from "./repository-routes.ts";
import { scrubbingLogger } from "./secret-scrubber.ts";
import {
  lookAtPicked,
  pathRefusal,
  type ReadOutputs,
  sentFileCheck,
} from "./sent-files.ts";
import { SessionCheckpoints } from "./session-checkpoints.ts";
import { EngineTelemetryRelay } from "./telemetry/engine-relay.ts";
import {
  createIngestTelemetry,
  type TelemetryFactory,
} from "./telemetry/session.ts";
import { imageInstaller } from "./tools/mise-installer.ts";
import {
  imageVersions,
  sessionTools,
  toolCommandsFile,
} from "./tools/session-tools.ts";
import {
  makeTurnFilesDirectory,
  sessionTurnFiles,
  turnFilesDirectory,
} from "./turn-files.ts";
import {
  OUTSIDE_TURN_CHECKPOINT,
  type RuntimeLaunch,
  type RuntimeLauncher,
  type RuntimeRegistry,
  type WorkerGatewaySession,
  WorkerHost,
} from "./worker-host.ts";
import { GitWorkspace, type WorkspacePreparer } from "./workspace.ts";
import type { WorkspaceObserver } from "./workspace-observer.ts";
import { indexOutputs } from "./workspace-outputs.ts";
import type { WorkspaceQuotaLimits } from "./workspace-quota.ts";

export type WorkerComposition = {
  checkpoints?: WorkerCheckpointPort;
  engines?: EngineProcesses;
  gateway?: WorkerGatewaySession;
  logger?: WorkerLogger;
  /** Takes what `logger` writes; the session's telemetry opens and ends it. */
  logLines?: LogForwarder;
  objectStore?: CheckpointObjectStore;
  runtimes?: RuntimeRegistry;
  telemetry?: TelemetryFactory;
  workspace?: WorkspacePreparer;
  workspaceQuota?: {
    observer: WorkspaceObserver;
    limits: WorkspaceQuotaLimits;
    enforce?: "fail";
  };
};

/**
 * The worker's composition root. It builds the gateway transport, the
 * session-scoped object store and the one runtime this image ships; it never
 * opens a database pool or talks to an execution backend, which is what
 * `tests/architecture` holds it to.
 */
export function createWorkerHost(
  config: WorkerConfig,
  overrides: WorkerComposition = {},
): WorkerHost {
  const engines =
    overrides.engines ?? new EngineProcesses("/proc", config.runtime.cwd);
  const logger = overrides.logger ?? createConsoleLogger();
  const imageHooks = existsSync(IMAGE_GIT_HOOKS) ? IMAGE_GIT_HOOKS : undefined;
  const warn = (message: string, fields: Record<string, unknown>) =>
    logger.warn(message, fields);
  onGitShortage((fields) => warn("worker.git.short_of_resources", fields));
  // Only the image's own transport hands a list in.
  const imageList =
    overrides.gateway === undefined
      ? readImagePackages(IMAGE_PACKAGES_FILE, warn)
      : undefined;
  const egressBind = rememberingBound(
    createEgressBind({ proxy: egressProxyOf(process.env) }),
  );
  const gateway =
    overrides.gateway ??
    new HttpWorkerGatewayClient({
      baseUrl: config.gatewayUrl,
      credential: launchBearer(config),
      requestTimeoutMs: config.timeouts.requestTimeoutMs,
      egressBind: egressBind.bind,
      warn,
      ...(imageList === undefined
        ? {}
        : { imagePackagesDigest: imageList.digest }),
    });
  const runtime = imageRuntime();
  const instructionFiles = runtime.descriptor.instructionFiles;
  const uv = installedUv(process.env.PATH)
    .catch(() => null)
    .then((version) => uvConfiguration(config.runtime.home, version));
  const credentialRelay = new CredentialRelay(
    config.egressCredentialUrl,
    warn,
    async (file) =>
      (await uv)
        .downloaded(file)
        .catch((error: unknown) =>
          warn("worker.package_managers.not_written", { error }),
        ),
  );
  const checkout = new GitWorkspace(
    config.runtime.cwd,
    instructionFiles,
    credentialRelay.originFor,
    config.attachLimits,
    egressBind.bound,
  );
  const workspace = overrides.workspace ?? checkout;
  const objectToken = new ObjectStoreToken(config.objectStore.scope);
  // Built before the host that learns the claim's secrets, so it asks the
  // host for them at each line.
  let host: WorkerHost | undefined;
  const checkpointLogger = scrubbingLogger(logger, () => host?.secrets);
  const objects =
    overrides.objectStore ??
    createWorkerObjectStore(
      config.objectStore,
      () => objectToken.current(),
      () => host?.ownershipUnconfirmed,
      (message, fields) => checkpointLogger.warn(message, fields),
      () => objectToken.prefix(),
    );
  const outputs: ReadOutputs = (input) =>
    indexOutputs({ ...input, workspaceRoot: config.runtime.cwd });
  const eventCodecFor = (kind: string) =>
    kind === runtime.descriptor.kind ? runtime.eventCodec : undefined;
  const turnFiles = sessionTurnFiles({
    home: config.runtime.home,
    workspace: config.runtime.cwd,
    gateway,
    objects,
    warn: (message, fields) => logger.warn(message, fields),
  });
  let packagesOrigin: string | undefined;
  const prepared = preparedEnvironments({
    root: config.runtime.cwd,
    home: config.runtime.home,
    workspaceBytes:
      config.attachLimits?.workspaceBytes ?? Number.POSITIVE_INFINITY,
    ask: async (repository_id, compares) =>
      (host &&
        (await gateway.preparedEnvironment?.({
          ...host.scope,
          repository_id,
          arch: process.arch,
          ...(compares && egressBind.bound() !== undefined ? { compares } : {}),
        }))) ?? { environment: null },
    compare: async (id, timeoutMs) => {
      const token = egressBind.bound();
      const proxy = egressProxyOf(process.env);
      return token !== undefined && askComparison(proxy, token, id, timeoutMs);
    },
    objects: (scope) =>
      createWorkerObjectStore(
        config.objectStore,
        () => objectToken.current(),
        () => host?.ownershipUnconfirmed,
        (message, fields) => checkpointLogger.warn(message, fields),
        scope,
      ),
    log: (level, message, fields) => checkpointLogger[level](message, fields),
  });
  const tools = sessionTools({
    root: config.runtime.cwd,
    commandsFile: toolCommandsFile(config.runtime.home),
    installer: () =>
      imageInstaller(config.runtime.home, config.runtime.cwd, packagesOrigin),
    imageVersion: imageVersions(process.env.PATH ?? "", [
      config.runtime.home,
      config.runtime.cwd,
    ]),
    uvRuns: async (version) => (await uv).runs(version),
    warn,
  });
  host = new WorkerHost({
    checkpoints:
      overrides.checkpoints ??
      new SessionCheckpoints({
        ...checkpointFingerprints(config),
        gateway,
        instructionsCommit: () => workspace.instructionsCommit(),
        clonedCommit: () => workspace.clonedCommit?.() ?? null,
        // A workspace swapped in by a test has no branch to read.
        ...(overrides.workspace === undefined
          ? {
              refreshInstructions: (input) =>
                fetchBranchInstructions({
                  ...input,
                  instructionFiles,
                  repositoryTransport: credentialRelay.originFor,
                  egressTraceId: egressBind.bound(),
                }),
              remoteBase: {
                repositoryTransport: credentialRelay.originFor,
                egressTraceId: () => egressBind.bound(),
                clone: (descriptor, signal) =>
                  checkout.replace({ descriptor, signal }),
                attach: (repository, signal) =>
                  checkout.attachRepository(repository, signal),
              },
            }
          : {}),
        logger: checkpointLogger,
        mayName: (path) => host?.secrets.forReader(path) === path,
        objectPrefix: () => objectToken.prefix(),
        objects,
        transcriptWrites: {
          answerWithinMs: TRANSCRIPT_ANSWER_WITHIN_MS,
          // Held for as long as a failed publish holds the next input.
          resend: (write) =>
            resentUntilLeaseEnds(
              write,
              () => host?.leaseLeftMs ?? 0,
              OUTSIDE_TURN_CHECKPOINT.retryHoldMs,
              {
                onHeld: (error) =>
                  checkpointLogger.warn("worker.transcript.held", {
                    reason: messageOf(error),
                  }),
                onResent: (outages) =>
                  checkpointLogger.info("worker.transcript.resent", {
                    outages,
                  }),
              },
            ),
          lost: (error) =>
            host?.transcriptLost(
              messageOf(error),
              isObjectStoreUnanswered(error),
            ),
        },
        workspaceRoot: config.runtime.cwd,
        home: config.runtime.home,
        // Only the worker image installs the tool.
        ...(existsSync(REPAIR_TOOL_PATH)
          ? { repairTool: REPAIR_TOOL_PATH }
          : {}),
        engineStateDir: config.runtime.claudeConfigDir,
        instructionFiles,
        runtime,
      }),
    engines,
    sealRoot: config.runtime.cwd,
    execution: {
      ...(config.pod === undefined
        ? { bootstrapNonce: config.bootstrapNonce }
        : { pod: config.pod }),
      generation: config.executionGeneration,
      id: config.executionId,
    },
    gateway,
    gitTrailers: (claim) => writeGitTrailers(config.runtime.home, claim),
    homeRoom: () => diskFree(config.runtime.home),
    gitEnvironment: (claim) => gitEnvironmentFor(claim, imageHooks),
    egressTrust: (claim) => writeEgressTrust(config.runtime.home, claim, warn),
    extensionBundles: (claim, signal) =>
      publishExtensionBundles({
        home: config.runtime.home,
        attemptId: claim.attempt_id,
        bundles: claim.runtime_config.extensions ?? [],
        gateway,
        signal,
      }),
    memory: sessionMemoryFolder(config.runtime.home, gateway),
    guides: repositoryGuides({
      home: config.runtime.home,
      root: config.runtime.cwd,
      instructionFiles,
    }),
    prepared,
    tools,
    turnFiles,
    sentFiles: sentFileCheck({ gateway, objects, outputs, warn }),
    placeInstructions: (claim, signal) =>
      placeInstructionFiles({
        root: config.runtime.cwd,
        text: instructionParts(claim.workspace)
          .map((part) => part.text)
          .join("\n\n"),
        signal,
        files: instructionFiles,
      }),
    packageManagers: async (token, privateModules, githubNpm) => {
      const origin = credentialRelay.packagesOriginFor(token);
      packagesOrigin = origin;
      await writePackageManagerConfig(
        config.runtime.home,
        origin,
        privateModules,
        githubNpm,
      );
      await (await uv).write(origin);
      return packageManagerVariables(config.runtime.home, origin);
    },
    packageDirectories: () =>
      placePackageDirectories(config.runtime.home, config.runtime.cwd),
    releasePackageDirectories: () =>
      releasePackageDirectories(config.runtime.cwd),
    repositoryRoutes: async (workspace, token) =>
      writeRepositoryRoutes(
        config.runtime.home,
        token === undefined ? null : credentialRelay.originFor(token),
        workspace,
      ),
    closeCredentialRelay: credentialRelay.stop,
    engineTelemetry: new EngineTelemetryRelay({ warn }),
    imageRuntime: parseImageRuntime(runtime.imageFingerprint()),
    ...(imageList !== undefined && gateway instanceof HttpWorkerGatewayClient
      ? {
          imagePackages: (claim: BootstrapClaimResponse) =>
            handInImagePackages(
              (request) => gateway.imagePackages(request),
              imageList,
              claim,
              warn,
            ),
        }
      : {}),
    logger,
    objectStoreAccess: objectToken,
    runtimes:
      overrides.runtimes ??
      workerRuntimeRegistry(
        config,
        engines,
        async (tool, input) => {
          const refusal =
            pathRefusal(tool, input, host?.secrets) ??
            (await turnFiles.beforeTool(tool, input));
          if (refusal === null && tool === "Bash") {
            await Promise.all([
              tools.beforeCommand(),
              prepared.beforeCommand(),
            ]);
          }
          return refusal;
        },
        (command) =>
          commandErrors(
            async (since_ms) =>
              host &&
              gateway.toldErrors?.({
                ...host.scope,
                since_ms,
                max: TOLD_ERRORS_READ_MAX,
              }),
            command,
          ),
        (tool, input) =>
          lookAtPicked(tool, input, { outputs, scrubber: host?.secrets }),
      ),
    eventCodecFor,
    telemetry:
      overrides.telemetry ??
      createIngestTelemetry({
        requestTimeoutMs: config.timeouts.requestTimeoutMs,
        eventCodecFor,
        logLines: overrides.logLines,
      }),
    timeouts: config.timeouts,
    workspace,
    ...(overrides.workspaceQuota === undefined
      ? {}
      : { workspaceQuota: overrides.workspaceQuota }),
  });
  return host;
}

/**
 * The one runtime this image installs. Checkpoints, the workspace's
 * instruction file and the image fingerprint all speak for a single engine,
 * so an image built with none or several is refused at start.
 */
export function imageRuntime(): RuntimeModule {
  const [runtime, ...others] = installedRuntimes;
  if (runtime === undefined || others.length > 0) {
    throw new Error(
      `This image must install exactly one runtime, not ${installedRuntimes.length}`,
    );
  }
  return runtime;
}

/**
 * This image runs exactly one engine. A session created for another engine —
 * or for another build of this one — is refused rather than run on whatever
 * happens to be installed, because the transcript a checkpoint resumes is only
 * replayable on the build that wrote it.
 */
export function workerRuntimeRegistry(
  config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime"> & {
    timeouts?: Pick<WorkerTimeouts, "toolUseFrameWaitMs">;
  },
  engines: EngineProcesses,
  precheckFiles?: ToolPrecheck,
  commandEnded?: CommandEnded,
  toolRan?: ToolRan,
): RuntimeRegistry {
  const installed = new InstalledRuntimes([imageRuntime()]);
  return {
    launcherFor(session, claim): RuntimeLauncher {
      const module = installed.require(session.kind);
      module.assertCompatible(session, claimRestorable(claim ?? {}));
      const runtime = module.createRuntime({
        processObserver: engines,
        stateDir: config.runtime.claudeConfigDir,
        providerMaxRetries: config.runtime.providerMaxRetries,
        ...(precheckFiles && { precheckTool: precheckFiles }),
        ...(commandEnded && { commandEnded }),
        ...(toolRan && { toolRan }),
        ...(config.timeouts?.toolUseFrameWaitMs === undefined
          ? {}
          : { toolCallWaitMs: config.timeouts.toolUseFrameWaitMs }),
      });
      return {
        start: (launch) => {
          const start = runtimeStart(config, module, launch);
          makeTurnFilesDirectory(config.runtime.home);
          makeRepositoryGuidesDirectory(config.runtime.home);
          return runtime.start(start);
        },
      };
    },
  };
}

export function runtimeStart(
  config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime">,
  module: Pick<RuntimeModule, "descriptor">,
  launch: RuntimeLaunch,
): RuntimeStart {
  const profile = runtimeProfile(
    config,
    module,
    launch,
    launch.committedInstructions,
  );
  const { correlationId, maxBudgetUsd } = launch;
  const mode =
    launch.mode === "new"
      ? { mode: "new" as const }
      : {
          mode: "resume" as const,
          resume: launch.resume,
          ...(launch.localTranscriptResume === true
            ? { localTranscriptResume: true as const }
            : {}),
          ...(launch.instructionsChanged === true
            ? { instructionsChanged: true as const }
            : {}),
        };
  return {
    config: {
      ...profile.config,
      ...mode,
      correlationId,
      ...(launch.runtimeConfig.disallowed_tools === undefined
        ? {}
        : { disallowedTools: launch.runtimeConfig.disallowed_tools }),
      ...(launch.runtimeConfig.builtin_tools === undefined
        ? {}
        : { builtinTools: launch.runtimeConfig.builtin_tools }),
      ...(launch.runtimeConfig.response_language === undefined
        ? {}
        : { responseLanguage: launch.runtimeConfig.response_language }),
      ...(launch.runtimeConfig.follow_user_language === true
        ? { followUserLanguage: true }
        : {}),
      ...(launch.runtimeConfig.agents_md === undefined
        ? {}
        : { agentInstructions: launch.runtimeConfig.agents_md }),
      ...(launch.runtimeConfig.skip_web_fetch_preflight === true
        ? { skipWebFetchPreflight: true as const }
        : {}),
      ...(launch.runtimeConfig.classifier_approval === true
        ? { classifierApproval: true as const }
        : {}),
      ...(maxBudgetUsd === undefined ? {} : { maxBudgetUsd }),
      // Not in runtimeProfile: an agent's memory is turned on and off
      // between two starts of one session.
      ...(launch.memoryDirectory === undefined
        ? {}
        : { memoryDirectory: launch.memoryDirectory }),
      readableDirectories: [
        turnFilesDirectory(config.runtime.home),
        repositoryGuidesDirectory(config.runtime.home),
      ],
      tmpDir: temporaryDirectory(config.runtime.home),
      ...(launch.gitEnvironment === undefined
        ? {}
        : { gitEnvironment: launch.gitEnvironment }),
      ...(launch.sessionEnvironment === undefined
        ? {}
        : { sessionEnvironment: launch.sessionEnvironment }),
      ...(launch.shellEnvironment === undefined
        ? {}
        : { shellEnvironment: launch.shellEnvironment }),
      commandsFile: toolCommandsFile(config.runtime.home),
      ...(launch.egressTrust === undefined
        ? {}
        : { egressTrust: launch.egressTrust }),
      ...(launch.telemetry === undefined
        ? {}
        : { telemetry: launch.telemetry }),
      ...(launch.egressTraceId === undefined
        ? {}
        : { egressTraceId: launch.egressTraceId }),
    },
    bindings: {
      ...profile.bindings,
      ...(launch.sessionStore === undefined
        ? {}
        : { transcript: launch.sessionStore }),
    },
    bundle: profile.bundle,
    ...(launch.toolDecisions === undefined
      ? {}
      : { toolDecisions: launch.toolDecisions }),
    ...(launch.repositoryEnvironments === undefined
      ? {}
      : { repositoryEnvironments: launch.repositoryEnvironments }),
    ...(launch.repositoryGuides === undefined
      ? {}
      : { repositoryGuides: launch.repositoryGuides }),
    ...(launch.takeNotes === undefined ? {} : { takeNotes: launch.takeNotes }),
    ...(launch.allowRules === undefined
      ? {}
      : { allowRules: launch.allowRules }),
    ...(launch.allowRulesLeftOut === undefined
      ? {}
      : { allowRulesLeftOut: launch.allowRulesLeftOut }),
    ...(launch.privateRepositories === undefined
      ? {}
      : { privateRepositories: launch.privateRepositories }),
    ...(launch.privateRepositoriesLeftOut === undefined
      ? {}
      : { privateRepositoriesLeftOut: launch.privateRepositoriesLeftOut }),
  };
}

/**
 * What the engine of a session without a repository is told: the one fact it
 * cannot see, which directory the platform collects outputs from. It is part
 * of the fingerprint of the checkpoints made after it, so rewording it stops
 * those sessions' checkpoints from resuming.
 */
export const OUT_DIRECTORY_PROMPT =
  "`out/` at the workspace root is the directory whose files a checkpoint collects as outputs.";

/**
 * What a claim runs, short of how it resumes: shared by the launcher and by
 * the fingerprint a checkpoint is stamped with, so the two cannot describe
 * different runs.
 */
export function runtimeProfile(
  config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime">,
  module: Pick<RuntimeModule, "descriptor">,
  launch: Pick<RuntimeLaunch, "principal" | "runtimeConfig" | "workspace">,
  committedInstructions: () => string | null,
): RuntimeProfileInput {
  const { principal, runtimeConfig } = launch;
  const { principal: owner, ...provider } = engineProfile(
    runtimeConfig.provider,
    principal.owner_scope,
    config.egressCredentialUrl,
  );
  const instructionFiles = module.descriptor.instructionFiles;
  return {
    config: {
      cwd: config.runtime.cwd,
      home: config.runtime.home,
      model: runtimeConfig.model,
      permissionMode: runtimeConfig.permission_mode,
      tools: runtimeConfig.tools,
    },
    bindings: { principal: owner, provider },
    bundle: {
      instructions: instructionParts(launch.workspace),
      repoInstructions:
        repositoryInstructionsOn(runtimeConfig.project_settings) &&
        instructionFiles.length > 0
          ? { files: instructionFiles, text: committedInstructions() }
          : null,
      mcpServers: mcpServersOf(runtimeConfig, config.egressCredentialUrl),
      ...((runtimeConfig.extensions ?? []).length === 0
        ? {}
        : {
            extensions: (runtimeConfig.extensions ?? []).map((bundle) => ({
              name: bundle.name,
              digest: bundle.digest,
              path: extensionBundlePath(config.runtime.home, bundle),
            })),
          }),
    },
  };
}

/**
 * What the platform tells the engine, in order. The engine gets it as its prompt and the workspace as AGENTS.md
 * (`placeInstructionFiles`), so the two cannot differ.
 */
export function instructionParts(
  workspace:
    | Pick<BootstrapClaimResponse["workspace"], "repository">
    | undefined,
): InstructionPart[] {
  return [
    ...(workspace?.repository === null ? [{ text: OUT_DIRECTORY_PROMPT }] : []),
  ];
}

function mcpServersOf(
  runtimeConfig: RuntimeConfig,
  egressCredentialUrl: string,
): PlatformMcpServer[] {
  const partsOf = (s: { name: string; endpoint: string }) => {
    const parts = Object.keys(mcpPartsOf(s.endpoint));
    return parts.length === 0
      ? {}
      : {
          parts: parts.map((part) => {
            const optionalTools = OPTIONAL_MCP_PARTS[part];
            return {
              url: `${egressCredentialUrl}/mcp/${s.name}/${part}`,
              ...(optionalTools === undefined ? {} : { optionalTools }),
            };
          }),
        };
  };
  return (runtimeConfig.mcp_servers ?? []).map((s) => ({
    name: s.name,
    binding: s.binding,
    url: `${egressCredentialUrl}/mcp/${s.name}`,
    ...partsOf(s),
    ...(isGoogleDriveMcp(s.endpoint) ? { fileInstead: true } : {}),
    token: s.access.token,
    tools: runtimeConfig.tools,
    ...(s.platform === true ? { platform: true } : {}),
    ...(s.trusted === undefined ? {} : { trusted: s.trusted }),
    ...(s.asks === undefined ? {} : { asks: s.asks }),
    ...(isGoogleMcp(s.endpoint) ? { confirms: true } : {}),
  }));
}

/**
 * The fingerprint a checkpoint of this claim's run is stamped with, and the
 * one a restore plan is asked for. The committed instruction file is not
 * read: the digest records only that the profile lets it in. A claim given
 * without its workspace is taken for a session with a repository, which is
 * all `image-runtime.ts` is fed.
 */
export function claimFingerprint(
  config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime">,
  scheme?: number,
): (
  claim: Pick<BootstrapClaimResponse, "principal" | "runtime_config"> & {
    workspace?: BootstrapClaimResponse["workspace"] | undefined;
  },
) => RuntimeFingerprint {
  const runtime = imageRuntime();
  return (claim) =>
    runtime.fingerprint(
      runtimeProfile(
        config,
        runtime,
        {
          principal: claim.principal,
          runtimeConfig: claim.runtime_config,
          ...(claim.workspace === undefined
            ? {}
            : { workspace: claim.workspace }),
        },
        () => null,
      ),
      scheme,
    );
}

/** What a worker stamps its checkpoints with, and what it offers to restore one. */
export function checkpointFingerprints(
  config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime">,
) {
  return {
    fingerprint: claimFingerprint(config),
    earlierSchemeFingerprints: earlierSchemeFingerprints(config),
  };
}

/**
 * The fingerprints an image of each earlier digest scheme this one resumes
 * would have stamped a config's checkpoints with. Empty for an image that
 * resumes only its own.
 */
export function earlierSchemeFingerprints(
  config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime">,
): (
  claim: Parameters<ReturnType<typeof claimFingerprint>>[0],
) => RuntimeFingerprint[] {
  const { profileDigestScheme, restorableSchemes } = parseImageRuntime(
    imageRuntime().imageFingerprint(),
  );
  const earlier = (restorableSchemes ?? []).filter(
    (scheme) => scheme !== profileDigestScheme,
  );
  const fingerprints = earlier.map((scheme) =>
    claimFingerprint(config, scheme),
  );
  return (claim) => fingerprints.map((fingerprint) => fingerprint(claim));
}

/**
 * The claim's provider as the engine sees it: the upstream endpoint stays
 * (policy approves it and the checkpoint fingerprint names it), but the
 * calls go to the egress proxy's provider route with the attempt's token,
 * and the proxy adds the credential.
 */
export function engineProfile(
  provider: RuntimeConfig["provider"],
  ownerScope: string,
  egressCredentialUrl: string,
): RuntimeBindings["provider"] & Pick<RuntimeBindings, "principal"> {
  const auth = {
    kind: "egress_token" as const,
    token: provider.auth.token,
    transport: `${egressCredentialUrl}/provider`,
  };
  // The catalog provider is shared across partitions; the claim's
  // principal is what makes this session's checkpoints its own.
  const principal = { ownerScope };
  return { kind: provider.kind, endpoint: provider.endpoint, auth, principal };
}
