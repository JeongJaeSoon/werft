import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  canonicalJson,
  quotedText,
  type SessionEvent,
  THREAD_POST_REQUEST_TOOL,
  type TurnCompactionReport,
  writesToAgent,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  agentErrorJson,
  withOutsideText,
} from "@werft-ai/contracts/agent-error";
import {
  CLAUDE_AGENT_SDK_VERSION,
  CLAUDE_CODE_VERSION,
  CLAUDE_DESCRIPTOR,
  CLAUDE_RUNTIME_FINGERPRINT,
  CLAUDE_TOOL_CATALOGS,
  claudeCheckpointCodec,
  claudeEventCodec,
  equivalentToolCatalogVersions,
  pinnedClaudeToolCatalog,
} from "@werft-ai/runtime-claude-codec";
import {
  type AdmissionHold,
  type AgentInput,
  type AgentRun,
  type AgentRuntime,
  type AnswerResult,
  type ApprovalAnswer,
  ApprovalChannel,
  type ApprovalRequested,
  approvalInputHash,
  type CancelReason,
  type CheckpointLeaseGrant,
  type CheckpointPoint,
  type CheckpointPreparation,
  exposedMcpTools,
  fingerprintedMcpServers,
  type ImageRuntime,
  type LocalToolServer,
  type NegotiatedCapabilities,
  type ParkReadiness,
  type RejectedCheckpoint,
  type RuntimeEvent,
  type RuntimeHostDeps,
  RuntimeMismatch,
  type RuntimeModule,
  type RuntimeProfileInput,
  type RuntimeStart,
  servedMcpTools,
  type ToolDecisionObserver,
} from "@werft-ai/runtime-core";
import {
  breathe,
  holdsUnseen,
  maskOrWithhold,
  SecretFilterError,
} from "@werft-ai/system";

import type { ClaudeRuntimeConfig, RuntimeProfile } from "./config.ts";
import type {
  AgentFrame,
  DriverRun,
  EngineRule,
  NativeSdkMessage,
  PermissionDecision,
  PermissionRequest,
  RuntimeHooks,
} from "./driver.ts";
import { localToolNames, localToolRelay } from "./local-tools.ts";
import {
  approvalView,
  mcpServerLeftOutEvent,
  noteUndeliveredEvent,
  personView,
  QUESTION_TOOL,
  rememberView,
  sdkAnswers,
} from "./mapper.ts";
import type { McpAsk, McpAskAnswer } from "./mcp-ask.ts";
import {
  CLAUDE_PROFILE_DIGEST_SCHEME,
  CLAUDE_RESTORABLE_SCHEMES,
  claudeProfileFingerprint,
} from "./profile-fingerprint.ts";
import { remoteMcpRelay } from "./remote-mcp.ts";
import { instructionText } from "./repository-instructions.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";
import { sameRules, sessionRuleUpdate } from "./session-rules.ts";
import { ClaudeSessionStore } from "./session-store.ts";
import { emitToolDecision } from "./tool-decisions.ts";
import { TurnAccounting } from "./turn-accounting.ts";
import { TurnContext } from "./turn-context.ts";
import { namedInputs, turnEndedOf } from "./turn-ended.ts";
import { PendingWakeups } from "./wakeups.ts";

const TOOL_CALL_WAIT_MS = 10_000;
/** The longest frames follow each other with no timer run between two. */
const REST_AFTER_MS = 100;
const TOOL_CALLS_REMEMBERED = 1_000;
const MODEL_ACTIVITY: readonly RuntimeEvent[] = [{ type: "model.activity" }];

const CANCELLED: Record<CancelReason, string> = {
  park: "The approval was set aside for a later turn",
  shutdown: "This worker is shutting down",
  interrupt: "The run stopped before this was answered",
  expired: "No answer arrived in time",
  refused: "The answer could not be applied",
};

function shownFolder(folder: string | null) {
  const shown = maskOrWithhold(folder);
  return {
    folder: shown,
    ...(shown === folder ? {} : { folderHidden: true as const }),
  };
}

export type ClaudeProfileConfig = Pick<
  Extract<ClaudeRuntimeConfig, { mode: "new" }>,
  | "appendSystemPrompt"
  | "cwd"
  | "home"
  | "identities"
  | "maxTurns"
  | "mcpServers"
  | "model"
  | "permissionMode"
  | "plugins"
  | "profile"
  | "repositoryClaudeMd"
  | "settingSources"
  | "tools"
>;

/**
 * The SDK configuration a profile means. Shared by the run and by the
 * fingerprint its checkpoints are stamped with, so the two cannot describe
 * different runs. None of the repository's own Claude settings: their hooks
 * would run commands no permission callback sees, so `settingSources` is
 * always empty and the repository's instructions come in only as the bundle
 * says.
 */
export function claudeProfileConfig(
  profile: RuntimeProfileInput,
): ClaudeProfileConfig {
  const { bundle, config } = profile;
  const append = bundle.instructions.map(instructionText);
  return {
    ...(append.length === 0 ? {} : { appendSystemPrompt: append.join("\n\n") }),
    cwd: config.cwd,
    home: config.home,
    ...(config.maxTurns === undefined ? {} : { maxTurns: config.maxTurns }),
    model: config.model,
    permissionMode: config.permissionMode,
    profile: engineProfile(profile.bindings),
    ...(bundle.repoInstructions === null
      ? {}
      : { repositoryClaudeMd: { contents: bundle.repoInstructions.text } }),
    settingSources: [],
    tools: [...config.tools],
    ...componentConfig(bundle, config.cwd),
  };
}

function componentConfig(
  bundle: RuntimeStart["bundle"],
  workspaceRoot: string,
): Pick<ClaudeProfileConfig, "identities" | "mcpServers" | "plugins"> {
  const mcp = withLocalTools(
    mcpConfig(bundle.mcpServers, workspaceRoot),
    bundle.localToolServers ?? [],
  );
  const bundles = bundle.extensions ?? [];
  if (bundles.length === 0) return mcp;
  return {
    ...mcp,
    identities: {
      ...mcp.identities,
      plugins: Object.fromEntries(bundles.map((b) => [b.path, b.digest])),
    },
    plugins: bundles.map((b) => ({ path: b.path, type: "local" as const })),
  };
}

function withLocalTools(
  mcp: Pick<ClaudeProfileConfig, "identities" | "mcpServers">,
  servers: readonly LocalToolServer[],
): Pick<ClaudeProfileConfig, "identities" | "mcpServers"> {
  if (servers.length === 0) return mcp;
  for (const server of servers) {
    if (mcp.mcpServers?.[server.name] !== undefined) {
      throw new Error(
        `A local tool server and a remote one are both named "${server.name}"`,
      );
    }
  }
  return {
    identities: {
      ...mcp.identities,
      mcpServers: {
        ...mcp.identities?.mcpServers,
        ...Object.fromEntries(servers.map((s) => [s.name, s.binding])),
      },
    },
    mcpServers: {
      ...mcp.mcpServers,
      ...Object.fromEntries(servers.map((s) => [s.name, localToolRelay(s)])),
    },
  };
}

function engineProfile(
  bindings: RuntimeProfileInput["bindings"],
): RuntimeProfile {
  const { auth, endpoint, kind } = bindings.provider;
  const principal = bindings.principal;
  if (kind === "litellm") return { kind, endpoint, auth, principal };
  if (auth.kind === "bearer") {
    throw new Error(
      "An anthropic provider takes an API key or an egress token",
    );
  }
  return { kind, endpoint, auth, principal };
}

function mcpConfig(
  servers: RuntimeStart["bundle"]["mcpServers"],
  workspaceRoot: string,
): Pick<ClaudeProfileConfig, "identities" | "mcpServers"> {
  if (servers.length === 0) return {};
  return {
    identities: {
      mcpServers: Object.fromEntries(servers.map((s) => [s.name, s.binding])),
    },
    mcpServers: Object.fromEntries(
      servers.map((s) => [
        s.name,
        remoteMcpRelay({
          name: s.name,
          url: s.url,
          ...(s.parts === undefined ? {} : { parts: s.parts }),
          ...(s.fileInstead === true ? { fileInstead: true } : {}),
          token: s.token,
          tools: exposedMcpTools(s),
          ...(s.platform === true
            ? { platform: true }
            : { files: { workspaceRoot } }),
          ...(s.asks === undefined ? {} : { asks: s.asks }),
          ...(s.confirms === true ? { confirms: true } : {}),
        }),
      ]),
    ),
  };
}

// Only a `platform` server's own tools, and only those it also exposes: a
// name that is not in the server's allowlist share is never trusted.
function trustedToolsOf(
  servers: RuntimeStart["bundle"]["mcpServers"],
  local: readonly LocalToolServer[] = [],
  allowed: readonly string[] = [],
): Pick<ClaudeRuntimeConfig, "trustedTools"> {
  const trusted = [
    ...servers.flatMap((s) =>
      s.platform === true
        ? (s.trusted ?? []).filter(
            (tool) =>
              tool.startsWith(`mcp__${s.name}__`) && s.tools.includes(tool),
          )
        : [],
    ),
    // A local server judges every call itself; only those the run allows.
    ...local.flatMap(localToolNames).filter((tool) => allowed.includes(tool)),
  ];
  return trusted.length === 0 ? {} : { trustedTools: trusted };
}

function servedToolsOf(
  servers: RuntimeStart["bundle"]["mcpServers"],
): Pick<ClaudeRuntimeConfig, "servedTools"> {
  const served = servers.flatMap(servedMcpTools);
  return served.length === 0 ? {} : { servedTools: served };
}

/** The tools of its servers a person is asked about before each call. */
export const askedEachCallOf = ({ bundle }: RuntimeStart): string[] =>
  bundle.mcpServers.flatMap((server) => server.asks ?? []);

export function claudeStartConfig(
  start: RuntimeStart,
  deps: RuntimeHostDeps,
): ClaudeRuntimeConfig {
  const { bindings, config } = start;
  const base = {
    ...claudeProfileConfig(start),
    claudeConfigDir: deps.stateDir,
    correlationId: config.correlationId,
    // Not in claudeProfileConfig: the fingerprint must not move when a
    // release asks for a language, or a session built on a worker that lacked
    // the field could not resume on one that has it.
    ...(config.responseLanguage === undefined
      ? {}
      : { responseLanguage: config.responseLanguage }),
    ...(config.followUserLanguage === true ? { followUserLanguage: true } : {}),
    // Same reason: an agent's instructions change under its open sessions.
    ...(config.agentInstructions === undefined
      ? {}
      : { agentInstructions: config.agentInstructions }),
    // Same reason: a workspace may flip the check between two starts.
    ...(config.skipWebFetchPreflight === undefined
      ? {}
      : { skipWebFetchPreflight: config.skipWebFetchPreflight }),
    // Not in the fingerprint either: it changes who is asked, not what runs.
    ...(config.classifierApproval === undefined
      ? {}
      : { classifierApproval: config.classifierApproval }),
    // Not in claudeProfileConfig: the fingerprint must not move when a
    // claim names another commit author.
    ...(config.gitEnvironment === undefined
      ? {}
      : { gitEnvironment: config.gitEnvironment }),
    ...(config.sessionEnvironment === undefined
      ? {}
      : { sessionEnvironment: config.sessionEnvironment }),
    ...(config.shellEnvironment === undefined
      ? {}
      : { shellEnvironment: config.shellEnvironment }),
    ...(config.commandsFile === undefined
      ? {}
      : { commandsFile: config.commandsFile }),
    // Same reason: a trace ID is the attempt's.
    ...(config.egressTraceId === undefined
      ? {}
      : { egressTraceId: config.egressTraceId }),
    // Same reason: an owner turns it on and off between two starts.
    ...(config.telemetry === undefined ? {} : { telemetry: config.telemetry }),
    // Same reason: what a run trusts moves at every rotation.
    ...(config.egressTrust === undefined
      ? {}
      : {
          trustedCaBundle: config.egressTrust.authorities,
          combinedCaBundle: config.egressTrust.bundle,
        }),
    ...trustedToolsOf(
      start.bundle.mcpServers,
      start.bundle.localToolServers,
      start.config.tools,
    ),
    ...servedToolsOf(start.bundle.mcpServers),
    ...(config.disallowedTools === undefined
      ? {}
      : { disallowedTools: config.disallowedTools }),
    ...(config.builtinTools === undefined
      ? {}
      : { builtinTools: config.builtinTools }),
    ...(deps.providerMaxRetries === undefined
      ? {}
      : { providerMaxRetries: deps.providerMaxRetries }),
    ...(config.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: config.maxOutputTokens }),
    ...(config.tmpDir === undefined ? {} : { tmpDir: config.tmpDir }),
    ...(config.compactionOff === undefined
      ? {}
      : { compactionOff: config.compactionOff }),
    // Not in claudeProfileConfig: an agent's memory is turned on and off
    // between two starts, and a checkpoint must restore across that.
    ...(config.memoryDirectory === undefined
      ? {}
      : { memoryDirectory: config.memoryDirectory }),
    ...(config.readableDirectories === undefined
      ? {}
      : { readableDirectories: config.readableDirectories }),
    ...(config.maxBudgetUsd === undefined
      ? {}
      : { maxBudgetUsd: config.maxBudgetUsd }),
    ...(bindings.transcript === undefined
      ? {}
      : { sessionStore: bindings.transcript }),
  };
  if (config.mode === "new") return { ...base, mode: "new" };
  return {
    ...base,
    mode: "resume",
    resume: config.resume,
    ...(config.localTranscriptResume === true
      ? { localTranscriptResume: true as const }
      : {}),
    ...(config.instructionsChanged === true
      ? { instructionsChanged: true as const }
      : {}),
  };
}

export class ClaudeAgentRuntime implements AgentRuntime {
  readonly descriptor = CLAUDE_DESCRIPTOR;

  constructor(private readonly deps: RuntimeHostDeps) {}

  start(start: RuntimeStart): AgentRun {
    const config = claudeStartConfig(start, this.deps);
    const driver = new ClaudeSdkRuntime(
      {
        endpoints: [start.bindings.provider.endpoint],
        models: [start.config.model],
      },
      this.deps.processObserver,
      undefined,
      start.toolDecisions,
    );
    const { precheckTool, endsTurn, commandEnded, toolRan } = this.deps;
    const {
      allowRules,
      allowRulesLeftOut,
      privateRepositories,
      privateRepositoriesLeftOut,
      repositoryEnvironments,
      repositoryGuides,
      takeNotes,
    } = start;
    return claudeContractRun(
      (hooks) =>
        driver.start(config, {
          ...hooks,
          ...(precheckTool === undefined ? {} : { precheckTool }),
          ...(repositoryEnvironments === undefined
            ? {}
            : { repositoryEnvironments }),
          ...(repositoryGuides === undefined ? {} : { repositoryGuides }),
          ...(takeNotes === undefined ? {} : { takeNotes }),
          ...(allowRules === undefined ? {} : { allowRules }),
          ...(allowRulesLeftOut === undefined ? {} : { allowRulesLeftOut }),
          ...(privateRepositories === undefined ? {} : { privateRepositories }),
          ...(privateRepositoriesLeftOut === undefined
            ? {}
            : { privateRepositoriesLeftOut }),
          ...(endsTurn === undefined ? {} : { endsTurn }),
          ...(commandEnded === undefined ? {} : { commandEnded }),
          ...(toolRan === undefined ? {} : { toolRan }),
        }),
      {
        ...(this.deps.toolCallWaitMs === undefined
          ? {}
          : { toolCallWaitMs: this.deps.toolCallWaitMs }),
        ...(start.toolDecisions === undefined
          ? {}
          : { toolDecisions: start.toolDecisions }),
        askedEachCall: askedEachCallOf(start),
      },
    );
  }
}

export const claudeRuntimeModule: RuntimeModule = {
  descriptor: CLAUDE_DESCRIPTOR,
  checkpointCodec: claudeCheckpointCodec,
  eventCodec: claudeEventCodec,
  ...(pinnedClaudeToolCatalog() === undefined
    ? {}
    : {
        builtinTools: (pinnedClaudeToolCatalog()?.tools ?? []).map(
          (tool) => tool.name,
        ),
      }),
  /**
   * A session made for another build is refused, unless that build's tool
   * catalog is this one's (a release pinned at the version before an SDK
   * upgrade then still starts), or the claim names it as an earlier build
   * this image resumes, which its release found by resuming one. Which
   * transcript a checkpoint resumes on which build is the checkpoint's own
   * fingerprint's to hold, whatever version the release names.
   */
  assertCompatible(runtime, restorable = []) {
    if (
      runtime.version !== CLAUDE_AGENT_SDK_VERSION &&
      runtime.version !== CLAUDE_CODE_VERSION &&
      !restorable.some(
        (build) =>
          build.sdkVersion === runtime.version ||
          build.cliVersion === runtime.version,
      ) &&
      !equivalentToolCatalogVersions(
        CLAUDE_TOOL_CATALOGS,
        runtime.kind,
        CLAUDE_AGENT_SDK_VERSION,
      ).includes(runtime.version)
    ) {
      throw new RuntimeMismatch(
        `Session needs runtime version ${runtime.version}; this worker ships Agent SDK ${CLAUDE_AGENT_SDK_VERSION} (Claude Code ${CLAUDE_CODE_VERSION})`,
      );
    }
  },
  fingerprint: (profile, scheme) => ({
    ...CLAUDE_RUNTIME_FINGERPRINT,
    profileSha256: claudeProfileFingerprint(
      // All but the built-in `werft` server, which every session has.
      claudeProfileConfig({
        ...profile,
        bundle: {
          ...profile.bundle,
          mcpServers: fingerprintedMcpServers(profile.bundle.mcpServers),
        },
      }),
      scheme,
    ),
  }),
  createRuntime: (deps) => new ClaudeAgentRuntime(deps),
  imageFingerprint: () =>
    JSON.stringify({
      ...CLAUDE_RUNTIME_FINGERPRINT,
      profileDigestScheme: CLAUDE_PROFILE_DIGEST_SCHEME,
      restorableSchemes: CLAUDE_RESTORABLE_SCHEMES,
    } satisfies ImageRuntime),
  openTranscriptStore: (options) => new ClaudeSessionStore(options),
  // `CLAUDE_CONFIG_DIR`/projects, where the CLI writes a session's transcript.
  transcriptsDirectory: (stateDir) => join(stateDir, "projects"),
};

/**
 * The runtime contract over a driver run: the SDK's, or the scripted fake's.
 * `start` is handed the hooks the driver asks permissions through.
 */
export function claudeContractRun(
  start: (hooks: RuntimeHooks) => DriverRun,
  options: {
    toolCallWaitMs?: number;
    toolDecisions?: ToolDecisionObserver;
    /** Tools whose every call its person is asked about (`asks`). */
    askedEachCall?: readonly string[];
  } = {},
): AgentRun {
  return new ClaudeContractRun(
    start,
    options.toolCallWaitMs ?? TOOL_CALL_WAIT_MS,
    options.toolDecisions,
    options.askedEachCall,
  );
}

type AwaitingCall = {
  request: ApprovalRequested;
  timer: ReturnType<typeof setTimeout>;
};

class ClaudeContractRun implements AgentRun {
  private readonly channel = new ApprovalChannel();
  private readonly accounting = new TurnAccounting();
  private readonly turnContext = new TurnContext();
  private readonly driver: DriverRun;
  private readonly awaitingCall: AwaitingCall[] = [];
  private readonly outbox: RuntimeEvent[] = [];
  private readonly unaskedCalls = new Map<string, number>();
  /** Calls whose event went out and that a person was asked about. */
  private readonly askedCalls = new Set<string>();
  /** Calls of `askedEachCall` a person allowed, till they go out. */
  private readonly allowedCalls = new Set<string>();
  private readonly emitted = new Set<string>();
  private readonly answered = new Set<string>();
  /** Notes handed to the engine whose call has not settled yet: tool by call id. */
  private readonly notes = new Map<string, string>();
  private readonly wakeups = new PendingWakeups();
  private wake: (() => void) | undefined;
  private consumed = false;
  private latestInput: string | undefined;

  constructor(
    start: (hooks: RuntimeHooks) => DriverRun,
    private readonly toolCallWaitMs: number,
    private readonly toolDecisions?: ToolDecisionObserver,
    private readonly askedEachCall: readonly string[] = [],
  ) {
    this.driver = start({
      onPermission: (request) => this.ask(request),
      onMcpAsk: (ask) => this.askForServer(ask),
      takeAllowed: (toolUseId) => this.allowedCalls.delete(toolUseId),
      noteSettled: (toolUseId, delivered) => {
        const tool = this.notes.get(toolUseId);
        if (tool === undefined) return;
        this.notes.delete(toolUseId);
        if (!delivered) {
          this.push(
            this.noteUndelivered(
              tool,
              toolUseId,
              "the engine refused the call",
            ),
          );
        }
      },
      wakeupScheduled: (toolUseId, response) => {
        if (this.wakeups.record(response)) return;
        this.push({
          type: "runtime.warning",
          kind: "wakeup_unreadable",
          detail: { tool_call_id: toolUseId },
        });
      },
      unpromptedAnswerBegan: () => this.wakeups.answerBegan(Date.now()),
      mcpServerLeftOut: (server, why) =>
        this.push({
          type: "public",
          event: mcpServerLeftOutEvent(randomUUID(), server, why),
        }),
    });
  }

  async ready(): Promise<NegotiatedCapabilities> {
    await this.driver.ready();
    this.accounting.continueFrom(await this.driver.savedCost?.());
    const { capabilities } = CLAUDE_DESCRIPTOR;
    return {
      effective: {
        ...capabilities,
        approvalCheckpoint:
          capabilities.approvalCheckpoint &&
          this.driver.approvalCheckpoints === true,
      },
      effectiveExtraFeatures: CLAUDE_DESCRIPTOR.extraFeatures,
    };
  }

  async *events(): AsyncIterable<RuntimeEvent> {
    if (this.consumed) throw new Error("This run's events are already read");
    this.consumed = true;
    const frames = this.driver.events()[Symbol.asyncIterator]();
    let next: Promise<IteratorResult<AgentFrame>> | undefined;
    let rested = performance.now();
    try {
      for (;;) {
        const queued = this.outbox.shift();
        if (queued !== undefined) {
          yield queued;
          continue;
        }
        const askedWhilePulling = new Promise<undefined>((resolve) => {
          this.wake = () => resolve(undefined);
        });
        next ??= frames.next();
        if (this.outbox.length > 0) this.wake?.();
        let frame: IteratorResult<AgentFrame> | undefined;
        try {
          frame = await Promise.race([next, askedWhilePulling]);
        } catch (error) {
          yield* this.unsettledNotes(
            "the run failed before the call returned a result",
          );
          throw error;
        }
        this.wake = undefined;
        if (frame === undefined) continue;
        next = undefined;
        if (frame.done === true) {
          yield* this.unsettledNotes(
            "the run ended before the call returned a result",
          );
          return;
        }
        const compaction =
          frame.value.envelope.message.type === "result"
            ? await this.driver.compaction?.()
            : undefined;
        yield* this.eventsOf(frame.value, compaction);
        // Frames that wait already come without a turn of the event loop, and
        // the lease is renewed by a timer.
        if (performance.now() - rested >= REST_AFTER_MS) {
          await breathe();
          rested = performance.now();
        }
      }
    } finally {
      this.refuseAwaitingCall();
      void frames.return?.();
    }
  }

  send(input: AgentInput): void {
    this.driver.send(input);
    this.latestInput = input.uuid;
  }

  finishInput(): void {
    this.driver.finishInput();
  }

  inputWritten(): Promise<boolean> {
    return this.driver.inputWritten?.() ?? Promise.resolve(false);
  }

  holdsInput(uuid: string): Promise<boolean> {
    return this.driver.holdsInput(uuid);
  }

  answer(answer: ApprovalAnswer): Promise<AnswerResult> {
    const result = this.channel.answer(answer);
    if (result === "applied") this.answered.add(answer.localId);
    return Promise.resolve(result);
  }

  interrupt(): Promise<{ stillQueued: string[] }> {
    return this.driver.interrupt();
  }

  stopShellTasks(only?: (command: string) => boolean): Promise<void> {
    return this.driver.stopShellTasks?.(only) ?? Promise.resolve();
  }

  stopSubagents(): Promise<number> {
    return this.driver.stopSubagents?.() ?? Promise.resolve(0);
  }

  backgroundTasks(): readonly { id: string; command: string | null }[] {
    return this.driver.backgroundTasks?.() ?? [];
  }

  parkable(): ParkReadiness {
    return this.driver.parkable();
  }

  pendingWakeups(): readonly number[] {
    return this.wakeups.times();
  }

  prepareCheckpoint(point: CheckpointPoint): Promise<CheckpointPreparation> {
    if (point === "turn_end") return this.driver.prepareCheckpoint();
    if (this.driver.approvalCheckpoints !== true) {
      return Promise.resolve(unsupported(point));
    }
    return this.driver.prepareCheckpoint(point);
  }

  leaseCheckpoint(point: CheckpointPoint): Promise<CheckpointLeaseGrant> {
    if (point === "turn_end") return this.driver.leaseCheckpoint();
    if (this.driver.approvalCheckpoints !== true) {
      return Promise.resolve({ lease: null, preparation: unsupported(point) });
    }
    return this.driver.leaseCheckpoint(point);
  }

  holdAdmission(guard: (toolCallId: string) => Promise<void>): AdmissionHold {
    const hold = this.driver.holdAdmission?.(guard);
    if (hold === undefined) {
      throw new Error("This run admits tools through no gate a host can hold");
    }
    return hold;
  }

  abort(): void {
    this.driver.abort();
  }

  close(): Promise<void> {
    this.refuseAwaitingCall();
    this.driver.close();
    return Promise.resolve();
  }

  private async ask(request: PermissionRequest): Promise<PermissionDecision> {
    const askedAt = performance.now();
    let inputHash: string;
    try {
      inputHash = approvalInputHash(request.tool, request.input);
    } catch {
      return {
        behavior: "deny",
        message: notRun(
          "Its arguments could not be read for an approval",
          "fix_call",
        ),
      };
    }
    const suggested =
      request.classifier === undefined ? (request.suggestedRules ?? []) : [];
    let view: ReturnType<typeof approvalView>;
    let redacted: EngineRule[];
    try {
      view = approvalView(request.tool, request.input);
      redacted = rememberView(suggested);
    } catch (error) {
      if (!(error instanceof SecretFilterError)) throw error;
      return {
        behavior: "deny",
        message: notRun(
          "Its arguments could not be checked for secrets in time, so a person cannot be shown them and nobody was asked. Less text is checked faster",
          "retry_later",
        ),
      };
    }
    // A question the engine cannot show as one is malformed input, not a
    // permission for a person to weigh.
    if (request.tool === QUESTION_TOOL && view.kind !== "question") {
      return {
        behavior: "deny",
        message: notRun(
          "Its arguments are not a question that can be shown to a person",
          "fix_call",
        ),
      };
    }
    // An allow posts or sends the text as the model wrote it. Where the person
    // would not see all of it, they are not asked, and nothing leaves.
    const oneCall = this.askedEachCall.includes(request.tool);
    const leaves =
      oneCall ||
      request.tool === THREAD_POST_REQUEST_TOOL ||
      writesToAgent(request.tool);
    if (
      leaves &&
      (Object.values(request.input).some(
        (value) => typeof value === "string" && holdsUnseen(value),
      ) ||
        // Another server's input may hold text at any depth, and in its keys.
        (oneCall && holdsUnseen(JSON.stringify(request.input))))
    ) {
      return {
        behavior: "deny",
        message: agentErrorJson(agentError("TEXT_UNSEEN")),
      };
    }
    if (
      leaves &&
      view.kind === "permission" &&
      approvalInputHash(request.tool, view.display) !== inputHash
    ) {
      return {
        behavior: "deny",
        message: agentErrorJson(agentError("TEXT_HIDDEN")),
      };
    }
    // What the person is offered is the redacted copy; what the engine is
    // given back is built from the rules it proposed, and only if the answer
    // names exactly the copy that was shown.
    // A rule that redaction would change is not offered at all: two different
    // rules can redact to the same text, so the copy shown would not tell a
    // later answer or a resumed turn which one the person agreed to.
    const offered =
      !oneCall && view.kind === "permission" && sameRules(suggested, redacted)
        ? suggested
        : [];
    const shown = offered.length === 0 ? [] : redacted;
    const approval: ApprovalRequested = {
      localId: randomUUID(),
      toolCallId: request.toolUseId,
      tool: { name: request.tool, input: request.input },
      inputHash,
      askedAt,
      ...view,
      ...(view.kind === "permission" && request.folder !== undefined
        ? shownFolder(request.folder)
        : {}),
      ...(view.kind === "permission" && request.subagent !== undefined
        ? { subagent: request.subagent }
        : {}),
      ...(view.kind === "permission" && shown.length > 0
        ? { rememberOffer: shown }
        : {}),
      // The call the note would follow is a later one, if any: a refused
      // call's card takes none, unless the engine holds that very call.
      ...(view.kind === "permission" &&
      (request.classifier === undefined || request.held === true)
        ? { acceptsNote: true as const }
        : {}),
      ...(view.kind === "permission" && request.classifier !== undefined
        ? { classifier: request.classifier }
        : {}),
      ...(view.kind === "permission" && request.classifierLimit !== undefined
        ? { classifierLimit: request.classifierLimit }
        : {}),
      ...(view.kind === "permission" && request.held === true
        ? { held: true as const }
        : {}),
      ...(view.kind === "permission" && oneCall
        ? { oneCall: true as const }
        : {}),
      ...(view.kind === "permission" && request.refusedBefore === true
        ? { refusedBefore: true as const }
        : {}),
    };
    const answered = this.channel.request(approval, request.signal);
    this.offer(approval);
    const answer = await answered;
    this.unhold(approval.localId);
    this.reportApproval(approval, request, answer);
    if (this.withdrawnByEngine(approval.localId)) {
      this.push({
        type: "approval.resolved",
        localId: approval.localId,
        outcome: "withdrawn",
      });
    }
    const decision = decisionOf(answer, request.input, { offered, shown });
    if (decision.behavior === "allow" && decision.note !== undefined) {
      this.notes.set(request.toolUseId, request.tool);
    }
    if (decision.behavior === "allow" && oneCall) {
      this.allowedCalls.add(request.toolUseId);
    }
    if (
      decision.behavior === "allow" &&
      request.classifier !== undefined &&
      request.held !== true
    ) {
      return {
        ...decision,
        approval: { localId: approval.localId, inputHash: approval.inputHash },
      };
    }
    if (
      decision.behavior === "deny" &&
      request.classifier !== undefined &&
      (answer.kind === "selected" ||
        (answer.kind === "cancelled" && answer.reason === "expired"))
    ) {
      // It is told beside the engine's own refusal, in words that follow it.
      return { ...decision, byPeople: true };
    }
    return decision.behavior === "deny"
      ? { ...decision, message: refusalOf(answer) }
      : decision;
  }

  /** What an MCP server asks about a call that is already out. */
  private async askForServer(ask: McpAsk): Promise<McpAskAnswer> {
    const askedAt = performance.now();
    const { confirm, input, signal, tool, toolUseId } = ask;
    const inputHash = approvalInputHash(tool, input);
    const { field, key, message, options } = confirm;
    const whole = [input, [field, key, message, options]] as const;
    let shown: typeof whole;
    try {
      shown = personView(whole);
    } catch (error) {
      if (!(error instanceof SecretFilterError)) throw error;
      return {
        refused: notConfirmed(
          "The call or the question could not be checked for secrets, so nobody was asked. A call with less text can pass",
          "fix_call",
        ),
      };
    }
    // What a person agrees to is the call as it goes out, and an option as
    // the server wrote it.
    if (canonicalJson(shown) !== canonicalJson(whole)) {
      return {
        refused: notConfirmed(
          "Part of the call or of the question is hidden from people, as a password, key or token is, so nobody was asked",
          "ask_person",
        ),
      };
    }
    const approval: ApprovalRequested = {
      kind: "permission",
      localId: randomUUID(),
      toolCallId: toolUseId,
      tool: { name: tool, input },
      inputHash,
      askedAt,
      display: shown[0],
      confirm,
    };
    const answered = this.channel.request(approval, signal);
    this.offer(approval);
    const answer = await answered;
    this.unhold(approval.localId);
    if (this.withdrawnByEngine(approval.localId)) {
      this.push({
        type: "approval.resolved",
        localId: approval.localId,
        outcome: "withdrawn",
      });
    }
    if (answer.kind === "selected") {
      if (answer.optionKind === "reject_once") {
        return { refused: deniedBy(answer.message) };
      }
      if (answer.choice !== undefined) return { choice: answer.choice };
    }
    if (answer.kind === "cancelled" && answer.error !== undefined) {
      return { refused: answer.error };
    }
    const { why, next } = unanswered(
      answer.kind === "cancelled" ? answer : { reason: "refused" },
    );
    return { refused: notConfirmed(why, next) };
  }

  private noteUndelivered(
    tool: string,
    toolUseId: string,
    why: string,
  ): RuntimeEvent {
    return {
      type: "public",
      event: noteUndeliveredEvent(randomUUID(), tool, toolUseId, why),
    };
  }

  private *unsettledNotes(why: string): Generator<RuntimeEvent> {
    const unsettled = [...this.notes];
    this.notes.clear();
    for (const [toolUseId, tool] of unsettled) {
      yield this.noteUndelivered(tool, toolUseId, why);
    }
  }

  /**
   * What a person's answer, or the lack of one, came to for the call. A
   * question the model asked is not a permission and is not a judgment on
   * the call.
   */
  private reportApproval(
    approval: ApprovalRequested,
    request: PermissionRequest,
    answer: ApprovalAnswer,
  ): void {
    if (approval.kind !== "permission" || answer.kind === "answered") return;
    // A call cut for a park never ran and nobody has judged it: what comes of
    // the request is on its row, and the resumed turn reports the call it makes.
    if (answer.kind === "cancelled" && answer.reason === "park") return;
    // The refused call never runs: the call an allow lets through is
    // reported when it does. One the engine holds for the answer runs itself.
    if (
      approval.classifier !== undefined &&
      approval.held !== true &&
      answer.kind === "selected" &&
      answer.optionKind === "allow_once"
    ) {
      return;
    }
    const [decision, basis] =
      answer.kind === "selected"
        ? answer.optionKind === "allow_once"
          ? (["allow", "approval"] as const)
          : (["deny", "approval_denied"] as const)
        : answer.reason === "expired"
          ? (["deny", "approval_expired"] as const)
          : (["deny", "approval_cancelled"] as const);
    emitToolDecision(this.toolDecisions, {
      toolUseId: request.toolUseId,
      tool: request.tool,
      input: request.input,
      decision,
      basis,
      approval: { localId: approval.localId, inputHash: approval.inputHash },
    });
  }

  private offer(request: ApprovalRequested): void {
    // A server asks about a call that may have been asked about before it
    // went out, so its event is known to be there.
    const seen =
      request.kind === "permission" &&
      request.confirm !== undefined &&
      this.askedCalls.has(request.toolCallId);
    if (seen || this.takeCall(request.toolCallId)) {
      this.emit(request);
      return;
    }
    const timer = setTimeout(() => {
      if (!this.unhold(request.localId)) return;
      this.channel.answer({
        localId: request.localId,
        inputHash: request.inputHash,
        kind: "cancelled",
        reason: "refused",
        message: `The events before this request could not be stored: The tool call ${request.toolCallId} did not reach the event stream within ${this.toolCallWaitMs}ms`,
      });
    }, this.toolCallWaitMs);
    this.awaitingCall.push({ request, timer });
  }

  private eventsOf(
    frame: AgentFrame,
    compaction?: TurnCompactionReport | null,
  ): readonly RuntimeEvent[] {
    const message = frame.envelope.message;
    // With partial messages on, the engine also says when each request
    // starts; that is only the model at work, as the pieces are.
    if (
      message.type === "stream_event" ||
      (message.type === "system" &&
        message.subtype === "status" &&
        message.status === "requesting")
    ) {
      return MODEL_ACTIVITY;
    }
    this.accounting.observe(message);
    this.turnContext.observe(message);
    const named = namedInputs(message);
    const inputs = named.length > 0 ? named : frame.inputs;
    const calls = toolCallsOf(message);
    for (const call of calls) this.callEmitted(call.toolCallId);
    // The mapper gives each content block an event of its own, so a call is
    // named right after the one that carries it and stored no later.
    const unplaced = [...calls];
    const { maskedSecrets } = frame;
    const events = frame.events.flatMap((event, index): RuntimeEvent[] => {
      const carried = unplaced.findIndex(
        (call) => call.toolCallId === toolCallIdOf(event),
      );
      const [call] = carried === -1 ? [] : unplaced.splice(carried, 1);
      return [
        {
          type: "public",
          event,
          ...(inputs === undefined ? {} : { inputs }),
          ...(index > 0 || maskedSecrets === undefined
            ? {}
            : { maskedSecrets }),
        },
        ...(call === undefined
          ? []
          : [{ type: "tool.called", ...call } satisfies RuntimeEvent]),
      ];
    });
    return [
      ...(events.length === 0 && inputs !== undefined && inputs.length > 0
        ? [{ type: "inputs.named", inputs } satisfies RuntimeEvent]
        : []),
      ...events,
      ...unplaced.map(
        (call): RuntimeEvent => ({ type: "tool.called", ...call }),
      ),
      ...this.outcomeOf(message, compaction, frame.unprompted === true),
    ];
  }

  private outcomeOf(
    message: NativeSdkMessage,
    compaction: TurnCompactionReport | null | undefined,
    unprompted: boolean,
  ): RuntimeEvent[] {
    if (message.type === "result") {
      return [
        {
          type: "turn.ended",
          turn: turnEndedOf(
            message,
            this.accounting,
            this.latestInput,
            this.turnContext.settle(message, compaction),
            unprompted,
          ),
        },
      ];
    }
    if (message.type === "system" && message.subtype === "mirror_error") {
      return [
        {
          type: "runtime.warning",
          kind: "transcript_mirror_failed",
          detail: {
            error:
              typeof message.error === "string" && message.error.length > 0
                ? message.error
                : "unspecified error",
          },
        },
      ];
    }
    return [];
  }

  private callEmitted(toolCallId: string): void {
    const count = (this.unaskedCalls.get(toolCallId) ?? 0) + 1;
    this.unaskedCalls.delete(toolCallId);
    this.unaskedCalls.set(toolCallId, count);
    if (this.unaskedCalls.size > TOOL_CALLS_REMEMBERED) {
      const [oldest] = this.unaskedCalls.keys();
      if (oldest !== undefined) this.unaskedCalls.delete(oldest);
    }
    for (const held of [...this.awaitingCall]) {
      if (held.request.toolCallId !== toolCallId) continue;
      if (!this.takeCall(toolCallId)) break;
      this.unhold(held.request.localId);
      this.emit(held.request);
    }
  }

  private takeCall(toolCallId: string): boolean {
    const count = this.unaskedCalls.get(toolCallId) ?? 0;
    if (count === 0) return false;
    this.askedCalls.add(toolCallId);
    if (count === 1) this.unaskedCalls.delete(toolCallId);
    else this.unaskedCalls.set(toolCallId, count - 1);
    return true;
  }

  private unhold(localId: string): boolean {
    const index = this.awaitingCall.findIndex(
      (held) => held.request.localId === localId,
    );
    if (index === -1) return false;
    const [held] = this.awaitingCall.splice(index, 1);
    clearTimeout(held?.timer);
    return true;
  }

  private withdrawnByEngine(localId: string): boolean {
    return this.emitted.has(localId) && !this.answered.has(localId);
  }

  private emit(request: ApprovalRequested): void {
    this.emitted.add(request.localId);
    this.push({ type: "approval.requested", request });
  }

  private push(event: RuntimeEvent): void {
    this.outbox.push(event);
    this.wake?.();
  }

  private refuseAwaitingCall(): void {
    for (const held of this.awaitingCall.splice(0)) {
      clearTimeout(held.timer);
      this.channel.answer({
        localId: held.request.localId,
        inputHash: held.request.inputHash,
        kind: "cancelled",
        reason: "shutdown",
      });
    }
  }
}

function unsupported(point: CheckpointPoint): RejectedCheckpoint {
  return {
    status: "rejected",
    reason: "turn_in_flight",
    detail: `${point} checkpoints are not supported`,
  };
}

function decisionOf(
  answer: ApprovalAnswer,
  input: Record<string, unknown>,
  offer: { offered: readonly EngineRule[]; shown: readonly EngineRule[] },
): PermissionDecision {
  switch (answer.kind) {
    case "selected":
      return answer.optionKind === "allow_once"
        ? {
            behavior: "allow",
            ...rememberedBy(answer.remember, offer),
            ...(answer.message === undefined ? {} : { note: answer.message }),
          }
        : { behavior: "deny", message: personDenial(answer.message) };
    case "answered":
      return {
        behavior: "allow",
        updatedInput: { ...input, answers: sdkAnswers(input, answer.answers) },
      };
    case "cancelled":
      return {
        behavior: "deny",
        message: answer.message ?? CANCELLED[answer.reason],
        // The host ends the turn with these two.
        ...(answer.reason === "park" || answer.reason === "expired"
          ? { interrupt: true }
          : {}),
      };
  }
}

/**
 * The engine keeps rules only when the answer names the very rules this
 * request offered: a resumed turn asks again and the engine may propose
 * something broader than what the person agreed to. Otherwise the allow
 * stands for this one call.
 */
function rememberedBy(
  remember: { scope: "session"; rules: readonly EngineRule[] } | undefined,
  offer: { offered: readonly EngineRule[]; shown: readonly EngineRule[] },
): Pick<PermissionDecision & { behavior: "allow" }, "updatedPermissions"> {
  if (remember === undefined || offer.offered.length === 0) return {};
  if (!sameRules(remember.rules, offer.shown)) return {};
  return { updatedPermissions: sessionRuleUpdate(offer.offered) };
}

type NotRunNext = "stop" | "ask_person" | "fix_call" | "retry_later";

const notConfirmed = (why: string, next: NotRunNext) =>
  agentError("MCP_NOT_CONFIRMED", {
    fill: { why: why.replace(/\.$/, "") },
    next,
  });

/** Why a request ended with no person's answer, and what is left to do. */
const unanswered = ({
  message,
  reason,
}: {
  message?: string | undefined;
  reason: CancelReason;
}): { why: string; next: NotRunNext } => ({
  why:
    message === undefined
      ? CANCELLED[reason]
      : (maskOrWithhold(message) ?? CANCELLED[reason]),
  next:
    reason === "expired"
      ? "ask_person"
      : reason === "refused"
        ? "retry_later"
        : "stop",
});

function notRun(said: string, next: NotRunNext): string {
  const fill = { why: said.replace(/\.$/, "") };
  switch (next) {
    case "fix_call":
      return agentErrorJson(agentError("CALL_NOT_TAKEN", { fill }));
    case "retry_later":
      return agentErrorJson(agentError("CALL_NOT_STARTED", { fill }));
    default:
      return agentErrorJson(agentError("CALL_NOT_RUN", { fill, next }));
  }
}

/** What the model is told of a call that got no allow. */
function refusalOf(answer: ApprovalAnswer): string {
  if (answer.kind === "cancelled") {
    if (answer.error !== undefined) return agentErrorJson(answer.error);
    const { why, next } = unanswered(answer);
    return notRun(why, next);
  }
  return agentErrorJson(
    deniedBy(answer.kind === "selected" ? answer.message : undefined),
  );
}

function deniedBy(reason: string | undefined): AgentError {
  const said = reason?.trim() ?? "";
  return withOutsideText(
    agentError("REQUEST_DENIED"),
    said,
    (text) => maskOrWithhold(text) ?? "",
  );
}

// A bare reason reaches the model as a tool error, which real models took for
// a hook's refusal or a prompt injection.
function personDenial(reason: string | undefined): string {
  const said = reason?.trim() ?? "";
  return said === ""
    ? "The user denied this request without giving a reason."
    : `The user denied this request. Their reason: ${quotedText(said)}`;
}

function toolCallIdOf(event: SessionEvent): string | undefined {
  if (event.event !== "tool_use") return undefined;
  const content = (event.data.message as { content?: unknown } | null)?.content;
  const block = Array.isArray(content) ? content[0] : undefined;
  const id = (block as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : undefined;
}

function toolCallsOf(
  message: NativeSdkMessage,
): { toolCallId: string; tool: string }[] {
  if (message.type !== "assistant" || typeof message.error === "string") {
    return [];
  }
  const native = message.message;
  const content =
    native !== null && typeof native === "object" && "content" in native
      ? (native as { content?: unknown }).content
      : undefined;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    if (block === null || typeof block !== "object") return [];
    const { id, name, type } = block as Record<string, unknown>;
    if (type !== "tool_use" || typeof id !== "string") return [];
    return [{ toolCallId: id, tool: typeof name === "string" ? name : "" }];
  });
}
