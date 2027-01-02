import type {
  ClassifierLimit,
  McpServerLeftOutFor,
  PermissionClassifier,
  SessionEvent,
  TurnCompactionReport,
} from "@werft-ai/contracts";
import type {
  AdmissionHold,
  AgentInput,
  CheckpointLeaseGrant,
  CheckpointPoint,
  CheckpointPreparation,
  CommandEnded,
  KnownPrivateRepositories,
  ParkReadiness,
  RepositoryEnvironment,
  RepositoryGuide,
  SavedCost,
  ToolRan,
} from "@werft-ai/runtime-core";
import type { McpAsk, McpAskAnswer } from "./mcp-ask.ts";

/** A message as the Claude Agent SDK emits it; nothing outside this adapter reads one. */
export type NativeSdkMessage = {
  [key: string]: unknown;
  type: string;
};

export type NativeEnvelope = {
  correlation_id: string;
  message: NativeSdkMessage;
  schema_version: "sdk-envelope/v1";
  sdk_version: string;
};

export type AgentFrame = {
  envelope: NativeEnvelope;
  events: SessionEvent[];
  /** How many credential-shaped values `events` had masked; absent for none. */
  maskedSecrets?: number;
  /**
   * The input uuids the driver says this frame is for, read only when its
   * native message names none, as a scripted engine's messages do.
   */
  inputs?: readonly string[];
  /** A result that ends an answer the engine began with no input pending. */
  unprompted?: true;
};

/** An engine permission rule, as the engine names its fields. */
export type EngineRule = { toolName: string; ruleContent?: string };

/**
 * The one permission update the adapter ever hands back: allow rules kept
 * for the session. Nothing else the engine proposes (a mode change, a
 * directory, a deny rule) is passed on.
 */
export type SessionRuleUpdate = {
  type: "addRules";
  behavior: "allow";
  destination: "session";
  rules: EngineRule[];
};

export type PermissionRequest = {
  input: Record<string, unknown>;
  requestId: string;
  signal: AbortSignal;
  tool: string;
  toolUseId: string;
  /** Where the call was made (`workingFolder`); absent when it is unknown. */
  folder?: string | null;
  /** The subagent that made the call; absent for the main thread. */
  subagent?: string;
  /**
   * The allow rules the engine proposed that the run may offer to keep for
   * the session, already filtered; empty when there are none.
   */
  suggestedRules?: readonly EngineRule[];
  /**
   * Auto mode refused the call already; an allow lets it through once more,
   * or, with `held`, runs the call that waits.
   */
  classifier?: PermissionClassifier;
  /** What the notice in `classifier.reason` says (`classifierLimitOf`). */
  classifierLimit?: ClassifierLimit;
  /** No grant or session allow may answer it (`heldAsk`). */
  held?: true;
  /** Asked in place of auto mode, for an allow carried from a parked turn. */
  refusedBefore?: true;
};

export type PermissionDecision =
  | {
      behavior: "allow";
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: SessionRuleUpdate[];
      /** The approver's instruction, given to the model with the call's result. */
      note?: string;
      /** The request a person answered, for a call let through on it later. */
      approval?: { localId: string; inputHash: string };
    }
  | {
      behavior: "deny";
      message: string;
      interrupt?: boolean;
      /**
       * Of a call auto mode refused (`classifier`): a person denied it, or
       * nobody answered in time, rather than the platform refusing it.
       */
      byPeople?: true;
    };

export type RuntimeHooks = {
  onPermission(request: PermissionRequest): Promise<PermissionDecision>;
  /** An MCP server asked a person about a call it was sent. */
  onMcpAsk?: (ask: McpAsk) => Promise<McpAskAnswer>;
  /** `McpAskHost.takeAllowed`. */
  takeAllowed?: (toolUseId: string) => boolean;
  /** A turn starts without this MCP server's tools; once for each reason. */
  mcpServerLeftOut?: (server: string, why: McpServerLeftOutFor) => void;
  /** An allow's note was handed to the model with its call's result, or its call ended without one. */
  noteSettled?: (toolUseId: string, delivered: boolean) => void;
  /** The main thread's ScheduleWakeup call returned this, unread. */
  wakeupScheduled?: (toolUseId: string, response: unknown) => void;
  /** The engine began an answer with no input pending (`TurnLedger.onUnpromptedStart`). */
  unpromptedAnswerBegan?: () => void;
  /** A string refuses the call before it runs (`RuntimeHostDeps`). */
  precheckTool?: (
    tool: string,
    input: Record<string, unknown>,
  ) => Promise<string | null>;
  /** What each attached repository's commands may see (`RuntimeStart`). */
  repositoryEnvironments?: () => Promise<readonly RepositoryEnvironment[]>;
  /** What each repository says to the agent (`RuntimeStart`). */
  repositoryGuides?: () => readonly RepositoryGuide[];
  /** What the model reads beside the next tool result (`RuntimeStart`). */
  takeNotes?: () => readonly string[];
  /** What auto mode judges by (`RuntimeStart`). */
  allowRules?: () => Promise<readonly string[]>;
  allowRulesLeftOut?: (count: number) => void;
  privateRepositories?: () => Promise<KnownPrivateRepositories>;
  privateRepositoriesLeftOut?: (count: number) => void;
  /** Set by the run itself, whose rules for auto mode change as it goes. */
  liveRules?: {
    /** As `precheckTool`, of a call judged by what holds no longer. */
    sentBack(tool: string, agentId: string | undefined): Promise<string | null>;
    /** Whether a tool let past by rule as the run began is judged by now. */
    judges(tool: string): boolean;
  };
  /** True as a tool call ends: the turn ends there (`RuntimeHostDeps`). */
  endsTurn?: () => boolean;
  /** What goes under a shell command's result (`RuntimeHostDeps`). */
  commandEnded?: CommandEnded;
  /** And under another tool's (`RuntimeHostDeps`). */
  toolRan?: ToolRan;
};

export type DriverMode =
  | { mode: "new"; resume?: undefined }
  | { mode: "resume"; resume: string };

export type DriverConfig = DriverMode & {
  correlationId: string;
  cwd: string;
  home: string;
  /**
   * The most this run may spend, in USD, as the engine estimates it. It
   * counts from zero for every run, resumed ones included.
   */
  maxBudgetUsd?: number;
  maxTurns?: number;
  model: string;
  tools: string[];
};

/**
 * One engine execution as a driver runs it: frames, and permission requests
 * through `RuntimeHooks`. Iterating `events()` a second time throws.
 */
export interface DriverRun extends AsyncIterable<AgentFrame> {
  abort(): void;
  close(): void;
  events(): AsyncIterable<AgentFrame>;
  finishInput(): void;
  /** As the run's (`AgentRun.inputWritten`). */
  inputWritten?(): Promise<boolean>;
  holdsInput(uuid: string): Promise<boolean>;
  ready(): Promise<void>;
  interrupt(): Promise<{ stillQueued: string[] }>;
  stopShellTasks?(only?: (command: string) => boolean): Promise<void>;
  stopSubagents?(): Promise<number>;
  backgroundTasks?(): readonly { id: string; command: string | null }[];
  leaseCheckpoint(point?: CheckpointPoint): Promise<CheckpointLeaseGrant>;
  /** Nothing runs but tools waiting on a permission callback. */
  parkable(): ParkReadiness;
  prepareCheckpoint(point?: CheckpointPoint): Promise<CheckpointPreparation>;
  /**
   * The running cost a resumed session had saved, which the engine's totals
   * continue from. Absent or undefined: none is known.
   */
  savedCost?(): Promise<SavedCost | undefined>;
  /**
   * Where the engine summarizes the conversation on its own; null when it
   * does not, or could not say. Absent: never known.
   */
  compaction?(): Promise<TurnCompactionReport | null>;
  /**
   * True when `approval_wait` checkpoints can be taken: the driver watches
   * a transcript mirror it can wait on. Absent is false.
   */
  readonly approvalCheckpoints?: boolean;
  /** Absent: the driver admits tools through no gate a host can hold. */
  holdAdmission?(guard: (toolCallId: string) => Promise<void>): AdmissionHold;
  send(input: AgentInput): void;
}
